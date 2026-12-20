import tasks from './tasks.json' with { type: 'json' };

const prefix = 'mcp__cua-driver__';
const windowState = prefix + 'get_window_state';
const inputs = new Set(['click', 'double_click', 'right_click', 'drag', 'type_text', 'press_key',
  'hotkey', 'set_value', 'scroll', 'move_cursor', 'bring_to_front'].map(name => prefix + name));
const listWindows = prefix + 'list_windows';
const observations = new Set([windowState, listWindows, prefix + 'zoom']);

type Call = {
  taskId: string;
  session: string;
  id: string;
  tool: string;
  pid: number;
  window: number;
  ok: boolean;
  mutation?: boolean;
  receipt: string;
};

type Trial = {
  task: keyof typeof tasks;
  parent: string;
  delegate: { session: string; tool: string; child: string; receipt: string };
  child: string;
  pid: number;
  window: number;
  file: string;
  calls: Call[];
  elapsedMs: number;
  terminalReceipt: string;
  handoffs: number;
  takeovers: number;
  failure?: 'element not found' | 'wrong click' | 'input method' | 'unverified' | 'over budget';
  check: { matched: boolean; windowReceipt: string; reopened?: string; clearedFilterReceipt?: string };
};

// Input is the reviewer's chronological call ledger, one entry per invocation.
// A receipt points into the original evidence, not the agent's completion text.
export function score(trial: Trial) {
  const { calls, delegate, check, child, parent, task } = trial;
  const actions = calls.filter(c => inputs.has(c.tool));
  const summary = {
    actions: new Set(actions.map(c => c.id)).size,
    observations: new Set(calls.filter(c => observations.has(c.tool)).map(c => c.id)).size,
    elapsedMs: trial.elapsedMs, handoffs: trial.handoffs, takeovers: trial.takeovers,
  };
  const linked = parent && child && parent !== child && delegate.session === parent &&
    delegate.tool === 'delegate_task' && delegate.child === child && delegate.receipt;
  const target = trial.pid > 0 && trial.window > 0;
  const attributable = (c: Call) => c.id && c.receipt && c.session === parent && c.taskId === child;
  const onTarget = (c: Call) => c.pid === trial.pid && c.window === trial.window;
  const attempted = Boolean(linked && target && actions.some(c => attributable(c) && onTarget(c)));
  const scoped = target && new Set(calls.map(c => c.id)).size === calls.length &&
    calls.every(c => attributable(c) &&
      (c.tool === listWindows
        ? !c.mutation && (c.pid === 0 || c.pid === trial.pid) && (c.window === 0 || c.window === trial.window)
        : onTarget(c) && (inputs.has(c.tool) || observations.has(c.tool))));
  const mutation = actions.some(c => c.ok === true && c.mutation === true);
  const lastInput = calls.map(c => inputs.has(c.tool)).lastIndexOf(true);
  const confirmed = calls.slice(lastInput + 1).some(c => c.tool === windowState && c.ok === true);
  const result = Object.hasOwn(tasks, task) && check.matched === true && check.windowReceipt &&
    (task !== 'save' || (trial.file.startsWith('/') && check.reopened === trial.file)) &&
    (task !== 'filter' || check.clearedFilterReceipt);
  const pass = Boolean(linked && scoped && mutation && confirmed && result && trial.terminalReceipt &&
    trial.takeovers === 0 && Number.isInteger(trial.handoffs) && trial.handoffs >= 0 &&
    Number.isFinite(trial.elapsedMs) && trial.elapsedMs > 0 && !trial.failure);
  return { ...summary, attempted, pass, failure: pass ? null : trial.failure ?? 'unverified' };
}
