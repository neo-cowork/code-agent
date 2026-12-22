import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DoomLoopGuard } from '../../../src/host/agent/runtime/doomLoopGuard';
import {
  answerDoomLoopHandback,
  emitDoomLoopStopNotice,
  releaseDoomLoopHandbackForSteer,
  settleDoomLoopHandback,
} from '../../../src/host/agent/runtime/doomLoopHandback';
import { takeUnattendedApprovalTimeout } from '../../../src/host/agent/unattendedApprovalTerminal';
import { setBrowserWindowInteractionProbe } from '../../../src/host/platform/windowBridge';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';

function host(partial: {
  sessionId: string;
  unattendedTurn?: boolean;
  onEvent?: RuntimeContext['onEvent'];
  runAbortController?: AbortController | null;
}): RuntimeContext {
  return {
    sessionId: partial.sessionId,
    unattendedTurn: partial.unattendedTurn,
    onEvent: partial.onEvent ?? vi.fn(),
    control: { runAbortController: partial.runAbortController ?? null },
  } as never;
}

describe('doom loop handback', () => {
  afterEach(() => {
    vi.useRealTimers();
    setBrowserWindowInteractionProbe(null);
  });

  it('无人值守不等人，原因码进执行记录', async () => {
    await expect(settleDoomLoopHandback(
      host({ sessionId: 'cron-1', unattendedTurn: true }),
      new DoomLoopGuard(),
      1,
      vi.fn(),
    )).resolves.toBe('stop');
    expect(takeUnattendedApprovalTimeout('cron-1')).toBe('DOOM_LOOP_HANDBACK_STOP');
  });

  it('交互会话点换方法才续跑，超时则停止', async () => {
    setBrowserWindowInteractionProbe(() => true);
    vi.useFakeTimers();
    const inject = vi.fn();
    const pending = settleDoomLoopHandback(host({ sessionId: 'chat-1', onEvent: vi.fn() }), new DoomLoopGuard(), 1, inject, 60_000);
    expect(answerDoomLoopHandback('chat-1', 'retry')).toBe(true);
    await expect(pending).resolves.toBe('retry');
    expect(inject).toHaveBeenCalledOnce();

    const timed = settleDoomLoopHandback(host({ sessionId: 'chat-2', onEvent: vi.fn() }), new DoomLoopGuard(), 1, vi.fn(), 60_000);
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(timed).resolves.toBe('stop');
    expect(answerDoomLoopHandback('chat-2', 'stop')).toBe(false);
  });

  it('取消立刻停，上一轮计时器不会清掉新的等待', async () => {
    setBrowserWindowInteractionProbe(() => true);
    const controller = new AbortController();
    const cancelled = settleDoomLoopHandback(
      host({ sessionId: 'chat-3', onEvent: vi.fn(), runAbortController: controller }),
      new DoomLoopGuard(),
      1,
      vi.fn(),
      60_000,
    );
    controller.abort();
    await expect(cancelled).resolves.toBe('stop');
    expect(answerDoomLoopHandback('chat-3', 'retry')).toBe(false);

    vi.useFakeTimers();
    const first = settleDoomLoopHandback(host({ sessionId: 'chat-4', onEvent: vi.fn() }), new DoomLoopGuard(), 1, vi.fn(), 30_000);
    const secondInject = vi.fn();
    const second = settleDoomLoopHandback(host({ sessionId: 'chat-4', onEvent: vi.fn() }), new DoomLoopGuard(), 1, secondInject, 90_000);
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(first).resolves.toBe('stop');
    expect(answerDoomLoopHandback('chat-4', 'retry')).toBe(true);
    await expect(second).resolves.toBe('retry');
    expect(secondInject).toHaveBeenCalledOnce();
  });

  it('没有界面或无人值守时立刻停，不发卡片', async () => {
    setBrowserWindowInteractionProbe(() => false);
    const quiet = vi.fn();
    await expect(settleDoomLoopHandback(host({ sessionId: 'eval-1', onEvent: quiet }), new DoomLoopGuard(), 4, vi.fn()))
      .resolves.toBe('stop');
    expect(quiet).not.toHaveBeenCalled();

    setBrowserWindowInteractionProbe(() => true);
    const cron = vi.fn();
    await expect(settleDoomLoopHandback(
      host({ sessionId: 'cron-ui', unattendedTurn: true, onEvent: cron }),
      new DoomLoopGuard(),
      2,
      vi.fn(),
    )).resolves.toBe('stop');
    expect(cron).not.toHaveBeenCalled();
    expect(takeUnattendedApprovalTimeout('cron-ui')).toBe('DOOM_LOOP_HANDBACK_STOP');
  });

  it('改口发新消息会结束等待并继续这一轮，不再注入换方法提示', async () => {
    setBrowserWindowInteractionProbe(() => true);
    const inject = vi.fn();
    const pending = settleDoomLoopHandback(
      host({ sessionId: 'desk-steer', onEvent: vi.fn() }),
      new DoomLoopGuard(),
      3,
      inject,
    );
    expect(releaseDoomLoopHandbackForSteer('desk-steer')).toBe(true);
    await expect(pending).resolves.toBe('retry');
    expect(inject).not.toHaveBeenCalled();
  });

  it('有界面才发卡片，运行被取消时不等待', async () => {
    setBrowserWindowInteractionProbe(() => true);
    const onEvent = vi.fn();
    const controller = new AbortController();
    const pending = settleDoomLoopHandback(
      host({ sessionId: 'desk-1', onEvent, runAbortController: controller }),
      new DoomLoopGuard(),
      3,
      vi.fn(),
    );
    expect(onEvent).toHaveBeenCalledWith({ type: 'doom_loop_handback', data: { sessionId: 'desk-1' } });
    controller.abort();
    await expect(pending).resolves.toBe('stop');
  });

  it('reports only this turn’s nonempty written files on a multi-file stop', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'neo-stopped-'));
    try {
      await writeFile(join(dir, 'intro.mp4'), 'sample');
      await writeFile(join(dir, 'old.html'), 'old');
      const persist = vi.fn();
      const ctx = {
        workingDirectory: dir,
        messages: [{ role: 'user', content: '参考 old.html 做 intro.mp4 和 welcome.html，参考 ../hidden.html', timestamp: 20 }],
        nudgeManager: { getModifiedFilesSince: () => ['intro.mp4', 'welcome.html'] },
        turn: {}, onEvent: vi.fn(),
      } as unknown as RuntimeContext;
      await emitDoomLoopStopNotice(ctx, { generateId: () => 'm', addAndPersistMessage: persist } as never);
      const text = persist.mock.calls[0][0].content;
      expect(text).toContain('!open:intro.mp4');
      expect(text).toContain('welcome.html · 未核实');
      expect(text).toContain('old.html · 未核实');
      expect(text).not.toContain('hidden.html');
      expect(text).not.toContain(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('stop 后留一条助手消息：按用户语言说明卡住并提示可以回复换思路', async () => {
    const persisted: Array<{ role: string; content: string }> = [];
    const assembly = { generateId: () => 'm1', addAndPersistMessage: vi.fn(async (m) => { persisted.push(m); }) };
    const onEvent = vi.fn();
    const make = (text: string) => ({
      messages: [{ role: 'user', content: text }],
      turn: { effortLevel: 'medium' },
      onEvent,
    }) as never;

    await emitDoomLoopStopNotice(make('做一份家庭月度开支表'), assembly as never);
    await emitDoomLoopStopNotice(make('make a budget sheet'), assembly as never);

    expect(persisted[0]).toMatchObject({ role: 'assistant' });
    expect(persisted[0].content).toContain('重复同一个步骤');
    expect(persisted[1].content).toContain('stuck repeating the same step');
    expect(onEvent).toHaveBeenCalledWith({ type: 'message', data: persisted[0] });
  });
});

it('reconciles ordinary incomplete multi-output replies, including replay parts, only once', async () => {
  const { reconcileFinalOutputs } = await import('../../../src/host/agent/runtime/requestedOutputs');
  const ctx = {
    workingDirectory: tmpdir(),
    messages: [{ role: 'user', content: '逐件交付 illustration.png、movie.mp4、play.html，附上原网页和原 PPTX 供对照' }],
  } as unknown as RuntimeContext;
  const message = { role: 'assistant', content: '未生成。', contentParts: [{ type: 'text', text: '未生成。' }] } as RuntimeContext['messages'][number];
  await reconcileFinalOutputs(ctx, message);
  await reconcileFinalOutputs(ctx, message);
  for (const name of ['illustration.png', 'movie.mp4', 'play.html', '原网页', '原PPTX']) {
    expect(message.content.split(name)).toHaveLength(2);
  }
  expect(message.contentParts?.map(part => part.type === 'text' && part.text).join('')).toBe(message.content);
  expect(message.content).not.toContain('!open:');
});
