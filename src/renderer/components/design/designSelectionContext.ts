import { IMAGE_MULTI_REF } from '@shared/constants/visualModels';
import { DESIGN_MODEL_SELECTION_HINT } from '../../i18n/designModelText';
import {
  isImageNode,
  isReferenceNode,
  isVideoNode,
  type CanvasNode,
} from './designCanvasTypes';
import { groupKey } from './variantSpine';

export type DesignSelectionNodeType = 'image' | 'video';

export interface DesignSelectionContextNode {
  id: string;
  type: DesignSelectionNodeType;
  src: string;
  bounds: { x: number; y: number; width: number; height: number };
  label?: string;
  prompt?: string;
  parentId?: string;
  groupId: string;
  chosen: boolean;
  role: 'reference' | 'output';
}

export interface DesignSelectionContext {
  selectedIds: string[];
  nodes: DesignSelectionContextNode[];
  primary?: DesignSelectionContextNode;
  multi: boolean;
  summary: string;
}

function toContextNode(node: CanvasNode): DesignSelectionContextNode | null {
  const type: DesignSelectionNodeType = isVideoNode(node) ? 'video' : isImageNode(node) ? 'image' : 'image';
  if (type !== 'image' && type !== 'video') return null;
  return {
    id: node.id,
    type,
    src: node.src,
    bounds: { x: node.x, y: node.y, width: node.width, height: node.height },
    ...(node.label ? { label: node.label } : {}),
    ...(node.prompt ? { prompt: node.prompt } : {}),
    ...(node.parentId ? { parentId: node.parentId } : {}),
    groupId: groupKey(node),
    chosen: node.chosen === true,
    role: isReferenceNode(node) ? 'reference' : 'output',
  };
}

export function buildDesignSelectionContext(
  nodes: readonly CanvasNode[],
  selectedIds: readonly string[],
): DesignSelectionContext | null {
  const byId = new Map(nodes.filter((n) => !n.discarded).map((node) => [node.id, node]));
  const selected = selectedIds
    .map((id) => byId.get(id))
    .filter((node): node is CanvasNode => Boolean(node))
    .map(toContextNode)
    .filter((node): node is DesignSelectionContextNode => node !== null);
  if (selected.length === 0) return null;
  const summary = selected
    .map((node) => `${node.type}:${node.label || node.prompt || node.id}`)
    .join(' | ');
  return {
    selectedIds: selected.map((node) => node.id),
    nodes: selected,
    primary: selected[0],
    multi: selected.length > 1,
    summary,
  };
}

export function selectionPromptHint(context: DesignSelectionContext | null | undefined): string | undefined {
  if (!context || context.nodes.length === 0) return undefined;
  const lines = [
    DESIGN_MODEL_SELECTION_HINT.header(context.nodes.length),
    ...context.nodes.map((node, index) => {
      const title = node.label || node.prompt || node.id;
      return `${index + 1}. ${node.type} ${node.id} (${node.role}) ${title} ` +
        `bounds=${Math.round(node.bounds.x)},${Math.round(node.bounds.y)},${Math.round(node.bounds.width)}x${Math.round(node.bounds.height)}`;
    }),
    DESIGN_MODEL_SELECTION_HINT.footer,
  ];
  return lines.join('\n');
}

export function firstSelectedImageNode(
  nodes: readonly CanvasNode[],
  context: DesignSelectionContext | null | undefined,
): CanvasNode | undefined {
  const id = context?.nodes.find((node) => node.type === 'image')?.id;
  return id ? nodes.find((node) => node.id === id && isImageNode(node) && !node.discarded) : undefined;
}

/** 选中的图片节点（选择顺序），最多 limit 个；图 1/2/3 的指代顺序即此顺序。 */
export function selectedImageNodes(
  nodes: readonly CanvasNode[],
  context: DesignSelectionContext | null | undefined,
  limit: number,
): CanvasNode[] {
  const picked: CanvasNode[] = [];
  for (const sel of context?.nodes ?? []) {
    if (sel.type !== 'image') continue;
    const node = nodes.find((n) => n.id === sel.id && isImageNode(n) && !n.discarded);
    if (node) picked.push(node);
    if (picked.length >= limit) break;
  }
  return picked;
}

/**
 * 解析画布出图实际附带的参考图节点（选择顺序，最多 IMAGE_MULTI_REF.MAX_REFERENCE_IMAGES 张）：
 * 优先取当前选中的未淘汰图片节点；若未选中任何图片，回退到画布上第一张未淘汰的参考图节点。
 */
export function pickCanvasReferenceNodes(
  nodes: readonly CanvasNode[],
  selectedIds: readonly string[],
): CanvasNode[] {
  const selectionContext = buildDesignSelectionContext(nodes, selectedIds);
  const selectedRefs = selectedImageNodes(nodes, selectionContext, IMAGE_MULTI_REF.MAX_REFERENCE_IMAGES);
  if (selectedRefs.length > 0) return selectedRefs;
  const fallbackRef = nodes.find((n) => !n.discarded && isReferenceNode(n));
  return fallbackRef ? [fallbackRef] : [];
}
