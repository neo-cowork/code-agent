import type {
  BrowserDomSnapshot,
  BrowserTargetRef,
  BrowserTargetRefRecord,
} from './types';

interface RareStringData {
  index: number[];
  value: number[];
}

interface RareBooleanData {
  index: number[];
}

interface CdpNodeTreeSnapshot {
  parentIndex?: number[];
  shadowRootType?: RareStringData;
  nodeName?: number[];
  nodeValue?: number[];
  backendNodeId?: number[];
  attributes?: number[][];
  isClickable?: RareBooleanData;
  inputValue?: RareStringData;
  textValue?: RareStringData;
  optionSelected?: RareBooleanData;
}

interface CdpDocumentSnapshot {
  documentURL: number;
  title: number;
  frameId: number;
  nodes: CdpNodeTreeSnapshot;
  layout: {
    nodeIndex: number[];
    bounds: number[][];
  };
}

export interface CdpDomSnapshotPayload {
  documents: CdpDocumentSnapshot[];
  strings: string[];
}

/** Inner-loop only: parser lifts input attrs the tool-facing snapshot JSON does not expose. */
export interface JevInteractiveExtras {
  inputType: string | null;
  autocomplete: string | null;
  accept: string | null;
  hasValue?: boolean;
  inputName?: string | null;
  elementId?: string | null;
  /** True when multiple DOM form controls (including hidden/invisible ones) share this element's flat formValues key. */
  ambiguousFormKey?: boolean;
}

export const NON_TEXT_INPUT_TYPES: ReadonlySet<string> = new Set([
  'button',
  'submit',
  'reset',
  'image',
  'checkbox',
  'radio',
  'hidden',
  'file',
  'password',
]);

const BUTTON_VALUE_INPUT_TYPES: ReadonlySet<string> = new Set(['button', 'submit', 'reset']);
const PLACEHOLDER_OPTION_RE = /^(?:--|choose\b|select\b|please\s+select|请选择)/i;

const LABEL_SKIP_TAGS = new Set(['input', 'textarea', 'select', 'button']);

const DEFAULT_MAX_INTERACTIVE_ELEMENTS = 80;
export const JEV_MAX_INTERACTIVE_ELEMENTS = 1024;

export interface ParsedBrowserDomSnapshot {
  headings: BrowserDomSnapshot['headings'];
  interactiveElements: BrowserDomSnapshot['interactiveElements'];
  elementExtras: JevInteractiveExtras[];
  targetRefRecords: BrowserTargetRefRecord[];
  frameDocuments: NonNullable<BrowserDomSnapshot['frameDocuments']>;
}

function documentRevision(snapshotId: string, frameId: string): string {
  return `document_${snapshotId}_${frameId}`;
}

function indexedString(strings: string[], index: number | undefined): string {
  return typeof index === 'number' && strings[index] ? strings[index] : '';
}

function attributesForNode(
  nodes: CdpNodeTreeSnapshot,
  strings: string[],
  nodeIndex: number,
): Record<string, string> {
  const flattened = nodes.attributes?.[nodeIndex] || [];
  const attributes: Record<string, string> = {};
  for (let index = 0; index + 1 < flattened.length; index += 2) {
    const name = indexedString(strings, flattened[index]).toLowerCase();
    if (name) attributes[name] = indexedString(strings, flattened[index + 1]);
  }
  return attributes;
}

function selectorHint(tag: string, attributes: Record<string, string>): {
  confidence: number;
  selector: string;
} {
  const quoted = (name: string, value: string) => (
    `[${name}="${value.replace(/(["\\])/g, '\\$1')}"]`
  );
  if (attributes.id) {
    return {
      confidence: 0.95,
      selector: `#${attributes.id.replace(/(["\\#.:,[\]=\s>+~*])/g, '\\$1')}`,
    };
  }
  const testAttribute = attributes['data-testid']
    ? 'data-testid'
    : attributes['data-test'] ? 'data-test' : null;
  if (testAttribute) {
    return { confidence: 0.9, selector: quoted(testAttribute, attributes[testAttribute]) };
  }
  if (attributes.name && /^(button|input|select|textarea)$/.test(tag)) {
    return { confidence: 0.75, selector: `${tag}${quoted('name', attributes.name)}` };
  }
  const firstClass = attributes.class?.split(/\s+/).find(Boolean);
  if (firstClass) {
    return {
      confidence: 0.6,
      selector: `${tag}.${firstClass.replace(/(["\\#.:,[\]=\s>+~*])/g, '\\$1')}`,
    };
  }
  return { confidence: 0.4, selector: tag };
}

