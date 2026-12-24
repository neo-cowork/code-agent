import type { ToolResult } from '../../../shared/contract';
import { collectToolArtifactsFromMetadata, type NormalizedToolArtifactMeta } from '../../../shared/contract/artifactBlob';
import { isDeliverableArtifact, isReadOnlyArtifactTool } from '../../../shared/contract/artifactRoleRegistry';

const writes = new WeakMap<object, Map<string, NormalizedToolArtifactMeta>>();

/**
 * Remember a file this background task wrote itself that is not a deliverable, such as the script
 * a page loads. Another run can write in the same session meanwhile, so only a receipt proves it.
 */
export function noteMaterialWrites(task: object, result: ToolResult, tool?: string): void {
  if (!result.success) return;
  for (const artifact of collectToolArtifactsFromMetadata(result.metadata)) {
    if (!artifact.path || isDeliverableArtifact(artifact) || isReadOnlyArtifactTool(artifact.sourceTool ?? tool)) continue;
    const known = writes.get(task) ?? new Map<string, NormalizedToolArtifactMeta>();
    writes.set(task, known.set(artifact.path, { ...artifact, role: 'material' }));
  }
}

export function materialWrites(task: object): NormalizedToolArtifactMeta[] {
  return [...writes.get(task)?.values() ?? []];
}
