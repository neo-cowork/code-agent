export type ItemStatus = 'planned' | 'working' | 'waiting' | 'needsYou' | 'delivered' | 'done' | 'cancelled';
export type ItemWait = { reason: string; wake?: string; nextCheck?: number };
export type ItemVersion = {
  id: string;
  startedAt: number;
  source: 'run' | 'chat';
  text?: string;
  files: { path: string; copy?: string; digest?: string }[];
};
export interface SessionItem {
  id: string;
  sessionId: string;
  title: string;
  sourceId: string;
  sourceText: string;
  expected: string[];
  status: ItemStatus;
  wait?: ItemWait;
  reason?: 'failed' | 'partial' | 'interrupted' | 'missing' | 'approval';
  missing?: string;
  version: number;
  versions: ItemVersion[];
}
export type ItemDecision = { sessionId: string; itemId: string; expectedVersion: number; confirm?: boolean };
export type ItemReceipt = { code: 'ok' | 'item_changed' | 'not_found' | 'item_has_open_work'; work?: string[] };