function childrenByParent(nodes: CdpNodeTreeSnapshot): Map<number, number[]> {
  const children = new Map<number, number[]>();
  for (let index = 0; index < (nodes.parentIndex?.length || 0); index += 1) {
    const parent = nodes.parentIndex?.[index];
    if (!Number.isSafeInteger(parent) || (parent as number) < 0) continue;
    const siblings = children.get(parent as number) || [];
    siblings.push(index);
    children.set(parent as number, siblings);
  }
  return children;
}

function nodeText(
  nodes: CdpNodeTreeSnapshot,
  strings: string[],
  children: Map<number, number[]>,
  rootIndex: number,
  blockedShadowNodes: ReadonlySet<number>,
  skipTags?: ReadonlySet<string>,
): string {
  const parts: string[] = [];
  const pending = [...(children.get(rootIndex) || [])];
  while (pending.length > 0 && parts.join(' ').length < 200) {
    const index = pending.shift() as number;
    if (blockedShadowNodes.has(index)) continue;
    const rawName = indexedString(strings, nodes.nodeName?.[index]);
    if (rawName === '#text') {
      const value = indexedString(strings, nodes.nodeValue?.[index]).trim();
      if (value) parts.push(value);
      continue;
    }
    if (skipTags?.has(rawName.toLowerCase())) continue;
    pending.push(...(children.get(index) || []));
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, 160);
}

function buildLabelByForId(
  nodes: CdpNodeTreeSnapshot,
  strings: string[],
  children: Map<number, number[]>,
  blockedShadowNodes: ReadonlySet<number>,
): Map<string, string> {
  const labels = new Map<string, string>();
  const nodeCount = nodes.nodeName?.length || 0;
  for (let nodeIndex = 0; nodeIndex < nodeCount; nodeIndex += 1) {
    if (blockedShadowNodes.has(nodeIndex)) continue;
    if (indexedString(strings, nodes.nodeName?.[nodeIndex]).toLowerCase() !== 'label') continue;
    const attrs = attributesForNode(nodes, strings, nodeIndex);
    const forId = attrs.for?.trim();
    if (!forId || labels.has(forId)) continue;
    const labelText = nodeText(nodes, strings, children, nodeIndex, blockedShadowNodes, LABEL_SKIP_TAGS);
    if (labelText) labels.set(forId, labelText);
  }
  return labels;
}

function wrappingLabelText(
  nodes: CdpNodeTreeSnapshot,
  strings: string[],
  children: Map<number, number[]>,
  nodeIndex: number,
  controlId: string | undefined,
  blockedShadowNodes: ReadonlySet<number>,
): string | null {
  let cursor = nodes.parentIndex?.[nodeIndex] ?? -1;
  while (cursor >= 0 && !blockedShadowNodes.has(cursor)) {
    const ancestorTag = indexedString(strings, nodes.nodeName?.[cursor]).toLowerCase();
    if (ancestorTag === '#document' || ancestorTag === '#document-fragment') break;
    if (ancestorTag === 'label') {
      const labelAttrs = attributesForNode(nodes, strings, cursor);
      const forId = labelAttrs.for?.trim();
      if (!forId || (controlId && forId === controlId)) {
        const text = nodeText(nodes, strings, children, cursor, blockedShadowNodes, LABEL_SKIP_TAGS);
        if (text) return text;
      }
      break;
    }
    cursor = nodes.parentIndex?.[cursor] ?? -1;
  }
  return null;
}

function buildRareStringMap(
  data: RareStringData | undefined,
  strings: string[],
): Map<number, string> {
  const map = new Map<number, string>();
  data?.index.forEach((nodeIndex, valueIndex) => {
    if (!Number.isSafeInteger(nodeIndex) || nodeIndex < 0) return;
    map.set(nodeIndex, indexedString(strings, data.value[valueIndex]));
  });
  return map;
}

