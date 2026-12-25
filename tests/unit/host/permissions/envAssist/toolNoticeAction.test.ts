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
  it('without it (web build) the button only opens Settings', async () => {
    expect(await card()).toMatchObject({ action: { kind: 'open_settings_pane', labelKey: 'env.allow.openSettings' } });
  });
  it('write-only access changes the Calendar button, not the sentence', async () => {
    bridge.present = true; bridge.calendarStatus = 4;
    expect(await card()).toMatchObject({ sentenceKey: 'env.sentence.calendar', action: { kind: 'open_settings_pane', labelKey: 'env.allow.openSettings' } });
  });
});
