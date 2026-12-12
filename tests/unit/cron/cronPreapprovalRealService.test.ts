import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentAction, CreateCronJobDefinition } from '../../../src/shared/contract/cron';
import { CRON_PREAPPROVAL_CHANGED, encodeCronPreapprovalConfirmation } from '../../../src/shared/cronPreapproval';
import { DEFAULT_SETTINGS } from '../../../src/host/services/core/configDefaults';
import { AgentOrchestrator } from '../../../src/host/agent/agentOrchestrator';
import { cronRunPreapproval, getCronPreapprovalReview } from '../../../src/host/cron/cronPreapproval';
import { CronService } from '../../../src/host/cron/cronService';
import { ModelRouter } from '../../../src/host/model/modelRouter';
import { getPolicyEngine, resetPolicyEngine } from '../../../src/host/permissions/policyEngine';
import { resolveUserRuleOutcomeForTool, type UserRuleOutcome } from '../../../src/host/permissions/userRuleOutcome';
import type { ConfigService } from '../../../src/host/services/core/configService';
import { getDatabase } from '../../../src/host/services/core/databaseService';

const dbState = vi.hoisted(() => ({
  savedRows: [] as unknown[][],
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    getDb: () => ({
      prepare: () => ({
        run: (...args: unknown[]) => {
          dbState.savedRows.push(args);
          return { changes: 1, lastInsertRowid: 0 };
        },
        all: () => [],
        get: () => undefined,
      }),
    }),
    getSession: () => null,
    getMessages: () => [],
    addMessage: () => undefined,
    updateSession: () => undefined,
    listTasks: () => [],
    listSessions: () => [],
    appendUsageRecord: () => undefined,
  }),
}));

vi.mock('../../../src/host/services/sessionAutomation', () => ({
  getSessionAutomationService: () => ({
    upsert: vi.fn(),
  }),
}));

vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getCurrentSessionId: () => null,
    getSession: vi.fn(async () => null),
    addMessage: vi.fn(async () => undefined),
    addMessageToSession: vi.fn(async () => undefined),
    updateSession: vi.fn(async () => undefined),
  }),
}));

const PHRASE = '整理周报';
const ACTION: AgentAction = {
  type: 'agent',
  agentType: 'default',
  prompt: `每周一按约定${PHRASE}并写入归档`,
};

const READ_RULE = { behavior: 'preapprove' as const, rule: 'Read(reports/*.md)', phrases: [PHRASE] };
const WRITE_RULE = { behavior: 'preapprove' as const, rule: 'Write(reports/*.md)', phrases: [PHRASE] };

function makeJobInput(action: AgentAction = ACTION): CreateCronJobDefinition {
  return {
    name: '每周一整理周报',
    description: '读取上周记录并整理周报',
    enabled: false,
    scheduleType: 'cron',
    schedule: { type: 'cron', expression: '0 9 * * 1' },
    action,
    runsOn: 'local',
  };
}

let service: CronService;
let tempRoot: string;
const orchestrators: AgentOrchestrator[] = [];

