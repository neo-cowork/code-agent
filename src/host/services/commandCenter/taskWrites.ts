import type { ToolResult } from '../../../shared/contract';
import { collectToolArtifactsFromMetadata, type NormalizedToolArtifactMeta } from '../../../shared/contract/artifactBlob';
import { isReadOnlyArtifactTool } from '../../../shared/contract/artifactRoleRegistry';

const writes = new WeakMap<object, Map<string, NormalizedToolArtifactMeta>>();

/**
 * Remember every file this background task wrote itself, including ones the deliverable filter drops,
 * such as a script or stylesheet a page loads. Another run can write in the same session meanwhile,
 * so only the task's own receipt proves the write.
 */
export function noteTaskWrites(task: object, result: ToolResult, tool?: string): void {
  if (!result.success) return;
  for (const artifact of collectToolArtifactsFromMetadata(result.metadata)) {
    if (!artifact.path || isReadOnlyArtifactTool(artifact.sourceTool ?? tool)) continue;
    const known = writes.get(task) ?? new Map<string, NormalizedToolArtifactMeta>();
    writes.set(task, known.set(artifact.path, artifact));
  }
}

/** The written files as material: being written alone never makes a file a deliverable. */
export function taskWrites(task: object): NormalizedToolArtifactMeta[] {
  return [...writes.get(task)?.values() ?? []].map(artifact => ({ ...artifact, role: 'material' as const }));
}
