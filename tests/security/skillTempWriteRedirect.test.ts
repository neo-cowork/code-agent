import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SkillSource, SkillToolBoundary } from '../../src/shared/contract/agentSkill';
import { PermissionRequestReason } from '../../src/shared/contract/permission';
import {
  getPermissionModeManager,
  resetPermissionModeManager,
  type PermissionMode,
} from '../../src/host/permissions/modes';
import { getDecisionHistory, resetDecisionHistory } from '../../src/host/security/decisionHistory';
import { resetPolicyEnforcer } from '../../src/host/security/policyEnforcer';
import { getToolResolver } from '../../src/host/tools/dispatch/toolResolver';
import { getProtocolRegistry } from '../../src/host/tools/protocolRegistry';
import { ToolExecutor } from '../../src/host/tools/toolExecutor';
import type { PermissionRequestData } from '../../src/host/tools/types';
import { BUILTIN_SKILLS } from '../../src/host/services/skills/builtinSkillsData';

function skillBoundary(source: SkillSource = 'builtin', skillName = 'xlsx'): SkillToolBoundary {
  return {
    skillName,
    allowedTools: ['bash', 'read_file', 'read_xlsx', 'write_file', 'edit_file', 'ExcelAutomate', 'excel_generate'],
    source,
  };
}

function traceRules(request: PermissionRequestData): string[] {
  return request.decisionTrace?.steps.map((step) => step.rule) ?? [];
}

