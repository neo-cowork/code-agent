import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VOICE_TEARDOWN_DRAIN_MS } from '../../src/shared/constants/voice';
import type { Message } from '../../src/shared/contract/message';
import type { VoiceTransportHandle } from '../../src/shared/contract/voice';
import type { VoiceContinuityContext } from '../../src/host/services/voice/voiceContextAssembler';

const runtime = vi.hoisted(() => ({
  settings: { voice: { live: {} as Record<string, unknown>, userProfile: { enabled: true } } },
  connect: vi.fn(),
  updateInstructions: vi.fn(),
  withhold: false,
  messages: [] as Message[],
  heldContinuity: null as VoiceContinuityContext | null,
  triggerOwnerRecognized: null as (() => void) | null,
}));

vi.mock('../../src/host/services/voice/voiceMemoryContext', () => ({
  loadVoiceMemoryContext: async () => ({
    now: 1,
    earlierCalls: [{ voiceCallId: 'voice-thursday', lines: [{ at: 1, text: '周五要交方案' }] }],
    recentChat: [],
    recentTopics: null,
  }),
  buildVoiceMemoryBlock: (facts: { earlierCalls?: Array<{ lines: Array<{ text: string }> }> } | null) => {
    const text = facts?.earlierCalls?.[0]?.lines?.[0]?.text;
    return text ? `[Context — Earlier calls]\n- ${text}` : '';
  },
}));
vi.mock('../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ onSettingsUpdated: vi.fn(), getSettings: () => runtime.settings }),
}));
vi.mock('../../src/host/services/media/imageGenerationService', () => ({ getDashscopeApiKey: () => 'test-key' }));
vi.mock('../../src/host/services/voice/qwenOmniTransport', () => ({
  qwenOmniTransport: { id: 'dashscope-qwen-omni', connect: (...args: unknown[]) => runtime.connect(...args) },
}));
vi.mock('../../src/host/services/voice/realtimeTransport', () => ({ createRealtimeTransport: () => ({ connect: vi.fn() }) }));
vi.mock('../../src/host/services/voice/voiceAgentCoordinator', () => ({
  beginVoiceDispatch: vi.fn(),
  endVoiceDispatch: vi.fn(),
  pushVoiceTranscript: vi.fn(),
  setVoiceDispatchFocus: vi.fn(),
}));
vi.mock('../../src/host/services/voice/voiceTools', () => ({
  VOICE_TOOL_DEFINITIONS: [],
  executeVoiceTool: vi.fn(),
}));
vi.mock('../../src/host/services/voice/voiceUsageLedger', () => ({
  recordVoiceCall: vi.fn(),
  addTokenUsage: (current: Record<string, number> | undefined, added: Record<string, number>) =>
    Object.fromEntries(Object.entries(added).map(([key, value]) => [key, (current?.[key] ?? 0) + value])),
}));
vi.mock('../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    addMessageToSession: vi.fn(async () => undefined),
    patchSessionMetadata: vi.fn(async () => undefined),
    getSessionMetadata: vi.fn(() => undefined),
    getMessages: vi.fn(async () => runtime.messages),
  }),
}));
vi.mock('../../src/host/task', () => ({
  getTaskManager: () => ({
    getSessionState: () => ({ status: 'idle' }),
  }),
}));
vi.mock('../../src/host/permissions/modes', () => ({
  getPermissionModeManager: () => ({ markLiveVoiceSession: vi.fn(), clearLiveVoiceSession: vi.fn() }),
}));
vi.mock('../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('../../src/host/agent/agentRegistry', () => ({ resolveAgent: () => undefined }));
vi.mock('../../src/shared/contract/agentRegistry', () => ({ isPanelVisibleAgent: () => false }));
vi.mock('../../src/host/services/roleAssets/builtinRoles', () => ({ getBuiltinRoleVisual: () => undefined }));
vi.mock('../../src/host/services/voice/voiceTurnTaking', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/host/services/voice/voiceTurnTaking')>(),
  decideVoiceInterrupt: () => ({ terminal: false }),
  shouldDisarmHangup: () => false,
}));
vi.mock('../../src/host/services/voice/voiceprintService', () => ({
  prepareVoiceprintForCall: () => ({
    withholdContinuity: runtime.withhold,
    initialState: (continuity: VoiceContinuityContext | null) => {
      runtime.heldContinuity = runtime.withhold ? continuity : null;
      return { tracker: null, embedder: null, heldContinuity: runtime.heldContinuity };
    },
    activate: ({ state, attachContinuity }: {
      state: { heldContinuity: VoiceContinuityContext | null };
      attachContinuity: (held: VoiceContinuityContext) => void;
    }) => {
      runtime.triggerOwnerRecognized = () => {
        const held = state.heldContinuity;
        if (held) {
          state.heldContinuity = null;
          attachContinuity(held);
        }
      };
    },
  }),
  releaseVoiceprintForCall: vi.fn(),
}));

const { attachVoiceClient, endActiveVoiceSession } = await import('../../src/host/services/voice/voiceSessionService');

