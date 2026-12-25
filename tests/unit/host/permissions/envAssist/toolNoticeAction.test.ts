// Evidence class: hermetic-protocol (bridge presence stubbed). Not real-device proof.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const bridge = vi.hoisted(() => ({ present: false, calendarStatus: 0 }));
vi.mock('../../../../../src/host/permissions/envAssist/shellBridge/client', () => ({
  canRequestEnvGrant: async () => bridge.present,
  resolveShellBridgeClientFromEnv: () => bridge.present ? { post: async () => ({ status: bridge.calendarStatus }) } : null,
}));
vi.mock('../../../../../src/host/permissions/envAssist/settingsPane', () => ({ canOpenEnvSettings: () => true }));
// CI runs headless Linux, where a screenshot failure classifies as no display server; pin the macOS permission cause.
vi.mock('../../../../../src/host/permissions/envAssist/screenshotFailureCause', () => ({ detectScreenshotFailureCause: () => ({ kind: 'screen_recording_permission' }) }));
vi.mock('../../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({ getMessages: async () => [], addMessageToSession: async () => undefined }),
}));

import type { EnvAssistNotice } from '../../../../../src/shared/contract/envAssist';
import { publishEnvAssistToolNotice } from '../../../../../src/host/permissions/envAssist/toolNotice';

async function card(toolName = 'calendar'): Promise<EnvAssistNotice> {
  const metadata = toolName === 'calendar' ? { code: 'not_authorized' } : { failureCause: 'screen_recording_permission' };
  const result = { success: false, error: 'denied', metadata } as never;
  await publishEnvAssistToolNotice({ toolName, result, sessionId: `s-${Math.random()}`, runId: 'r', onEvent: () => undefined });
  return (result as { metadata: { envAssist: EnvAssistNotice } }).metadata.envAssist;
}

describe('env-assist card button kind follows the desktop shell bridge', () => {
  beforeEach(() => { bridge.present = false; bridge.calendarStatus = 0; });
  it('with the shell bridge the button asks macOS directly', async () => {
    bridge.present = true;
    expect(await card()).toMatchObject({ action: { kind: 'request_grant', labelKey: 'env.allow.calendar' } });
  });
  it('screen recording keeps opening Settings even with the bridge (macOS prompts for it only once ever)', async () => {
    bridge.present = true;
    expect((await card('screenshot')).action?.kind).toBe('open_settings_pane');
  });
  it.each([
    ['mail', 'mail', 'The emails were not read yet.'],
    ['mail_draft', 'mail', 'The draft was not created. Do not work around this by running osascript.'],
    ['reminders_create', 'reminders', 'Nothing was created. Do not work around this by running osascript.'],
    ['reminders', 'reminders', 'Reminders were not read yet.'],
    ['reminders_update', 'reminders', 'The reminder was not changed.'],
    ['reminders_delete', 'reminders', 'The reminder was not deleted.'],
    ['mail_send', 'mail', 'The email was not sent.'],
  ] as const)('⑤ %s keeps the result intact and only publishes the supported cards', async (toolName, target, error) => {
    bridge.present = true;
    const result = { success: false, error, metadata: { code: 'awaiting_permission' } };
    const modelResult = { ...result };
    const onEvent = vi.fn();
    const prepareParkedToolCallId = vi.fn(async () => 'should-not-park');
    const notice = await publishEnvAssistToolNotice({ toolName, result, modelResult, onEvent, prepareParkedToolCallId,
      sessionId: `pending-${toolName}`, runId: 'r' });
    if (target) {
      expect(notice).toMatchObject({ target: { id: target }, action: { kind: 'request_grant', labelKey: `env.allow.${target}` }, resume: { mode: 'manual' } });
      expect(onEvent.mock.calls.filter(([event]) => event.type === 'env_assist_notice')).toEqual([[{ type: 'env_assist_notice', data: notice }]]);
    } else {
      expect(notice).toBeNull();
      expect(onEvent).not.toHaveBeenCalled();
    }
    expect(result).toMatchObject({ error, metadata: { code: 'awaiting_permission' } });
    expect(modelResult).toMatchObject({ error, metadata: { code: 'awaiting_permission' } });
    expect(prepareParkedToolCallId).not.toHaveBeenCalled();
  });

  it('without it (web build) the button only opens Settings', async () => {
    expect(await card()).toMatchObject({ action: { kind: 'open_settings_pane', labelKey: 'env.allow.openSettings' } });
  });
  it('write-only access changes the Calendar button, not the sentence', async () => {
    bridge.present = true; bridge.calendarStatus = 4;
    expect(await card()).toMatchObject({ sentenceKey: 'env.sentence.calendar', action: { kind: 'open_settings_pane', labelKey: 'env.allow.openSettings' } });
  });
});
