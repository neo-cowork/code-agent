// FB-2140：发送前的 pin 屏障。pin 写入在途时发送要等；host 迟迟不返回时屏障到上限就放行，
// 不能把没有超时回滚的发送（目标发送）永远挂住；永不返回的那条也不能一直占着位，
// 否则之后每次发送都会再撞上它（PR#4187 review I1）。
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/hooks/useToast', () => ({
  toast: { show: vi.fn(), warning: vi.fn(), info: vi.fn(), error: vi.fn(), success: vi.fn() },
}));

import {
  enqueueSessionPinTask,
  flushPendingSessionPins,
  trackPendingCreatePin,
} from '../../../src/renderer/services/sessionPinQueue';

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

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
    let hungError: unknown;
    void enqueueSessionPinTask('sess-hang', () => new Promise<void>(() => {})).catch((error: unknown) => {
      hungError = error;
    });
    let released = false;
    const flushed = flushPendingSessionPins('sess-hang')!.then(() => { released = true; });
    await vi.advanceTimersByTimeAsync(19_000);
    expect(released).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    await flushed;
    expect(released).toBe(true);
    await flushMicrotasks();
    // 让位时调用方拿到明确失败，而不是永远等
    expect((hungError as Error | undefined)?.message).toBe('PIN_TASK_TIMEOUT');
  });
});

// 这两条留在文件末尾：修复前永不返回的占位会一直留在模块级集合里，放前面会连累后面的用例
describe('永不返回的 pin 任务不能一直占位（I1）', () => {
  it('会话 pin 写入一直不返回：到上限后让位，后面排队的写入照常开始，之后的发送不再等它', async () => {
    vi.useFakeTimers();
    let stuckError: unknown;
    void enqueueSessionPinTask('sess-stuck', () => new Promise<void>(() => {})).catch((error: unknown) => {
      stuckError = error;
    });
    let secondStarted = false;
    void enqueueSessionPinTask('sess-stuck', async () => {
      secondStarted = true;
    });
    await vi.advanceTimersByTimeAsync(19_000);
    await flushMicrotasks();
    expect(secondStarted).toBe(false);
    expect(flushPendingSessionPins('sess-stuck')).not.toBeNull();

    await vi.advanceTimersByTimeAsync(2_000);
    await flushMicrotasks();
    expect(secondStarted).toBe(true);
    expect(flushPendingSessionPins('sess-stuck')).toBeNull();
    expect((stuckError as Error | undefined)?.message).toBe('PIN_TASK_TIMEOUT');
  });

  it('建会话期间的 pin 任务一直不返回：到上限后让位，其他会话的发送不再被它挡住', async () => {
    vi.useFakeTimers();
    trackPendingCreatePin(new Promise<void>(() => {}));
    expect(flushPendingSessionPins('sess-unrelated')).not.toBeNull();

    await vi.advanceTimersByTimeAsync(20_001);
    await flushMicrotasks();
    expect(flushPendingSessionPins('sess-unrelated')).toBeNull();
  });
});