class FakeClient extends EventEmitter {
  static readonly OPEN = 1;
  readonly OPEN = FakeClient.OPEN;
  readyState = FakeClient.OPEN;
  send(): void {}
  close(): void { this.readyState = 3; }
}

function makeHandle(): VoiceTransportHandle {
  return {
    kind: 'relay',
    provider: 'qwen-omni',
    interrupt: vi.fn(() => null),
    updateInstructions: runtime.updateInstructions,
    close: vi.fn(async () => undefined),
    sendAudio: vi.fn(),
    commit: vi.fn(),
    respond: vi.fn(),
    queueAssistantItemDeletion: vi.fn(() => true),
    injectItem: vi.fn(),
    isResponding: vi.fn(() => false),
  };
}

function instructionsOf(): string {
  const call = runtime.connect.mock.calls[0]?.[0] as { config?: { instructions?: string } } | undefined;
  return call?.config?.instructions ?? '';
}

afterEach(async () => {
  const ending = endActiveVoiceSession();
  await vi.advanceTimersByTimeAsync(VOICE_TEARDOWN_DRAIN_MS).catch(() => undefined);
  await ending.catch(() => undefined);
  vi.useRealTimers();
  runtime.connect.mockReset();
  runtime.updateInstructions.mockReset();
  runtime.messages = [];
  runtime.heldContinuity = null;
  runtime.triggerOwnerRecognized = null;
  runtime.settings.voice.userProfile = { enabled: true };
});

function recentCallInSameSession(now: number): Message[] {
  const startedAt = now - 10 * 60_000;
  const endedAt = now - 8 * 60_000;
  return [
    {
      id: 'vp-recent-user',
      role: 'user',
      content: '布展灯光方案先按南翼展厅排。',
      timestamp: startedAt + 10_000,
      metadata: { source: 'voice', voiceCallId: 'vp-call-1' },
    },
    {
      id: 'vp-recent-summary',
      role: 'system',
      content: '语音通话结束，时长 2 分 0 秒',
      timestamp: endedAt,
      metadata: {
        source: 'voice',
        voiceCallSummary: {
          durationSec: 120,
          provider: 'qwen-omni',
          conversationModel: 'qwen3.5-omni-flash-realtime',
          workItemCount: 0,
          transcriptCount: 1,
          startedAt,
          endedAt,
          voiceCallId: 'vp-call-1',
        },
      },
    },
  ];
}

describe('voice memory withhold', () => {
  it('blanks earlier calls when voiceprint withholds continuity', async () => {
    vi.useFakeTimers();
    runtime.withhold = true;
    runtime.connect.mockResolvedValue(makeHandle());
    await attachVoiceClient(new FakeClient() as never, 'session-withhold');
    expect(instructionsOf()).not.toContain('周五要交方案');
    expect(instructionsOf()).not.toContain('[Context — Earlier calls]');
  });

  it('passes earlier calls into instructions when continuity is not withheld', async () => {
    vi.useFakeTimers();
    runtime.withhold = false;
    runtime.connect.mockResolvedValue(makeHandle());
    await attachVoiceClient(new FakeClient() as never, 'session-open');
    expect(instructionsOf()).toContain('[Context — Earlier calls]');
    expect(instructionsOf()).toContain('周五要交方案');
  });

  it('does not hold or release previous-call continuity after speaker recognition when profile sharing is disabled', async () => {
    vi.useFakeTimers({ now: new Date(2026, 10, 27, 15) });
    runtime.withhold = true;
    runtime.settings.voice.userProfile = { enabled: false };
    runtime.messages = recentCallInSameSession(Date.now());
    runtime.connect.mockResolvedValue(makeHandle());

    await attachVoiceClient(new FakeClient() as never, 'session-vp-off');
    expect(instructionsOf()).not.toContain('[Context — Recent voice]');
    expect(instructionsOf()).not.toContain('布展灯光方案先按南翼展厅排');
    expect(runtime.heldContinuity).toBeNull();

    runtime.triggerOwnerRecognized?.();
    expect(runtime.updateInstructions).not.toHaveBeenCalled();
  });

  it('still releases previous-call continuity after speaker recognition when profile sharing is enabled', async () => {
    vi.useFakeTimers({ now: new Date(2026, 10, 27, 15) });
    runtime.withhold = true;
    runtime.settings.voice.userProfile = { enabled: true };
    runtime.messages = recentCallInSameSession(Date.now());
    runtime.connect.mockResolvedValue(makeHandle());

    await attachVoiceClient(new FakeClient() as never, 'session-vp-on');
    expect(instructionsOf()).not.toContain('[Context — Recent voice]');
    expect(runtime.heldContinuity).not.toBeNull();

    runtime.triggerOwnerRecognized?.();
    expect(runtime.updateInstructions).toHaveBeenCalledTimes(1);
    const updated = runtime.updateInstructions.mock.calls[0][0] as string;
    expect(updated).toContain('[Context — Recent voice]');
    expect(updated).toContain('布展灯光方案先按南翼展厅排');
  });
});
