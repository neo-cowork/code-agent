import { CONNECTOR_WRITE_TARGET } from '../../shared/constants';
import type { Message } from '../../shared/contract/message';
import type {
  ConnectorWriteChange,
  ConnectorWriteTarget,
} from '../../shared/contract/connectorWriteTarget';
import { canonicalConnectorActionName } from '../../shared/permissionRuleSyntax';
import { sheetOperationCode } from '../../shared/utils/catalogConnectorToolLabel';
import { getDatabase } from '../services/core/databaseService';
import { createLogger } from '../services/infra/logger';
import { capPreviewText, cleanPreviewText } from './untrustedPreviewText';

const logger = createLogger('ConnectorWriteTarget');

type Json = Record<string, unknown>;
type DocumentRefs = Partial<Record<'file_id' | 'link_id' | 'url', string>>;
type MalformedReason = 'document_reference' | 'sheet_reference' | 'changes_not_a_list' | 'change_not_an_object' | 'cell_position';

/** Field names of one cell-write tool. Rows and columns are 0-based and inclusive in both. */
interface WriteShape {
  list: string;
  op: string;
  rowFrom: string;
  rowTo: string;
  colFrom: string;
  colTo: string;
}

const WRITE_SHAPES: ReadonlyMap<string, WriteShape> = new Map([
  ['mcp__kdocs__sheet_update_range_data', {
    list: 'rangeData', op: 'opType', rowFrom: 'rowFrom', rowTo: 'rowTo', colFrom: 'colFrom', colTo: 'colTo',
  }],
  ['mcp__kdocs__sheet_range_data_batch_update', {
    list: 'range_data', op: 'op_type', rowFrom: 'row_from', rowTo: 'row_to', colFrom: 'col_from', colTo: 'col_to',
  }],
]);

const KIND_BY_OPERATION: ReadonlyMap<string, ConnectorWriteChange['kind']> = new Map([
  ['formula', 'value'], ['format', 'format'], ['merge', 'merge'], ['picture', 'picture'],
]);

class MalformedWrite extends Error {
  constructor(readonly code: MalformedReason) { super(code); }
}

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function cleanName(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const { text, omitted } = capPreviewText(cleanPreviewText(raw), CONNECTOR_WRITE_TARGET.NAME_MAX_CHARS);
  return text ? `${text}${omitted > 0 ? '…' : ''}` : undefined;
}

function scalarText(value: unknown): string | undefined {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : undefined;
}

/** 0 → A, 25 → Z, 26 → AA. */
function columnLetters(index: number): string {
  let letters = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  }
  return letters;
}

function position(value: unknown): number {
  const parsed = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof parsed !== 'number' || !Number.isSafeInteger(parsed) || parsed < 0) throw new MalformedWrite('cell_position');
  return parsed;
}

function rangeText(change: Json, shape: WriteShape): string {
  const [top, bottom, left, right] = [shape.rowFrom, shape.rowTo, shape.colFrom, shape.colTo]
    .map((key) => position(change[key]));
  if (bottom < top || right < left) throw new MalformedWrite('cell_position');
  const first = `${columnLetters(left)}${top + 1}`;
  return top === bottom && left === right ? first : `${first}:${columnLetters(right)}${bottom + 1}`;
}

function readChange(raw: unknown, shape: WriteShape): ConnectorWriteChange {
  if (!isObject(raw)) throw new MalformedWrite('change_not_an_object');
  const range = rangeText(raw, shape);
  const operation = sheetOperationCode(scalarText(raw[shape.op]) ?? '');
  const kind = KIND_BY_OPERATION.get(operation) ?? 'other';
  if (kind !== 'value' && kind !== 'other') return { range, kind };
  const content = scalarText(raw.formula);
  if (content === undefined) return { range, kind };
  const { text, omitted: cut } = capPreviewText(cleanPreviewText(content), CONNECTOR_WRITE_TARGET.VALUE_MAX_CHARS);
  // Blank or zero-width content is still written: it must not read as clearing the cell.
  const omitted = text ? cut : Array.from(content).length;
  return { range, kind, value: text, ...(omitted > 0 ? { valueOmittedChars: omitted } : {}) };
}

function readChanges(args: Json, shape: WriteShape): Pick<ConnectorWriteTarget, 'changes' | 'changesNotIncluded'> {
  let list = args[shape.list];
  if (typeof list === 'string') {
    try { list = JSON.parse(list); } catch { throw new MalformedWrite('changes_not_a_list'); }
  }
  if (!Array.isArray(list) || list.length === 0) throw new MalformedWrite('changes_not_a_list');
  const changes = list.slice(0, CONNECTOR_WRITE_TARGET.MAX_CHANGES).map((item) => readChange(item, shape));
  return { changes, changesNotIncluded: list.length - changes.length };
}

function readDocumentRefs(args: Json): DocumentRefs {
  const refs: DocumentRefs = {};
  for (const key of ['file_id', 'link_id', 'url'] as const) {
    const value = args[key];
    if (value === undefined || value === null || value === '') continue;
    const text = typeof value === 'boolean' ? undefined : scalarText(value);
    if (text === undefined) throw new MalformedWrite('document_reference');
    refs[key] = text;
  }
  return refs;
}

