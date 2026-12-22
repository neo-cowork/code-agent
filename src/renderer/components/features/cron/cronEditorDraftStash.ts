// ============================================================================
// 编辑器草稿的「去设置」暂存（N-CRON-WEBHOOK-CLOUD-HOOK-FU1）
// 打开设置页会卸载自动化面板（App.tsx 三元：showSettings 优先于 showCronCenter），
// 编辑器的本地 draft 随之丢失。去配置云端服务前把草稿暂存到模块变量，回来时
// 编辑器重新打开（isEditorOpen 在 cronStore 里不丢）由 effect 取回——用户不必重填整张表单。
// 只在内存，一次性取用。
// ============================================================================
import type { SimpleFrequency } from './CronSimpleCreate';
import type { CronJobDraft } from './types';

let stashed: { draft: CronJobDraft; jobId?: string } | null = null;

export function stashCronEditorDraft(draft: CronJobDraft, jobId?: string): void {
  stashed = { draft, jobId };
}

export function takeCronEditorDraft(jobId?: string): CronJobDraft | null {
  const entry = stashed;
  stashed = null;
  return entry && entry.jobId === jobId ? entry.draft : null;
}

/** 返回落点被放弃（用户从设置去了别处）时作废暂存：之后的「新建任务」给全新空白草稿。 */
export function discardCronEditorDraft(): void {
  stashed = null;
}

// 简单表单保留控件的原始值，包括用户尚未覆盖的自动频率和时间。
export interface SimpleCronEditorDraft {
  goal: string;
  name: string;
  freqPick: SimpleFrequency | null;
  timePick: string | null;
  weekdayPick: string | null;
  intervalHours: string;
  onceAt: string;
  roleId: string;
  libraryProjectId: string;
  runsOn: CronJobDraft['runsOn'];
  resultChannel: string;
  urgencyCriteria: string;
  maxRunBudget: string;
  folderMetadata: Record<string, unknown> | undefined;
}

let simpleDraft: SimpleCronEditorDraft | null = null;

export function readSimpleCronEditorDraft(): SimpleCronEditorDraft | null {
  return simpleDraft;
}

export function stashSimpleCronEditorDraft(draft: SimpleCronEditorDraft | null): void {
  simpleDraft = draft;
}