beforeEach(() => {
  vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
  vi.stubEnv('EVAL_DISABLED', 'true');
  dbState.savedRows.length = 0;
  resetPolicyEngine();
  service = new CronService();
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cron-preapproval-real-'));
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const orchestrator of orchestrators.splice(0)) {
    await orchestrator.drainWorkspaceServices();
  }
  await service.shutdown();
  resetPolicyEngine();
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe('CronService.createJob and CronService.updateJob real preapproval wiring', () => {
  it('creates a job with zero checked rules preserving reviewedRuleIds and rejects stale, out-of-range, or raw null confirmations', async () => {
    getPolicyEngine().loadUserRules({ nlRules: [READ_RULE, WRITE_RULE] });
    const { preview } = getCronPreapprovalReview(ACTION);
    expect(preview.rules).toHaveLength(2);
    const reviewedRuleIds = getPolicyEngine().getRules()
      .filter((item) => item.userNlRule?.behavior === 'preapprove')
      .map((item) => item.id)
      .sort();

    const zeroJob = await service.createJob(
      makeJobInput(),
      encodeCronPreapprovalConfirmation(preview.confirmation, []),
    );
    expect(zeroJob.metadata?.preapprovedPrompt).toEqual({
      fingerprint: expect.any(String),
      rules: [],
      reviewedRuleIds,
    });
    expect(cronRunPreapproval(ACTION, zeroJob.metadata)).toEqual({
      cronPreapprovedRuleIds: [],
      cronReviewedRuleIds: reviewedRuleIds,
      initiatingUserText: null,
    });

    await expect(service.createJob(makeJobInput(), null)).rejects.toThrow(CRON_PREAPPROVAL_CHANGED);
    await expect(service.createJob(makeJobInput(), `${preview.confirmation}:2`)).rejects.toThrow(CRON_PREAPPROVAL_CHANGED);
    await expect(service.createJob(makeJobInput(), `${preview.confirmation}:abc`)).rejects.toThrow(CRON_PREAPPROVAL_CHANGED);
    await expect(service.createJob(makeJobInput(), 'stale-hash:0')).rejects.toThrow(CRON_PREAPPROVAL_CHANGED);
  });

  it('creates with one checked rule, pre-populates checked index on unchanged-prompt edit, and updates/revokes consent through CronService.updateJob', async () => {
    getPolicyEngine().loadUserRules({ nlRules: [READ_RULE, WRITE_RULE] });
    const { preview } = getCronPreapprovalReview(ACTION);
    const readIndex = preview.rules.findIndex((item) => item.rule === READ_RULE.rule);
    const writeIndex = preview.rules.findIndex((item) => item.rule === WRITE_RULE.rule);
    expect(readIndex).toBeGreaterThanOrEqual(0);
    expect(writeIndex).toBeGreaterThanOrEqual(0);

    const readRuleId = getPolicyEngine().getRules().find((item) => item.userNlRule?.rule === READ_RULE.rule)?.id;
    const writeRuleId = getPolicyEngine().getRules().find((item) => item.userNlRule?.rule === WRITE_RULE.rule)?.id;
    expect(readRuleId).toBeDefined();
    expect(writeRuleId).toBeDefined();

    const reviewedRuleIds = [readRuleId!, writeRuleId!].sort();

    const created = await service.createJob(
      makeJobInput(),
      encodeCronPreapprovalConfirmation(preview.confirmation, [readIndex]),
    );
    expect(cronRunPreapproval(ACTION, created.metadata)).toEqual({
      cronPreapprovedRuleIds: [readRuleId],
      cronReviewedRuleIds: reviewedRuleIds,
      initiatingUserText: ACTION.prompt,
    });

    const editReview = getCronPreapprovalReview(ACTION, created);
    expect(editReview.alreadyReviewed).toBe(false);
    expect(editReview.preview.checked).toEqual([readIndex]);

    await expect(service.updateJob(created.id, { action: ACTION }, null)).rejects.toThrow(CRON_PREAPPROVAL_CHANGED);
    await expect(service.updateJob(created.id, { action: ACTION }, `${editReview.preview.confirmation}:9`)).rejects.toThrow(CRON_PREAPPROVAL_CHANGED);

    const upgraded = await service.updateJob(
      created.id,
      { action: ACTION },
      encodeCronPreapprovalConfirmation(editReview.preview.confirmation, [readIndex, writeIndex]),
    );
    expect(upgraded).not.toBeNull();
    expect(cronRunPreapproval(ACTION, upgraded?.metadata).cronPreapprovedRuleIds).toEqual(
      reviewedRuleIds,
    );

    const revoked = await service.updateJob(
      created.id,
      { action: ACTION },
      encodeCronPreapprovalConfirmation(editReview.preview.confirmation, []),
    );
    expect(revoked?.metadata?.preapprovedPrompt).toEqual({
      fingerprint: expect.any(String),
      rules: [],
      reviewedRuleIds,
    });
    expect(cronRunPreapproval(ACTION, revoked?.metadata)).toEqual({
      cronPreapprovedRuleIds: [],
      cronReviewedRuleIds: reviewedRuleIds,
      initiatingUserText: null,
    });

    const editedAction: AgentAction = { ...ACTION, prompt: `${ACTION.prompt}（新版）` };
    await expect(
      service.updateJob(created.id, { action: editedAction }, editReview.preview.confirmation),
    ).rejects.toThrow(CRON_PREAPPROVAL_CHANGED);
    const clearedOnPromptEdit = await service.updateJob(created.id, { action: editedAction });
    expect(clearedOnPromptEdit?.metadata?.preapprovedPrompt).toBeUndefined();
    expect(getDatabase()).toBeDefined();
  });
});

describe('AgentOrchestrator forwards cronPreapprovedRuleIds into resolveUserRuleOutcomeForTool', () => {
  function createOrchestrator(): AgentOrchestrator {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.models = {
      ...settings.models,
      default: 'xiaomi',
      providers: { xiaomi: { enabled: true, apiKey: 'fixture-key', model: 'mimo-v2.6-flash' } },
    };
    const configService = {
      getSettings: () => settings,
      getApiKey: () => 'fixture-key',
      getServiceApiKey: () => '',
      isDevModeAutoApproveEnabled: () => false,
    } as unknown as ConfigService;
    const orchestrator = new AgentOrchestrator({
      configService,
      hasApprovalUi: () => false,
      getHomeDir: () => tempRoot,
      onEvent: () => {},
    });
    orchestrators.push(orchestrator);
    return orchestrator;
  }

  it('auto-preapproves only the checked rule and asks on the unchecked rule, preserving connector-allow precedence', async () => {
    const mailPreapprove = { behavior: 'preapprove' as const, rule: 'mail', phrases: [PHRASE] };
    getPolicyEngine().loadUserRules({
      allow: ['mail', 'calendar'],
      nlRules: [READ_RULE, WRITE_RULE, mailPreapprove],
    });

    const { preview } = getCronPreapprovalReview(ACTION);
    const readIndex = preview.rules.findIndex((item) => item.rule === READ_RULE.rule);
    expect(readIndex).toBeGreaterThanOrEqual(0);

    const partialJob = await service.createJob(
      makeJobInput(),
      encodeCronPreapprovalConfirmation(preview.confirmation, [readIndex]),
    );
    const zeroJob = await service.createJob(
      makeJobInput(),
      encodeCronPreapprovalConfirmation(preview.confirmation, []),
    );

    const sessionId = 'cron-real-orchestrator-session';
    const captureOutcomes = async (
      runId: string,
      metadata: Record<string, unknown> | undefined,
    ) => {
      const outcomes: Record<string, UserRuleOutcome> = {};
      const inferenceSpy = vi.spyOn(ModelRouter.prototype, 'inference').mockImplementation(async () => {
        if (!outcomes.read) {
          outcomes.read = resolveUserRuleOutcomeForTool(sessionId, 'Read', { file_path: 'reports/weekly.md' }, runId);
          outcomes.write = resolveUserRuleOutcomeForTool(sessionId, 'Write', { file_path: 'reports/weekly.md' }, runId);
          outcomes.mail = resolveUserRuleOutcomeForTool(sessionId, 'mail', {}, runId, true);
          outcomes.calendar = resolveUserRuleOutcomeForTool(sessionId, 'calendar', {}, runId, true);
        }
        return { type: 'text', content: 'Done.', finishReason: 'stop' } as never;
      });
      const orchestrator = createOrchestrator();
      orchestrator.setSessionId(sessionId);
      orchestrator.setWorkingDirectory(tempRoot, { syncWorkspaceServices: false });
      try {
        await orchestrator.sendMessage(ACTION.prompt, undefined, {
          mode: 'normal',
          disableAutoAgent: true,
          inputSource: 'automation',
          runId,
          ...cronRunPreapproval(ACTION, metadata),
        });
      } finally {
        inferenceSpy.mockRestore();
      }
      return outcomes;
    };

    const partial = await captureOutcomes('cron-run-partial', partialJob.metadata);
    expect(partial.read).toEqual({ kind: 'preapproved', rule: READ_RULE.rule, phrase: PHRASE });
    expect(partial.write).toEqual({ kind: 'ask', rule: WRITE_RULE.rule });
    expect(partial.mail).toEqual({ kind: 'ask', rule: 'mail' });
    expect(partial.calendar).toEqual({ kind: 'connector-allow', rule: 'calendar' });

    const zero = await captureOutcomes('cron-run-zero', zeroJob.metadata);
    expect(zero.read).toEqual({ kind: 'ask', rule: READ_RULE.rule });
    expect(zero.write).toEqual({ kind: 'ask', rule: WRITE_RULE.rule });
    expect(zero.mail).toEqual({ kind: 'ask', rule: 'mail' });
    expect(zero.calendar).toEqual({ kind: 'connector-allow', rule: 'calendar' });

    // Adding a new matching rule after partial confirmation sends every rule back to ask
    // both mid-run (through AgentOrchestrator -> beginRunPolicy -> resolveUserRuleOutcomeForTool)
    // and on subsequent runs (through cronRunPreapproval).
    const addedRule = { behavior: 'preapprove' as const, rule: 'Bash(npm publish *)', phrases: [PHRASE] };
    const midRunOutcomes: Record<string, UserRuleOutcome> = {};
    const midRunSpy = vi.spyOn(ModelRouter.prototype, 'inference').mockImplementation(async () => {
      if (!midRunOutcomes.read) {
        getPolicyEngine().loadUserRules({
          allow: ['mail', 'calendar'],
          nlRules: [READ_RULE, WRITE_RULE, mailPreapprove, addedRule],
        }, 'user-ui');
        midRunOutcomes.read = resolveUserRuleOutcomeForTool(sessionId, 'Read', { file_path: 'reports/weekly.md' }, 'cron-run-partial-mid');
        midRunOutcomes.write = resolveUserRuleOutcomeForTool(sessionId, 'Write', { file_path: 'reports/weekly.md' }, 'cron-run-partial-mid');
        midRunOutcomes.bash = resolveUserRuleOutcomeForTool(sessionId, 'Bash', { command: 'npm publish --tag weekly' }, 'cron-run-partial-mid');
      }
      return { type: 'text', content: 'Done.', finishReason: 'stop' } as never;
    });
    const midOrchestrator = createOrchestrator();
    midOrchestrator.setSessionId(sessionId);
    midOrchestrator.setWorkingDirectory(tempRoot, { syncWorkspaceServices: false });
    try {
      await midOrchestrator.sendMessage(ACTION.prompt, undefined, {
        mode: 'normal',
        disableAutoAgent: true,
        inputSource: 'automation',
        runId: 'cron-run-partial-mid',
        ...cronRunPreapproval(ACTION, partialJob.metadata),
      });
    } finally {
      midRunSpy.mockRestore();
    }
    expect(midRunOutcomes.read).toEqual({ kind: 'ask', rule: READ_RULE.rule });
    expect(midRunOutcomes.write).toEqual({ kind: 'ask', rule: WRITE_RULE.rule });
    expect(midRunOutcomes.bash).toEqual({ kind: 'ask', rule: addedRule.rule });

    const afterNewRule = await captureOutcomes('cron-run-partial-after-new', partialJob.metadata);
    expect(afterNewRule.read).toEqual({ kind: 'ask', rule: READ_RULE.rule });
    expect(afterNewRule.write).toEqual({ kind: 'ask', rule: WRITE_RULE.rule });
    expect(afterNewRule.mail).toEqual({ kind: 'ask', rule: 'mail' });
    expect(afterNewRule.calendar).toEqual({ kind: 'connector-allow', rule: 'calendar' });
  });
});