function readSheetId(args: Json): string | undefined {
  const value = args.worksheet_id;
  if (value === undefined || value === null || value === '') return undefined;
  const text = typeof value === 'boolean' ? undefined : scalarText(value);
  if (text === undefined) throw new MalformedWrite('sheet_reference');
  return text;
}

/** Every reference given must be one of the document's own; one that points elsewhere disqualifies the match. */
function sameDocument(refs: DocumentRefs, document: DocumentRefs): boolean {
  const given = Object.entries(refs) as Array<[keyof DocumentRefs, string]>;
  return given.length > 0 && given.every(([key, value]) => document[key] === value);
}

/** Parsed `data` of successful results of one lookup tool of this connector, newest first. */
function* lookupResults(messages: readonly Message[], connectorId: string, tool: string): Generator<{ data: Json; toolCallId: string }> {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    for (const result of messages[i].toolResults ?? []) {
      const { serverName, toolName } = result.metadata ?? {};
      if (!result.success || typeof result.output !== 'string' || serverName !== connectorId) continue;
      if (typeof toolName !== 'string' || toolName.replace(/\./g, '_') !== tool) continue;
      let parsed: unknown;
      try { parsed = JSON.parse(result.output); } catch { continue; }
      if (isObject(parsed) && parsed.code === 0 && isObject(parsed.data)) yield { data: parsed.data, toolCallId: result.toolCallId };
    }
  }
}

function findDocument(messages: readonly Message[], connectorId: string, refs: DocumentRefs): { name: string; refs: DocumentRefs } | undefined {
  for (const { data } of lookupResults(messages, connectorId, 'search_files')) {
    for (const item of Array.isArray(data.items) ? data.items : []) {
      const file = isObject(item) ? item.file : undefined;
      if (!isObject(file)) continue;
      const known: DocumentRefs = { file_id: scalarText(file.id), link_id: scalarText(file.link_id), url: scalarText(file.link_url) };
      const name = cleanName(file.name);
      if (name && sameDocument(refs, known)) return { name, refs: known };
    }
  }
  return undefined;
}

function findSheetName(messages: readonly Message[], connectorId: string, document: DocumentRefs, sheetId: string): string | undefined {
  const callArguments = new Map(messages.flatMap((message) => message.toolCalls ?? []).map((call) => [call.id, call.arguments]));
  for (const { data, toolCallId } of lookupResults(messages, connectorId, 'sheet_get_sheets_info')) {
    const lookup = callArguments.get(toolCallId);
    if (!isObject(lookup) || !sameDocument(readDocumentRefs(lookup), document)) continue;
    const sheets: unknown[] = isObject(data.detail) && Array.isArray(data.detail.sheetsInfo) ? data.detail.sheetsInfo : [];
    const match = sheets.find((sheet) => isObject(sheet) && scalarText(sheet.sheetId) === sheetId);
    const name = isObject(match) ? cleanName(match.sheetName) : undefined;
    if (name) return name;
  }
  return undefined;
}

/** Without a name: the link without its query, or the end of the id. */
function documentFallback(refs: DocumentRefs): ConnectorWriteTarget['document'] {
  if (refs.url) {
    try {
      const { host, pathname } = new URL(refs.url);
      const link = cleanName(host + pathname.replace(/\/+$/, ''));
      if (link) return { link };
    } catch { /* Not a usable link; try the ids. */ }
  }
  const id = cleanPreviewText(refs.file_id ?? refs.link_id ?? '');
  return id ? { idEnding: Array.from(id).slice(-CONNECTOR_WRITE_TARGET.ID_ENDING_CHARS).join('') } : {};
}

/**
 * Describe an online-document cell write from the arguments that will run. Names come only from lookups
 * already made in this chat; nothing is fetched. Undefined = not such a write, or arguments Neo cannot
 * read (the generic argument preview on the card then stands in).
 */
export function resolveConnectorWriteTarget(
  tool: string,
  connectorId: string,
  args: Json,
  sessionId: string | undefined,
): ConnectorWriteTarget | undefined {
  const shape = WRITE_SHAPES.get(canonicalConnectorActionName(tool));
  if (!shape) return undefined;
  let refs: DocumentRefs;
  let target: ConnectorWriteTarget;
  let sheetId: string | undefined;
  try {
    refs = readDocumentRefs(args);
    sheetId = readSheetId(args);
    const shownSheetId = sheetId === undefined ? undefined : cleanName(sheetId);
    target = { document: documentFallback(refs), sheet: shownSheetId ? { id: shownSheetId } : {}, ...readChanges(args, shape) };
  } catch (error) {
    // Reason code only: the arguments are document content.
    logger.warn('Connector write target unreadable; card falls back to the argument preview', {
      connectorId, reason: error instanceof MalformedWrite ? error.code : 'unexpected',
    });
    return undefined;
  }
  if (!sessionId) return target;
  try {
    const messages = getDatabase().getRecentMessages(sessionId, CONNECTOR_WRITE_TARGET.LOOKBACK_MESSAGES);
    const document = findDocument(messages, connectorId, refs);
    if (document) target.document = { name: document.name };
    if (sheetId !== undefined) {
      const name = findSheetName(messages, connectorId, document?.refs ?? refs, sheetId);
      if (name) target.sheet = { ...target.sheet, name };
    }
  } catch {
    logger.warn('Connector write target names unavailable; card shows identifiers', { connectorId, sessionId, reason: 'lookup_failed' });
  }
  return target;
}
