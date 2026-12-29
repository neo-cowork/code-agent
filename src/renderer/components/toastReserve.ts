export const DENIED_NOTICE_KEY = 'notification-denied';

// 全局 toast 底部让位契约与拒绝提示可见性契约：
// ToastContainer 已迁至右上安全区，发布 --toast-reserve: 0px；保留通道以便既有订阅方
// （features/chat/useSessionEntryScroll.ts 与单测）保持稳定零占位。
const TOAST_RESERVE_VAR = '--toast-reserve';
const TOAST_RESERVE_CHANGE_EVENT = 'toast-reserve-change';

/** 把当前 toast 占位（px）发布到根节点，并同步广播给订阅方；0 表示底部无需占位。 */
export function setToastReserve(reserve: number): void {
  document.documentElement.style.setProperty(TOAST_RESERVE_VAR, `${reserve}px`);
  window.dispatchEvent(new CustomEvent(TOAST_RESERVE_CHANGE_EVENT, { detail: { reserve } }));
}

/** 读取当前已发布的占位（px）；列表在 toast 已显示期间才挂上时，用它作 delta 的起点。 */
export function readToastReserve(): number {
  const value = parseFloat(document.documentElement.style.getPropertyValue(TOAST_RESERVE_VAR));
  return Number.isFinite(value) ? value : 0;
}

/** 订阅占位变化（含归零），返回取消订阅函数。 */
export function subscribeToastReserveChange(listener: (reserve: number) => void): () => void {
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<{ reserve: number }>).detail;
    if (detail && typeof detail.reserve === 'number') listener(detail.reserve);
  };
  window.addEventListener(TOAST_RESERVE_CHANGE_EVENT, handler);
  return () => window.removeEventListener(TOAST_RESERVE_CHANGE_EVENT, handler);
}

// 底部决策卡（审批/提问/计划确认）展开时，通知全局 toast 暂时避让到顶部安全区，
// 防止浮动提示盖住提问输入框或审批按钮（NEO-026）。
const activeBottomObstructions = new Set<string>();
const obstructionListeners = new Set<() => void>();

export function setToastBottomObstruction(id: string, active: boolean): void {
  const prev = activeBottomObstructions.size > 0;
  if (active) activeBottomObstructions.add(id);
  else activeBottomObstructions.delete(id);
  if ((activeBottomObstructions.size > 0) !== prev) {
    obstructionListeners.forEach((listener) => listener());
  }
}

export function hasToastBottomObstruction(): boolean {
  return activeBottomObstructions.size > 0;
}

export function subscribeToastBottomObstruction(listener: () => void): () => void {
  obstructionListeners.add(listener);
  return () => {
    obstructionListeners.delete(listener);
  };
}

let deniedNoticeExposed: boolean | null = null;
const deniedExposureListeners = new Set<(exposed: boolean) => void>();

/** ToastContainer 上报拒绝提示卡在当前视口与栈裁切区内的实际可见性；null 表示无挂载/无布局。 */
export function reportDeniedNoticeExposure(exposed: boolean | null): void {
  const prev = deniedNoticeExposed;
  deniedNoticeExposed = exposed;
  if (exposed !== null && exposed !== prev) {
    deniedExposureListeners.forEach((listener) => listener(exposed));
  }
}

export function isDeniedNoticeExposed(): boolean {
  return deniedNoticeExposed !== false;
}

export function subscribeDeniedNoticeExposure(listener: (exposed: boolean) => void): () => void {
  deniedExposureListeners.add(listener);
  return () => {
    deniedExposureListeners.delete(listener);
  };
}
