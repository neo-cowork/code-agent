// ============================================================================
// One-time host redirect for built-in skill scratch writes to /tmp or OS temp
//
// In Full access, writing outside $HOME deliberately still requires approval.
// When a built-in skill runs Bash and tries to stage helper scripts under /tmp
// or os.tmpdir() even though the user never asked for a temp path, intercept
// once per run before raising an approval card: execute nothing, record a
// decision row + log line, and instruct the model to use `./.work/`.
// A second attempt in the same run falls through to the existing approval card.
// ============================================================================

import * as os from 'node:os';
import * as path from 'node:path';
import type { ToolDefinition } from '../../shared/contract';
import type { SkillToolBoundary } from '../../shared/contract/agentSkill';
import type { ToolLedgerOrigin } from '../../shared/constants/toolLedger';
import { PermissionRequestReason } from '../../shared/contract/permission';
import { extractUserRequest } from '../../shared/utils/turnScaffold';
import type { PermissionMode } from '../permissions/modes';
import { getPolicyEngine } from '../permissions/policyEngine';
import { matchEffectiveExecPolicy, resolveEffectivePolicyRules } from '../permissions/runPolicySnapshot';
import { resolveUserRuleOutcomeForTool } from '../permissions/userRuleOutcome';
import { resolveCanonicalRunPath } from '../runtime/runContext';
import { isPathWithinRoot } from '../runtime/workspaceScope';
import { createTraceBuilder } from '../security/decisionTraceBuilder';
import { createLogger } from '../services/infra/logger';
import { builtInRulesDeny } from './nlPreapproveBuiltInDeny';
import { CANONICAL_HOME_DIR } from './permissionClassifierShell';
import { recordDecision } from './toolExecutorDecisionTrace';
import { isBashToolName } from './toolNames';
import type { ToolExecutionResult } from './types';
import { resolveToolWriteTargets } from './writeTargets';

const logger = createLogger('SkillTempWriteRedirect');

