import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { app as platformApp } from 'electron';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../src/shared/contract';

vi.unmock('better-sqlite3');
vi.hoisted(() => vi.stubEnv('CODE_AGENT_WEB_MODE', '1'));

import { getDatabase } from '../../../src/host/services/core/databaseService';
import { getSessionManager } from '../../../src/host/services/infra/sessionManager';
import { applyTurnSystemContext } from '../../../src/host/agent/orchestratorTurnContext';
import { buildDesktopStopNotice, recordDesktopStop } from '../../../src/host/session/desktopStopNote';

describe('the note left by an emergency stop', () => {
  let dataDir: string;
  let sessionId = '';
  let clock = 0;

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), 'desktop-stop-note-'));
    vi.stubEnv('CODE_AGENT_DATA_DIR', dataDir);
    vi.spyOn(platformApp, 'getPath').mockReturnValue(dataDir);
    await getDatabase().initialize();
  });

  afterAll(() => {
    getDatabase().close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(dataDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    const session = await getSessionManager().createSession({
      title: 'Report', modelConfig: { provider: 'xiaomi', model: 'test-model' },
    });
    sessionId = session.id;
    clock = Date.now() - 10_000;
  });

  const say = (id: string, content: string, extra: Partial<Message> = {}) => (
    getSessionManager().addMessageToSession(sessionId, {
      id, role: 'user', content, timestamp: extra.isMeta ? Date.now() + 1 : (clock += 1), ...extra,
    } as Message)
  );

  it('is stored hidden, once per stop, and answers only the next request', async () => {
    await say(`${sessionId}-1`, 'Click through my report');
    await recordDesktopStop(sessionId);
    await recordDesktopStop(sessionId);
    const notes = getDatabase().getRecentMessages(sessionId, 10).filter((row) => row.metadata?.computerUseStopped);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ role: 'system', isMeta: true });

    clock = Date.now() + 1_000;
    await say(`${sessionId}-2`, 'What happened just now?');
    expect(buildDesktopStopNotice(sessionId, { messageId: `${sessionId}-2` })).toContain('The user stopped you');

    await say(`${sessionId}-3`, 'Thanks');
    expect(buildDesktopStopNotice(sessionId, { messageId: `${sessionId}-3` })).toBeNull();
  });

  it('still reaches the model when Neo wakes itself before the user has replied', async () => {
    await say(`${sessionId}-1`, 'Click through my report');
    await recordDesktopStop(sessionId);
    await say(`${sessionId}-wake`, 'A background task finished', { isMeta: true });
    expect(buildDesktopStopNotice(sessionId, { messageId: `${sessionId}-wake` })).toContain('do not continue operating');
  });

  it('is part of the request built by the task path too, and absent without a stop', async () => {
    await say(`${sessionId}-1`, 'Click through my report');
    expect(applyTurnSystemContext('Click through my report', undefined, sessionId, () => null))
      .not.toContain('<computer_use_stopped>');
    await recordDesktopStop(sessionId);
    clock = Date.now() + 1_000;
    await say(`${sessionId}-2`, 'And now?');
    expect(applyTurnSystemContext('And now?', undefined, sessionId, () => null)).toContain('<computer_use_stopped>');
  });

  it('leaves the stop alone when the conversation is unknown', async () => {
    await expect(recordDesktopStop('no-such-session')).resolves.toBeUndefined();
    expect(buildDesktopStopNotice('no-such-session', {})).toBeNull();
  });
});