function buildDomFormKeyCounts(
  nodes: CdpNodeTreeSnapshot,
  strings: string[],
  blockedShadowNodes: ReadonlySet<number>,
): Map<string, number> {
  const counts = new Map<string, number>();
  const nodeCount = nodes.nodeName?.length || 0;
  for (let nodeIndex = 0; nodeIndex < nodeCount; nodeIndex += 1) {
    if (blockedShadowNodes.has(nodeIndex)) continue;
    const tag = indexedString(strings, nodes.nodeName?.[nodeIndex]).toLowerCase();
    if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') continue;
    const attrs = attributesForNode(nodes, strings, nodeIndex);
    const key = attrs.name || attrs.id || attrs['aria-label'] || '';
    if (key) counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}

function buildPopulatedSelectNodes(
  nodes: CdpNodeTreeSnapshot,
  strings: string[],
  children: Map<number, number[]>,
  blockedShadowNodes: ReadonlySet<number>,
): Set<number> {
  // Collect <option> descendants per <select> in document order so we can ignore
  // an untouched browser-default first option on multi-option <select> controls.
  const optionsBySelect = new Map<number, number[]>();
  const nodeCount = nodes.nodeName?.length || 0;
  for (let nodeIndex = 0; nodeIndex < nodeCount; nodeIndex += 1) {
    if (blockedShadowNodes.has(nodeIndex)) continue;
    if (indexedString(strings, nodes.nodeName?.[nodeIndex]).toLowerCase() !== 'option') continue;
    let cursor = nodes.parentIndex?.[nodeIndex] ?? -1;
    while (cursor >= 0 && !blockedShadowNodes.has(cursor)) {
      const ancestorTag = indexedString(strings, nodes.nodeName?.[cursor]).toLowerCase();
      if (ancestorTag === 'select') {
        const list = optionsBySelect.get(cursor) || [];
        list.push(nodeIndex);
        optionsBySelect.set(cursor, list);
        break;
      }
      if (ancestorTag === '#document' || ancestorTag === '#document-fragment') break;
      cursor = nodes.parentIndex?.[cursor] ?? -1;
    }
  }

  const populated = new Set<number>();
  for (const optionIndex of nodes.optionSelected?.index || []) {
    if (!Number.isSafeInteger(optionIndex) || optionIndex < 0 || blockedShadowNodes.has(optionIndex)) continue;
    if (indexedString(strings, nodes.nodeName?.[optionIndex]).toLowerCase() !== 'option') continue;
    const optionAttrs = attributesForNode(nodes, strings, optionIndex);
    if (Object.hasOwn(optionAttrs, 'disabled') || Object.hasOwn(optionAttrs, 'hidden')) continue;
    const hasExplicitValue = Object.hasOwn(optionAttrs, 'value');
    const optionVal = hasExplicitValue
      ? optionAttrs.value
      : nodeText(nodes, strings, children, optionIndex, blockedShadowNodes);
    const trimmedVal = optionVal.trim();
    if (!trimmedVal) continue;
    if (!hasExplicitValue && PLACEHOLDER_OPTION_RE.test(trimmedVal)) continue;
    let cursor = nodes.parentIndex?.[optionIndex] ?? -1;
    while (cursor >= 0 && !blockedShadowNodes.has(cursor)) {
      const ancestorTag = indexedString(strings, nodes.nodeName?.[cursor]).toLowerCase();
      if (ancestorTag === 'select') {
        const options = optionsBySelect.get(cursor) || [];
        const optionPos = options.indexOf(optionIndex);
        // Browser auto-selects option[0] on untouched multi-option selects; treat only non-default
        // selections (position > 0) or single-option non-empty selects as populated.
        if (optionPos > 0 || options.length <= 1) {
          populated.add(cursor);
        }
        break;
      }
      if (ancestorTag === '#document' || ancestorTag === '#document-fragment') break;
      cursor = nodes.parentIndex?.[cursor] ?? -1;
    }
  }
  return populated;
}

function controlHasValue(args: {
  tag: string;
  attributes: Record<string, string>;
  nodeIndex: number;
  text: string;
  inputValueByNode: ReadonlyMap<number, string>;
  textValueByNode: ReadonlyMap<number, string>;
  populatedSelectNodes: ReadonlySet<number>;
}): boolean {
  const { tag, attributes, nodeIndex, text, inputValueByNode, textValueByNode, populatedSelectNodes } = args;
  if (tag === 'input') {
    const type = (attributes.type || 'text').trim().toLowerCase();
    if (NON_TEXT_INPUT_TYPES.has(type)) return false;
    if (inputValueByNode.has(nodeIndex)) {
      return (inputValueByNode.get(nodeIndex) || '').trim().length > 0;
    }
    return (attributes.value || '').trim().length > 0;
  }
  if (tag === 'textarea') {
    if (textValueByNode.has(nodeIndex)) {
      return (textValueByNode.get(nodeIndex) || '').trim().length > 0;
    }
    if (inputValueByNode.has(nodeIndex)) {
      return (inputValueByNode.get(nodeIndex) || '').trim().length > 0;
    }
    return text.trim().length > 0;
  }
  if (tag === 'select') {
    return populatedSelectNodes.has(nodeIndex);
  }
  return false;
}

function shadowDescendants(
  nodes: CdpNodeTreeSnapshot,
  strings: string[],
): {
  blocked: Set<number>;
  open: Set<number>;
} {
  const shadowRootModes = new Map<number, string>();
  nodes.shadowRootType?.index.forEach((nodeIndex, valueIndex) => {
    if (!Number.isSafeInteger(nodeIndex) || nodeIndex < 0) return;
    shadowRootModes.set(nodeIndex, indexedString(
      strings,
      nodes.shadowRootType?.value[valueIndex],
    ));
  });
  // Chromium marks nodes flattened from a shadow tree directly; older protocol
  // shapes may instead mark only a shadow-root ancestor, so walk the complete
  // parent chain. Any closed, user-agent, or future unknown mode is blocked.
  const blocked = new Set<number>();
  const open = new Set<number>();
  const nodeCount = Math.max(
    nodes.parentIndex?.length || 0,
    nodes.nodeName?.length || 0,
  );
  for (let nodeIndex = 0; nodeIndex < nodeCount; nodeIndex += 1) {
    let cursor = nodeIndex;
    let insideShadow = false;
    let blockedByMode = false;
    while (cursor >= 0) {
      const mode = shadowRootModes.get(cursor);
      if (mode !== undefined) {
        insideShadow = true;
        if (mode !== 'open') blockedByMode = true;
      }
      cursor = nodes.parentIndex?.[cursor] ?? -1;
    }
    if (blockedByMode) blocked.add(nodeIndex);
    else if (insideShadow) open.add(nodeIndex);
  }
  return { blocked, open };
}

function layoutBounds(document: CdpDocumentSnapshot): Map<number, BrowserTargetRef['rect']> {
  const result = new Map<number, BrowserTargetRef['rect']>();
  document.layout.nodeIndex.forEach((nodeIndex, layoutIndex) => {
    const [x, y, width, height] = document.layout.bounds[layoutIndex] || [];
    if (![x, y, width, height].every(Number.isFinite)) return;
    result.set(nodeIndex, {
      x: Math.round(x),
      y: Math.round(y),
      width: Math.round(width),
      height: Math.round(height),
    });
  });
  return result;
}

function isInteractiveElement(
  tag: string,
  attributes: Record<string, string>,
  clickable: Set<number>,
  nodeIndex: number,
): boolean {
  return tag === 'button'
    || (tag === 'a' && Boolean(attributes.href))
    || tag === 'input'
    || tag === 'select'
    || tag === 'textarea'
    || Boolean(attributes.role)
    || Object.hasOwn(attributes, 'onclick')
    || Object.hasOwn(attributes, 'tabindex')
    || clickable.has(nodeIndex);
}

export function parseBrowserDomSnapshot(args: {
  payload: CdpDomSnapshotPayload;
  snapshotId: string;
  tabId: string;
  pageUrl: string;
  capturedAtMs: number;
  targetRefTtlMs: number;
  /** Tool-facing default stays 80. Jev inner loop passes 1024. */
  maxInteractiveElements?: number;
}): ParsedBrowserDomSnapshot {
  const {
    payload,
    snapshotId,
    tabId,
    pageUrl,
    capturedAtMs,
    targetRefTtlMs,
    maxInteractiveElements = DEFAULT_MAX_INTERACTIVE_ELEMENTS,
  } = args;
  const headings: BrowserDomSnapshot['headings'] = [];
  const interactiveElements: BrowserDomSnapshot['interactiveElements'] = [];
  const elementExtras: JevInteractiveExtras[] = [];
  const targetRefRecords: BrowserTargetRefRecord[] = [];
  const frameDocuments: NonNullable<BrowserDomSnapshot['frameDocuments']> = [];

  for (const document of payload.documents) {
    const frameId = indexedString(payload.strings, document.frameId);
    if (!frameId) continue;
    const revision = documentRevision(snapshotId, frameId);
    const documentUrl = indexedString(payload.strings, document.documentURL);
    frameDocuments.push({ frameId, documentRevision: revision, url: documentUrl, status: 'captured' });
    const nodes = document.nodes;
    const children = childrenByParent(nodes);
    const bounds = layoutBounds(document);
    const clickable = new Set(nodes.isClickable?.index || []);
    const shadow = shadowDescendants(nodes, payload.strings);
    const labelByForId = buildLabelByForId(nodes, payload.strings, children, shadow.blocked);
    const inputValueByNode = buildRareStringMap(nodes.inputValue, payload.strings);
    const textValueByNode = buildRareStringMap(nodes.textValue, payload.strings);
    const domFormKeyCounts = buildDomFormKeyCounts(nodes, payload.strings, shadow.blocked);
    const populatedSelectNodes = buildPopulatedSelectNodes(nodes, payload.strings, children, shadow.blocked);
    const nodeCount = nodes.nodeName?.length || 0;

    for (let nodeIndex = 0; nodeIndex < nodeCount; nodeIndex += 1) {
      if (shadow.blocked.has(nodeIndex)) continue;
      const tag = indexedString(payload.strings, nodes.nodeName?.[nodeIndex]).toLowerCase();
      const text = nodeText(
        nodes,
        payload.strings,
        children,
        nodeIndex,
        shadow.blocked,
      );
      if (/^h[1-6]$/.test(tag) && text && headings.length < 30) {
        headings.push({
          level: Number(tag.slice(1)),
          text,
          frameId,
          documentRevision: revision,
        });
      }
      if (interactiveElements.length >= maxInteractiveElements) continue;
      const attributes = attributesForNode(nodes, payload.strings, nodeIndex);
      if (!isInteractiveElement(tag, attributes, clickable, nodeIndex)) continue;
      const rect = bounds.get(nodeIndex);
      if (!rect || rect.width <= 0 || rect.height <= 0) continue;
      const hint = selectorHint(tag, attributes);
      const backendNodeId = nodes.backendNodeId?.[nodeIndex];
      const ariaLabel = attributes['aria-label'] || null;
      const inputTypeLower = tag === 'input' ? (attributes.type || 'text').trim().toLowerCase() : '';
      const buttonValueLabel = tag === 'input' && BUTTON_VALUE_INPUT_TYPES.has(inputTypeLower)
        ? (attributes.value?.trim() || null)
        : null;
      const isFormControl = tag === 'input' || tag === 'textarea' || tag === 'select';
      const resolvedLabel = !ariaLabel && isFormControl
        ? buttonValueLabel
          || (attributes.id ? labelByForId.get(attributes.id) : undefined)
          || wrappingLabelText(nodes, payload.strings, children, nodeIndex, attributes.id, shadow.blocked)
          || null
        : null;
      const placeholder = attributes.placeholder || null;
      const hasValue = controlHasValue({
        tag,
        attributes,
        nodeIndex,
        text,
        inputValueByNode,
        textValueByNode,
        populatedSelectNodes,
      });
      const formKey = isFormControl ? (attributes.name || attributes.id || attributes['aria-label'] || '') : '';
      const ambiguousFormKey = Boolean(formKey && (domFormKeyCounts.get(formKey) || 0) > 1);
      const targetRef: BrowserTargetRef = {
        refId: `tref_${snapshotId}_${interactiveElements.length + 1}`,
        source: 'dom',
        selector: hint.selector,
        role: attributes.role || null,
        name: ariaLabel || resolvedLabel || text || placeholder || hint.selector,
        textHint: text || ariaLabel || resolvedLabel || placeholder,
        frameId,
        documentRevision: revision,
        tabId,
        snapshotId,
        capturedAtMs,
        ttlMs: targetRefTtlMs,
        confidence: hint.confidence,
        ...(Number.isSafeInteger(backendNodeId) ? { backendNodeId } : {}),
        rect,
      };
      targetRefRecords.push({ targetRef, url: pageUrl, documentUrl });
      interactiveElements.push({
        tag,
        role: attributes.role || null,
        text,
        ariaLabel,
        placeholder,
        selectorHint: hint.selector,
        targetRef,
        ...(Number.isSafeInteger(backendNodeId) ? { backendNodeId } : {}),
        ...(shadow.open.has(nodeIndex) ? { shadowRoot: true } : {}),
        rect,
      });
      elementExtras.push({
        inputType: attributes.type || null,
        autocomplete: attributes.autocomplete || null,
        accept: attributes.accept || null,
        hasValue,
        ...(attributes.name ? { inputName: attributes.name } : {}),
        ...(attributes.id ? { elementId: attributes.id } : {}),
        ...(ambiguousFormKey ? { ambiguousFormKey: true } : {}),
      });
    }
  }

  return { headings, interactiveElements, elementExtras, targetRefRecords, frameDocuments };
}
