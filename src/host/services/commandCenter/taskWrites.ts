import type { ToolResult } from '../../../shared/contract';
import { collectToolArtifactsFromMetadata, type NormalizedToolArtifactMeta } from '../../../shared/contract/artifactBlob';
import { isReadOnlyArtifactTool } from '../../../shared/contract/artifactRoleRegistry';
import { ITEM_HELD_MAX_BYTES } from '../../../shared/constants/itemVersions';
import type { OwnWrites } from './fileOrigins';
import { holdContent } from './itemCopies';

type Written = { artifact: NormalizedToolArtifactMeta; at: number; bytes?: Buffer };
type Work = { calls: Set<string>; files: Map<string, Written> };
const work = new WeakMap<object, Work>();

function workOf(task: object): Work {
  const known = work.get(task) ?? { calls: new Set<string>(), files: new Map<string, Written>() };
  work.set(task, known);
  return known;
}

/** Note a call before it runs, so a write recorded for it is never taken for somebody else's. */
export function noteTaskCall(task: object, callId: string): void {
  workOf(task).calls.add(callId);
}

/**
 * Remember every file this background task wrote itself, including ones the deliverable filter drops,
 * such as a script or stylesheet a page loads. Another run or a chat turn can write in the same session
 * meanwhile, so only the task's own receipt proves the write. The content is held as well: by the time
 * the task settles, somebody else may have written the same file.
 */
export function noteTaskWrites(task: object, result: ToolResult, tool?: string, at = Date.now()): void {
  const { calls, files } = workOf(task);
  calls.add(result.toolCallId);
  if (!result.success) return;
  for (const artifact of collectToolArtifactsFromMetadata(result.metadata)) {
    if (!artifact.path || isReadOnlyArtifactTool(artifact.sourceTool ?? tool)) continue;
    files.delete(artifact.path);
    const held = [...files.values()].reduce((sum, file) => sum + (file.bytes?.length ?? 0), 0);
    files.set(artifact.path, { artifact, at, bytes: holdContent(artifact.path, ITEM_HELD_MAX_BYTES - held) });
  }
}

/** The written files as material: being written alone never makes a file a deliverable. */
export function taskWrites(task: object): NormalizedToolArtifactMeta[] {
  return [...work.get(task)?.files.values() ?? []].map(({ artifact }) => ({ ...artifact, role: 'material' as const }));
}

/** What this task can prove about its own writes. */
export function ownWrites(task: object): OwnWrites {
  const { calls, files } = workOf(task);
  return { calls: [...calls], files: [...files].map(([file, { at, bytes }]) => ({ path: file, at, bytes })) };
}

/** A settled task needs its receipts again, but no longer the content. */
export function releaseHeldContent(task: object): void {
  for (const file of work.get(task)?.files.values() ?? []) delete file.bytes;
}