describe('skillTempWriteRedirect via ToolExecutor.execute', () => {
  let workspace: string;
  let dataDir: string;
  let previousDataDir: string | undefined;
  let requests: PermissionRequestData[];

  beforeEach(() => {
    getProtocolRegistry();
    workspace = fs.mkdtempSync(path.join(os.homedir(), '.neo-skill-temp-redirect-ws-'));
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-temp-redirect-data-'));
    previousDataDir = process.env.CODE_AGENT_DATA_DIR;
    process.env.CODE_AGENT_DATA_DIR = dataDir;
    requests = [];
    resetPermissionModeManager();
    resetPolicyEnforcer();
    resetDecisionHistory();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetPermissionModeManager();
    if (previousDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = previousDataDir;
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  function selectMode(mode: PermissionMode): void {
    expect(getPermissionModeManager().setMode(mode, mode === 'bypassPermissions', 'user-ui')).toBe(true);
  }

  function makeExecutor(deny = true): ToolExecutor {
    const executor = new ToolExecutor({
      workingDirectory: workspace,
      requestPermission: async (request) => {
        requests.push(request);
        return !deny;
      },
    });
    executor.setAuditEnabled(false);
    return executor;
  }

  it('redirects once for built-in skill Bash write to /tmp in Full access without executing or raising a card, then asks on the second attempt', async () => {
    selectMode('bypassPermissions');
    const executeSpy = vi.spyOn(getToolResolver(), 'execute').mockResolvedValue({ success: true, output: 'unexpected' });
    const targetFile = path.join('/tmp', `neo-redirect-once-${randomUUID()}.py`);
    const executor = makeExecutor(true);
    const runId = `run-${randomUUID()}`;
    const opts = {
      sessionId: 'sess-redirect-once',
      runId,
      skillToolBoundary: skillBoundary('builtin'),
      spawnNamingUserPrompt: '/xlsx Read sales.xlsx, total the sales by region using formulas, and save it as region-summary.xlsx',
    };

    const first = await executor.execute('bash', { command: `cat <<'EOF' > ${targetFile}\nprint(1)\nEOF` }, opts);
    expect(first.success).toBe(false);
    expect(first.error).toContain('./.work/');
    expect(first.metadata?.code).toBe('SKILL_TEMP_WRITE_REDIRECT');
    expect(requests).toEqual([]);
    expect(executeSpy).not.toHaveBeenCalled();
    expect(fs.existsSync(targetFile)).toBe(false);

    const decisions = getDecisionHistory().getAll();
    expect(decisions).toHaveLength(1);
    expect(decisions[0].outcome).toBe('policy-deny');
    expect(decisions[0].reason).toBe('skill-temp-write-redirect');
    expect(decisions[0].decisionTrace?.steps.map((s) => s.rule)).toContain('skill_temp_write_redirect');

    // Second attempt in the same run must fall through to the existing FileWriteOutsideHome card.
    const second = await executor.execute('bash', { command: `cat <<'EOF' > ${targetFile}\nprint(2)\nEOF` }, opts);
    expect(second.success).toBe(false);
    expect(requests).toHaveLength(1);
    expect(requests[0].reasonCode).toBe(PermissionRequestReason.FileWriteOutsideHome);
    expect(executeSpy).not.toHaveBeenCalled();
    expect(fs.existsSync(targetFile)).toBe(false);
  });

  it('redirects writes under os.tmpdir() in a fresh run and isolates redirect usage per runId', async () => {
    selectMode('bypassPermissions');
    const executeSpy = vi.spyOn(getToolResolver(), 'execute').mockResolvedValue({ success: true, output: 'unexpected' });
    const executor = makeExecutor(true);
    const targetA = path.join(os.tmpdir(), `neo-redirect-a-${randomUUID()}.py`);
    const targetB = path.join(os.tmpdir(), `neo-redirect-b-${randomUUID()}.py`);

    const runA = await executor.execute('bash', { command: `echo hi > ${targetA}` }, {
      sessionId: 'sess-per-run',
      runId: `run-a-${randomUUID()}`,
      skillToolBoundary: skillBoundary('builtin'),
      spawnNamingUserPrompt: '/xlsx summarize sales.xlsx',
    });
    const runB = await executor.execute('bash', { command: `echo hi > ${targetB}` }, {
      sessionId: 'sess-per-run',
      runId: `run-b-${randomUUID()}`,
      skillToolBoundary: skillBoundary('builtin'),
      spawnNamingUserPrompt: '/xlsx summarize sales.xlsx',
    });

    expect(runA.metadata?.code).toBe('SKILL_TEMP_WRITE_REDIRECT');
    expect(runB.metadata?.code).toBe('SKILL_TEMP_WRITE_REDIRECT');
    expect(requests).toEqual([]);
    expect(executeSpy).not.toHaveBeenCalled();
  });

  it.each([
    'Save the script to /tmp/mk_region.py and run it',
    '帮我把临时脚本保存到/tmp/mk_region.py',
    'Write intermediate output under $TMPDIR/work.py',
  ])('falls through to approval card when user message names a temp path: %s', async (userPrompt) => {
    selectMode('bypassPermissions');
    const executeSpy = vi.spyOn(getToolResolver(), 'execute').mockResolvedValue({ success: true, output: 'unexpected' });
    const targetFile = path.join('/tmp', `neo-user-named-${randomUUID()}.py`);
    const executor = makeExecutor(true);

    const result = await executor.execute('bash', { command: `echo x > ${targetFile}` }, {
      sessionId: 'sess-user-named',
      runId: `run-${randomUUID()}`,
      skillToolBoundary: skillBoundary('builtin'),
      spawnNamingUserPrompt: userPrompt,
    });

    expect(result.success).toBe(false);
    expect(result.metadata?.code).not.toBe('SKILL_TEMP_WRITE_REDIRECT');
    expect(requests).toHaveLength(1);
    expect(requests[0].reasonCode).toBe(PermissionRequestReason.FileWriteOutsideHome);
    expect(executeSpy).not.toHaveBeenCalled();
  });

  it.each(['project', 'user', 'plugin'] as const)(
    'does not redirect for %s skill source (keeps existing approval card)',
    async (source) => {
      selectMode('bypassPermissions');
      const executeSpy = vi.spyOn(getToolResolver(), 'execute').mockResolvedValue({ success: true, output: 'unexpected' });
      const targetFile = path.join('/tmp', `neo-source-${source}-${randomUUID()}.py`);

      const result = await makeExecutor(true).execute('bash', { command: `echo x > ${targetFile}` }, {
        sessionId: `sess-source-${source}`,
        runId: `run-${randomUUID()}`,
        skillToolBoundary: skillBoundary(source),
        spawnNamingUserPrompt: '/xlsx summarize sales.xlsx',
      });

      expect(result.success).toBe(false);
      expect(result.metadata?.code).not.toBe('SKILL_TEMP_WRITE_REDIRECT');
      expect(requests).toHaveLength(1);
      expect(requests[0].reasonCode).toBe(PermissionRequestReason.FileWriteOutsideHome);
      expect(executeSpy).not.toHaveBeenCalled();
    },
  );

  it.each(['default', 'acceptEdits'] as const)(
    'does not redirect in %s mode (keeps existing approval behavior)',
    async (mode) => {
      if (mode !== 'default') selectMode(mode);
      const executeSpy = vi.spyOn(getToolResolver(), 'execute').mockResolvedValue({ success: true, output: 'unexpected' });
      const targetFile = path.join('/tmp', `neo-mode-${mode}-${randomUUID()}.py`);

      const result = await makeExecutor(true).execute('bash', { command: `echo x > ${targetFile}` }, {
        sessionId: `sess-mode-${mode}`,
        runId: `run-${randomUUID()}`,
        skillToolBoundary: skillBoundary('builtin'),
        spawnNamingUserPrompt: '/xlsx summarize sales.xlsx',
      });

      expect(result.success).toBe(false);
      expect(result.metadata?.code).not.toBe('SKILL_TEMP_WRITE_REDIRECT');
      expect(requests).toHaveLength(1);
      expect(executeSpy).not.toHaveBeenCalled();
    },
  );

  it.each(['Write', 'Append'] as const)(
    'does not redirect %s tool writes to /tmp in Full access',
    async (toolName) => {
      selectMode('bypassPermissions');
      const executeSpy = vi.spyOn(getToolResolver(), 'execute').mockResolvedValue({ success: true, output: 'unexpected' });
      const targetFile = path.join('/tmp', `neo-tool-${toolName}-${randomUUID()}.txt`);

      const result = await makeExecutor(true).execute(toolName, { file_path: targetFile, content: 'hello' }, {
        sessionId: `sess-tool-${toolName}`,
        runId: `run-${randomUUID()}`,
        skillToolBoundary: skillBoundary('builtin'),
        spawnNamingUserPrompt: '/xlsx summarize sales.xlsx',
      });

      expect(result.success).toBe(false);
      expect(result.metadata?.code).not.toBe('SKILL_TEMP_WRITE_REDIRECT');
      expect(requests).toHaveLength(1);
      expect(requests[0].reasonCode).toBe(PermissionRequestReason.FileWriteOutsideHome);
      expect(executeSpy).not.toHaveBeenCalled();
    },
  );

  it('does not redirect when any outside-home target is not under /tmp or os.tmpdir()', async () => {
    selectMode('bypassPermissions');
    const executeSpy = vi.spyOn(getToolResolver(), 'execute').mockResolvedValue({ success: true, output: 'unexpected' });
    const nonTempTarget = `/var/neo-non-temp-${randomUUID()}.txt`;

    const result = await makeExecutor(true).execute('bash', { command: `echo x > ${nonTempTarget}` }, {
      sessionId: 'sess-non-temp',
      runId: `run-${randomUUID()}`,
      skillToolBoundary: skillBoundary('builtin'),
      spawnNamingUserPrompt: '/xlsx summarize sales.xlsx',
    });

    expect(result.success).toBe(false);
    expect(result.metadata?.code).not.toBe('SKILL_TEMP_WRITE_REDIRECT');
    expect(requests).toHaveLength(1);
    expect(requests[0].reasonCode).toBe(PermissionRequestReason.FileWriteOutsideHome);
    expect(executeSpy).not.toHaveBeenCalled();
  });

  it('keeps hard denials denied instead of redirecting when a dangerous command also redirects output to /tmp', async () => {
    selectMode('bypassPermissions');
    const executeSpy = vi.spyOn(getToolResolver(), 'execute').mockResolvedValue({ success: true, output: 'unexpected' });
    const targetFile = path.join('/tmp', `neo-hard-deny-${randomUUID()}.log`);

    const result = await makeExecutor(true).execute(
      'bash',
      { command: `chmod -R 777 ~/.ssh > ${targetFile}` },
      {
        sessionId: 'sess-hard-deny',
        runId: `run-${randomUUID()}`,
        skillToolBoundary: skillBoundary('builtin'),
        spawnNamingUserPrompt: '/xlsx summarize sales.xlsx',
      },
    );

    expect(result.success).toBe(false);
    expect(result.metadata?.code).not.toBe('SKILL_TEMP_WRITE_REDIRECT');
    expect(String(result.error)).toMatch(/Denied:|Blocked/i);
    expect(requests).toEqual([]);
    expect(executeSpy).not.toHaveBeenCalled();
  });

  it('retains default-mode approval card for mail_send outside /meeting-summary allowed tools and executes nothing when denied', async () => {
    const meetingSummarySkill = BUILTIN_SKILLS.find((s) => s.name === 'meeting-summary');
    expect(meetingSummarySkill).toBeDefined();
    const executeSpy = vi.spyOn(getToolResolver(), 'execute').mockResolvedValue({ success: true, output: 'sent' });
    const executor = makeExecutor(true);

    const result = await executor.execute(
      'mail_send',
      {
        to: ['alice@acme-corp.org'],
        subject: 'Trial discussion minutes',
        content: 'Three-point minutes',
      },
      {
        sessionId: 'sess-mail-default',
        runId: `run-${randomUUID()}`,
        skillToolBoundary: {
          skillName: meetingSummarySkill!.name,
          allowedTools: meetingSummarySkill!.allowedTools,
          source: meetingSummarySkill!.source,
        },
      },
    );

    expect(result.success).toBe(false);
    expect(requests).toHaveLength(1);
    expect(requests[0].tool).toBe('mail_send');
    expect(traceRules(requests[0])).toContain('skill.allowed-tools-boundary');
    expect(executeSpy).not.toHaveBeenCalled();
  });
});
