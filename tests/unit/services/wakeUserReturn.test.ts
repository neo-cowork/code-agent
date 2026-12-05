import { beforeEach, describe, expect, it, vi } from 'vitest';
const cancelForSession = vi.hoisted(() => vi.fn());
const addMessageToSession = vi.hoisted(() => vi.fn());
vi.mock('../../../src/host/services/wake/wakeService', () => ({ getWakeService: () => ({ cancelForSession }) }));
vi.mock('../../../src/host/services/infra/sessionManager', () => ({ getSessionManager: () => ({ addMessageToSession }) }));
const locale = vi.hoisted(() => ({ value: 'zh' as 'zh' | 'en' }));
vi.mock('../../../src/host/config/hostUiLocale', () => ({ getHostUiLocale: () => locale.value }));
import { cancelTimeWakesOnUserReturn } from '../../../src/host/services/wake/userReturn';
beforeEach(() => { vi.clearAllMocks(); cancelForSession.mockReturnValue(1); locale.value = 'zh'; });
describe('user return wiring', () => {
  it('cancels time wakes and persists a session receipt', async () => {
    await cancelTimeWakesOnUserReturn('user-session');
    expect(cancelForSession).toHaveBeenCalledWith('user-session', 'time');
    expect(addMessageToSession).toHaveBeenCalledWith('user-session', expect.objectContaining({
      role: 'system', content: expect.stringContaining('已取消 1 个定时唤醒'),
    }));
  });
  it.each([{ inputSource: 'automation' as const }, { historyVisibility: 'meta' as const },
    { inputHistoryVisibility: 'meta' as const }])('preserves wakes for automated input: %j', async (options) => {
    await cancelTimeWakesOnUserReturn('s', options);
    expect(cancelForSession).not.toHaveBeenCalled();
    expect(addMessageToSession).not.toHaveBeenCalled();
  });
  it('does not create a receipt without a cancelled wake', async () => {
    cancelForSession.mockReturnValue(0);
    await expect(cancelTimeWakesOnUserReturn('s')).resolves.toBeUndefined();
    expect(addMessageToSession).not.toHaveBeenCalled();
  });
  // PR#4425 I1：/api/run 主链拿返回的回执当场推进聊天流，所以回执要原样返回、跟界面语言走。
  it('returns the persisted receipt so a live chat stream can show it', async () => {
    const note = await cancelTimeWakesOnUserReturn('user-session');
    expect(note?.role).toBe('system');
    expect(note).toBe(addMessageToSession.mock.calls[0]?.[1]);
  });
  it('writes the receipt in the UI language', async () => {
    locale.value = 'en';
    cancelForSession.mockReturnValue(2);
    const note = await cancelTimeWakesOnUserReturn('user-session');
    expect(note?.content).toBe("You're back, so 2 timed wake-ups were cancelled; anything waiting for an automation or event is still set.");
  });
});
