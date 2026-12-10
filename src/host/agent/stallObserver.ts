// 前台一轮里「上次有可见进展」的观察器。节拍与阈值都在 FOREGROUND_STALL_TIMEOUTS：工具阶段
// 沿用 WORKFLOW_STALL_THRESHOLDS.N_SOFT_MS（与专家行「暂无进展」同一口径），模型阶段没有回答进展
// 到 MODEL_HINT_MS 就提示，两段都在 ESCALATE_MS 升级。
// 思考增量不算进展：模型一直在想、不出正文时也要提示；它只记进思考计数，让快照分得清
// 「在想、还没开始回答」和「还没回任何字」。
// 等审批或提问时时钟停住：这段时间不是模型卡住，卡片收起后也不许直接跳到「还是卡住」。

import { FOREGROUND_STALL_TIMEOUTS, WORKFLOW_STALL_THRESHOLDS } from '../../shared/constants';

export type StallPhase = 'tool' | 'model';

export interface StallNotice {
  level: 'hint' | 'escalated';
  phase: 'tool' | 'model';
  detail: string;
}

const streamTicks = new Map<string, number>();
const thinkingTicks = new Map<string, number>();
const decisionHolds = new Map<string, number>();

export function holdStallClock(sessionId: string | undefined): () => void {
  if (!sessionId) return () => {};
  decisionHolds.set(sessionId, (decisionHolds.get(sessionId) ?? 0) + 1);
  return () => {
    const left = (decisionHolds.get(sessionId) ?? 1) - 1;
    if (left <= 0) decisionHolds.delete(sessionId);
    else decisionHolds.set(sessionId, left);
  };
}

export function stallClockHeld(sessionId: string): boolean {
  return (decisionHolds.get(sessionId) ?? 0) > 0;
}

export function noteStreamProgress(sessionId: string): void {
  streamTicks.set(sessionId, (streamTicks.get(sessionId) ?? 0) + 1);
}

export function streamProgressOf(sessionId: string): number {
  return streamTicks.get(sessionId) ?? 0;
}

/** 思考增量：证明模型还活着，但不是回答进展，不重置卡住时钟。 */
export function noteStreamThinking(sessionId: string): void {
  thinkingTicks.set(sessionId, (thinkingTicks.get(sessionId) ?? 0) + 1);
}

export function streamThinkingOf(sessionId: string): number {
  return thinkingTicks.get(sessionId) ?? 0;
}

export function clearStreamProgress(sessionId: string): void {
  streamTicks.delete(sessionId);
  thinkingTicks.delete(sessionId);
}

class StallObserver {
  private lastProgressAt: number;
  private progressKey = '';
  private level: 'none' | 'hint' | 'escalated' = 'none';
  private shownDetail = '';

  constructor(now: number) {
    this.lastProgressAt = now;
  }

  noteProgress(key: string, now: number): boolean {
    if (key === this.progressKey) return false;
    this.progressKey = key;
    this.lastProgressAt = now;
    this.level = 'none';
    return true;
  }

  hold(now: number): boolean {
    const clear = this.level !== 'none';
    this.lastProgressAt = now;
    this.level = 'none';
    return clear;
  }

  /** 距上次可见进展的毫秒数：与 tick 判定同一个起点（审批暂停的时间不算）。 */
  idleMs(now: number): number {
    return now - this.lastProgressAt;
  }

  tick(now: number, phase: StallPhase, detail: string): StallNotice | null {
    const idle = this.idleMs(now);
    if (idle >= FOREGROUND_STALL_TIMEOUTS.ESCALATE_MS && this.level !== 'escalated') {
      return this.show('escalated', phase, detail);
    }
    // 工具阶段严格大于 N_SOFT_MS（专家行同口径）；模型阶段到点即提示，提示最迟晚一个检查间隔。
    const hintDue = phase === 'model'
      ? idle >= FOREGROUND_STALL_TIMEOUTS.MODEL_HINT_MS
      : idle > WORKFLOW_STALL_THRESHOLDS.N_SOFT_MS;
    if (hintDue && this.level === 'none') return this.show('hint', phase, detail);
    // 已经在提示时说法变了（例如等首字变成了只在思考），同一档位换成当前说法。
    if (this.level !== 'none' && detail !== this.shownDetail) return this.show(this.level, phase, detail);
    return null;
  }

  private show(level: 'hint' | 'escalated', phase: StallPhase, detail: string): StallNotice {
    this.level = level;
    this.shownDetail = detail;
    return { level, phase, detail };
  }
}

/** startForegroundStallWatch 的返回值：调用即停止观察；idleMs() 读观察器口径的空闲时长。 */
export interface ForegroundStallWatch {
  (): void;
  /** emit 回调里同步读（宿主日志用）：日志里的空闲时长与提示判定同源，emit 的参数形状不变。 */
  idleMs(): number;
}

export function startForegroundStallWatch(input: {
  snapshot: () => { progressKey: string; phase: StallPhase; detail: string; held: boolean };
  emit: (notice: StallNotice) => void;
  clear: () => void;
  now?: () => number;
  intervalMs?: number;
}): ForegroundStallWatch {
  const now = () => input.now?.() ?? Date.now();
  const observer = new StallObserver(now());
  const timer = setInterval(() => {
    const snap = input.snapshot();
    const at = now();
    if (snap.held) {
      if (observer.hold(at)) input.clear();
      return;
    }
    if (observer.noteProgress(snap.progressKey, at)) input.clear();
    const notice = observer.tick(at, snap.phase, snap.detail);
    if (notice) input.emit(notice);
  }, input.intervalMs ?? FOREGROUND_STALL_TIMEOUTS.CHECK_INTERVAL_MS);
  return Object.assign((): void => clearInterval(timer), {
    idleMs: () => observer.idleMs(now()),
  });
}
