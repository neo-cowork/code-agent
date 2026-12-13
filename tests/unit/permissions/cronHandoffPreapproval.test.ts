import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, expect, it, vi } from 'vitest';
import { getPolicyEngine, resetPolicyEngine } from '../../../src/host/permissions/policyEngine';
import { beginRunPolicy, endRunPolicy } from '../../../src/host/permissions/runPolicySnapshot';
import { resolveUserRuleOutcomeForTool } from '../../../src/host/permissions/userRuleOutcome';
import { resolveRunInitiatingText, stampInputProvenance } from '../../../src/host/permissions/runInitiatingText';
import { DEFAULT_MODEL, DEFAULT_PROVIDER } from '../../../src/shared/constants';
import { getDatabase } from '../../../src/host/services/core/databaseService';
import { SessionAutomationService } from '../../../src/host/services/sessionAutomation/sessionAutomationService';
import { getTaskManager } from '../../../src/host/task';

vi.unmock('better-sqlite3');
vi.unmock('electron');

const dataDir = await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'cron-handoff-'));
  vi.stubEnv('CODE_AGENT_WEB_MODE', 'true');
  vi.stubEnv('CODE_AGENT_DATA_DIR', dir);
  return dir;
});
const run = 'handoff-run';

afterAll(() => {
  endRunPolicy(run);
  resetPolicyEngine();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(dataDir, { recursive: true, force: true });
});

it('recordEvent asks when the completed cron handoff contains a preapproval phrase', async () => {
  const db = getDatabase();
  expect(db.getDbPath()).toBe(join(dataDir, 'code-agent.db'));
  await db.initialize();
  try {
    const start = vi.spyOn(getTaskManager(), 'startTask').mockResolvedValue(undefined);
    const phrase = '照常发周报';
    const handoffPrompt = `${phrase}，请继续`;
    db.createSessionWithId('weekly-chat', {
      title: 'Weekly', modelConfig: { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL },
    });
    const service = new SessionAutomationService();
    const record = service.upsert({
      sourceSessionId: 'weekly-chat', type: 'cron', title: 'Weekly', config: { handoffPrompt },
    });
    await service.recordEvent({
      automationId: record.id, event: 'completed', status: 'completed',
    });
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    const [session, prompt, , options, metadata] = start.mock.calls[0];
    expect(session).toBe(record.sourceSessionId);
    expect(prompt).toBe(handoffPrompt);
    expect(metadata?.automation).toMatchObject({ automationId: record.id, event: 'stage_ready' });

    resetPolicyEngine();
    const rule = 'Bash(npm publish *)';
    getPolicyEngine().loadUserRules({ nlRules: [{ behavior: 'preapprove', rule, phrases: [phrase] }] });
    const initiatingText = resolveRunInitiatingText(prompt, stampInputProvenance(options, metadata));
    beginRunPolicy(run, session, { initiatingText });
    const outcome = resolveUserRuleOutcomeForTool(session, 'Bash', { command: 'npm publish --tag weekly' }, run);
    expect(outcome.kind).toBe('ask');
    expect(initiatingText).toBeUndefined();
  } finally {
    db.close();
  }
});
