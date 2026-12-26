import React from 'react';
import type { ToolCall } from '@shared/contract';
import { readSubagentResultImages } from '@shared/contract/subagentResultImage';
import type { TraceNode } from '@shared/contract/trace';
import { traceTerminalToolCall } from '../../../../../utils/toolCallTerminalState';
import { ImageResultDisplay } from './ToolResultMediaDisplays';

export function SubagentImagePreviews({ toolCall }: { toolCall: ToolCall }) {
  if (!toolCall.result?.success) return null;
  return <ImagePreviews images={toolCall.result.metadata?.images} />;
}

export function BackgroundReportImages({ nodes }: { nodes: TraceNode[] }) {
  return <ImagePreviews images={nodes.flatMap(node =>
    node.type === 'assistant_text' ? node.metadata?.subagentImages ?? [] : [])} />;
}

function ImagePreviews({ images }: { images: unknown }) {
  return readSubagentResultImages(images).map((image) => (
    <figure key={image.path} className="ml-6 mt-2">
      <ImageResultDisplay imagePath={image.path} alt={image.alt} />
      {image.caption && <figcaption className="text-xs text-zinc-500">{image.caption}</figcaption>}
    </figure>
  ));
}

export function FoldedTurnSubagentImagePreviews({ nodes }: { nodes: TraceNode[] }) {
  return nodes.map((node) => (
    node.type === 'tool_call' && node.toolCall
      ? <SubagentImagePreviews key={node.id} toolCall={traceTerminalToolCall(node.toolCall)} />
      : null
  ));
}
