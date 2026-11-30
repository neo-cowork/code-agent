// FB-2140：发送前的 pin 屏障。pin 写入在途时发送要等；host 迟迟不返回时屏障到上限就放行，
// 不能把没有超时回滚的发送（目标发送）永远挂住。
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/hooks/useToast', () => ({
  toast: { show: vi.fn(), warning: vi.fn(), info: vi.fn(), error: vi.fn(), success: vi.fn() },
}));

import { enqueueSessionPinTask, flushPendingSessionPins } from '../../../src/renderer/services/sessionPinQueue';

afterEach(() => {
  vi.useRealTimers();
});

describe('flushPendingSessionPins', () => {
  it('没有在途 pin 写入时返回 null，发送路径不多让出微任务', () => {
    expect(flushPendingSessionPins('sess-idle')).toBeNull();
  });

  it('在途写入完成后才放行', async () => {
    const hold: { finish?: () => void } = {};
    const task = enqueueSessionPinTask('sess-wait', () => new Promise<void>((resolve) => { hold.finish = resolve; }));
    let released = false;
    const flushed = flushPendingSessionPins('sess-wait')!.then(() => { released = true; });
    await Promise.resolve();
    expect(released).toBe(false);
    hold.finish?.();
    await task;
    await flushed;
    expect(released).toBe(true);
  });

  it('写入一直不返回时，屏障到上限就放行', async () => {
    vi.useFakeTimers();
    void enqueueSessionPinTask('sess-hang', () => new Promise<void>(() => {}));
    let released = false;
    const flushed = flushPendingSessionPins('sess-hang')!.then(() => { released = true; });
    await vi.advanceTimersByTimeAsync(19_000);
    expect(released).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    await flushed;
    expect(released).toBe(true);
  });
});
