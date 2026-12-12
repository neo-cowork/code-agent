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
const streamProgressAt = new Map<string, number>();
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

/** 可见进展：计数进卡住快照，落下的时刻是空闲时长的起点（不是轮询看到它的那一拍）。 */
export function noteStreamProgress(sessionId: string): void {
  streamTicks.set(sessionId, (streamTicks.get(sessionId) ?? 0) + 1);
  streamProgressAt.set(sessionId, Date.now());
}

export function streamProgressOf(sessionId: string): number {
  return streamTicks.get(sessionId) ?? 0;
}

/** 最近一次可见进展落下的时刻；这一轮还没有过就是 undefined。 */
export function streamProgressAtOf(sessionId: string): number | undefined {
  return streamProgressAt.get(sessionId);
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
  streamProgressAt.delete(sessionId);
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

  /**
   * 快照的 key 变了 = 有进展，空闲时钟从进展落下的那一刻（progressAt）重新起算。轮询最多晚一个
   * 检查间隔才看到，按拍记会把空闲时长少算那么多。
   */
  noteProgress(key: string, now: number, progressAt?: number): boolean {
    if (key === this.progressKey) return false;
    const first = this.progressKey === '';
    this.progressKey = key;
    // 时刻说不清（快照没给、不比已记的新、或将来的）就按现在算：刚发生的进展不能被算成已经空闲很久。
    // 头一拍的 clear 不算进展：开跑那一刻已经记下了，它只是清掉上一轮留下的提示。
    if (progressAt !== undefined && progressAt <= now && (first || progressAt > this.lastProgressAt)) {
      this.lastProgressAt = Math.max(progressAt, this.lastProgressAt);
    } else if (!first) {
      this.lastProgressAt = now;
    }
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
  /** progressAt：进展落下的时刻；缺省或不可信（比已记的早、将来的）时按看到它的那一拍算。 */
  snapshot: () => { progressKey: string; phase: StallPhase; detail: string; held: boolean; progressAt?: number };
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
    if (observer.noteProgress(snap.progressKey, at, snap.progressAt)) input.clear();
    const notice = observer.tick(at, snap.phase, snap.detail);
    if (notice) input.emit(notice);
  }, input.intervalMs ?? FOREGROUND_STALL_TIMEOUTS.CHECK_INTERVAL_MS);
  return Object.assign((): void => clearInterval(timer), {
    idleMs: () => observer.idleMs(now()),
  });
}