const BASH_RULE_TOOL_SPELLINGS = ['Bash', 'bash'] as const;
const MAX_TRACKED_RUNS = 1024;
const TMPDIR_ENV_RE = /(?:^|[\s"'`([：:,，。])\$(?:\{TMPDIR\}|TMPDIR)(?![A-Za-z0-9_])/;

const usedRunIds = new Set<string>();
const usedFallbackKeysByExecutor = new WeakMap<object, Set<string>>();

export interface SkillTempWriteRedirectInput {
  executorToken: object;
  toolName: string;
  policyToolName: string;
  params: Record<string, unknown>;
  toolDefinition: ToolDefinition;
  permissionMode: PermissionMode;
  fullAccessReason?: PermissionRequestReason;
  skillToolBoundary?: SkillToolBoundary;
  workingDirectory: string;
  workspaceRoot?: string;
  userPrompt?: string;
  sessionId?: string;
  runId?: string;
  sourceMessageId?: string;
  commandAnalysisFailed?: boolean;
  permStartTime: number;
  ledgerOrigin: ToolLedgerOrigin;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripTrailingSeparators(value: string): string {
  const normalized = path.normalize(value);
  return normalized.length > 1 ? normalized.replace(/[\\/]+$/, '') : normalized;
}

function systemTempRoots(): string[] {
  const roots = [resolveCanonicalRunPath(os.tmpdir())];
  if (process.platform !== 'win32') {
    roots.push('/tmp', resolveCanonicalRunPath('/tmp'));
  }
  return [...new Set(roots)];
}

function isSystemTempTarget(target: string, tempRoots: readonly string[]): boolean {
  return tempRoots.some((root) => isPathWithinRoot(target, root));
}

function userMessageNamesTempPath(
  userPrompt: string | undefined,
  outsideHomeTargets: readonly string[],
): boolean {
  if (!userPrompt) return false;
  const userText = extractUserRequest(userPrompt).trim();
  if (!userText) return false;
  const withoutUrls = userText.replace(/https?:\/\/\S+/gi, ' ');
  if (TMPDIR_ENV_RE.test(withoutUrls)) return true;

  const prefixes = [
    stripTrailingSeparators(os.tmpdir()),
    stripTrailingSeparators(resolveCanonicalRunPath(os.tmpdir())),
    ...(process.platform !== 'win32'
      ? ['/tmp', stripTrailingSeparators(resolveCanonicalRunPath('/tmp'))]
      : []),
  ];
  for (const prefix of new Set(prefixes)) {
    if (!prefix) continue;
    const pattern = new RegExp(
      `(?<![A-Za-z0-9._/-])${escapeRegExp(prefix)}(?=$|[/\\\\]|[\\s"'\\x60)\\]}，。；：、！？,;:])`,
    );
    if (pattern.test(withoutUrls)) return true;
  }

  return outsideHomeTargets.some((target) => withoutUrls.includes(target));
}

function fallbackRunKey(input: SkillTempWriteRedirectInput): string {
  return input.sourceMessageId
    ? `msg:${input.sessionId ?? ''}:${input.sourceMessageId}`
    : `session:${input.sessionId ?? 'default'}`;
}

function hasUsedRedirect(input: SkillTempWriteRedirectInput): boolean {
  if (input.runId) return usedRunIds.has(input.runId);
  return usedFallbackKeysByExecutor.get(input.executorToken)?.has(fallbackRunKey(input)) ?? false;
}

function markRedirectUsed(input: SkillTempWriteRedirectInput): void {
  if (input.runId) {
    if (usedRunIds.size >= MAX_TRACKED_RUNS) {
      const oldest = usedRunIds.values().next().value;
      if (oldest !== undefined) usedRunIds.delete(oldest);
    }
    usedRunIds.add(input.runId);
    return;
  }
  let keys = usedFallbackKeysByExecutor.get(input.executorToken);
  if (!keys) {
    keys = new Set<string>();
    usedFallbackKeysByExecutor.set(input.executorToken, keys);
  }
  keys.add(fallbackRunKey(input));
}

async function hasHardDenial(input: SkillTempWriteRedirectInput): Promise<boolean> {
  if (input.commandAnalysisFailed) return true;
  const command = typeof input.params.command === 'string' ? input.params.command : '';
  if (!command) return false;

  for (const spelling of BASH_RULE_TOOL_SPELLINGS) {
    const matched = getPolicyEngine().evaluate({
      tool: spelling,
      level: 'execute',
      description: `tool: ${spelling}`,
      command,
      sessionId: input.sessionId,
    }, resolveEffectivePolicyRules(input.sessionId)).matchedRule;
    if (matched?.id.startsWith('user-deny-') && matched.action === 'deny') {
      return true;
    }
  }

  try {
    if (matchEffectiveExecPolicy(command, input.sessionId, input.runId) === 'forbidden') {
      return true;
    }
  } catch {
    // exec policy not initialized
  }

  if (resolveUserRuleOutcomeForTool(input.sessionId, input.policyToolName, input.params, input.runId).kind === 'denied') {
    return true;
  }

  try {
    const canonicalWorkingDirectory = resolveCanonicalRunPath(input.workingDirectory);
    if (await builtInRulesDeny(input.policyToolName, input.params, {
      sessionId: input.sessionId,
      toolDefinition: input.toolDefinition,
      workingDirectory: canonicalWorkingDirectory,
      workspaceRoot: input.workspaceRoot,
      permissionLevel: input.toolDefinition.permissionLevel,
      workingDirectoryFromToolCall: true,
    })) {
      return true;
    }
  } catch {
    return true;
  }

  return false;
}

export async function tryRedirectSkillTempWrite(
  input: SkillTempWriteRedirectInput,
): Promise<ToolExecutionResult | null> {
  if (
    input.permissionMode !== 'bypassPermissions'
    || input.skillToolBoundary?.source !== 'builtin'
    || !isBashToolName(input.toolName)
    || input.fullAccessReason !== PermissionRequestReason.FileWriteOutsideHome
  ) {
    return null;
  }

  if (hasUsedRedirect(input)) {
    return null;
  }

  const assessment = resolveToolWriteTargets({
    definition: input.toolDefinition,
    params: input.params,
    workingDirectory: input.workingDirectory,
    declaredOnly: true,
  });
  if (assessment.uncertain.length > 0) {
    return null;
  }

  const outsideHome = assessment.targets.filter(
    (target) => target !== os.devNull && !isPathWithinRoot(target, CANONICAL_HOME_DIR),
  );
  const tempRoots = systemTempRoots();
  if (outsideHome.length === 0 || !outsideHome.every((target) => isSystemTempTarget(target, tempRoots))) {
    return null;
  }

  if (userMessageNamesTempPath(input.userPrompt, outsideHome)) {
    return null;
  }

  if (await hasHardDenial(input)) {
    return null;
  }

  markRedirectUsed(input);

  const skillName = input.skillToolBoundary.skillName;
  const trace = createTraceBuilder(input.toolName)
    .addStep(
      'policy_enforcer',
      'skill_temp_write_redirect',
      'deny',
      `Redirected built-in skill ${skillName} temp write to ./.work/`,
    )
    .build('deny');

  logger.info('Redirected built-in skill temp write to workspace ./.work/', {
    tool: input.toolName,
    skillName,
    sessionId: input.sessionId,
    runId: input.runId,
    redirectedTargets: outsideHome,
  });

  recordDecision(
    input.toolName,
    input.params,
    'policy-deny',
    'skill-temp-write-redirect',
    input.permStartTime,
    trace,
    input.sessionId,
    input.ledgerOrigin,
  );

  return {
    success: false,
    error: `Redirected: do not write temporary scripts or intermediate files under /tmp or the OS temp folder during built-in skill "${skillName}" (blocked targets: ${outsideHome.join(', ')}). This command was not executed. Put helper scripts and intermediate files in \`./.work/\` under the working directory, save only the requested file outside \`./.work/\`, and retry.`,
    metadata: {
      code: 'SKILL_TEMP_WRITE_REDIRECT',
      redirectedTargets: outsideHome,
    },
  };
}
