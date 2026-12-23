import { PARAM_PREVIEW } from '../../shared/constants';
import { PARAM_PREVIEW_COPY } from '../../shared/i18n/approvalPreview';
import { findToolParamLabel, isHiddenParamEntry, isPathLikeParamKey } from '../../shared/i18n/toolParamLabels';
import { catalogConnectorParamLabel, sheetOperationLabel } from '../../shared/utils/catalogConnectorToolLabel';
import type { HostUiLocale } from '../config/hostUiLocale';
import { capPreviewText, cleanPreviewText } from '../permissions/untrustedPreviewText';
import { isSensitiveLogKey } from '../security/secretRedaction';
import { relativizeWorkspacePaths } from './workspacePathDisplay';

const REDACTED = '***REDACTED***';

/** Cut to `max` characters and say how many are missing. */
export function capParamText(text: string, max: number, locale: HostUiLocale): string {
  const capped = capPreviewText(text, max);
  return capped.omitted > 0 ? capped.text + PARAM_PREVIEW_COPY[locale].moreChars(capped.omitted) : capped.text;
}

/** `{ name: 'Authorization', value: '…' }` hides its secret under a neutral key. */
function namesSecret(entry: Record<string, unknown>): boolean {
  return [entry.name, entry.key, entry.header].some((name) => typeof name === 'string' && isSensitiveLogKey(name));
}

/** Switches and opaque ids are left out on purpose, so they are not counted as "not shown" either. */
function isShown(key: string, value: unknown): boolean {
  if (value === null || value === undefined || typeof value === 'boolean') return false;
  return !isHiddenParamEntry(key, typeof value === 'object' ? '' : String(value));
}

/**
 * Numbers, lists and objects as one readable line. Known argument names get their label, unknown ones show
 * the value only: internal names never reach a card. What does not fit is counted at the level it was cut,
 * so a long first item cannot hide how many items follow it.
 */
export function describeParamValue(key: string, value: unknown, locale: HostUiLocale, workspaceRoot?: string): string {
  const copy = PARAM_PREVIEW_COPY[locale];

  const render = (name: string, node: unknown, depth: number, secret: boolean, budget: number): string => {
    if (secret || isSensitiveLogKey(name)) return REDACTED;
    if (typeof node !== 'object' || node === null) {
      const text = sheetOperationLabel(name, String(node), locale) ?? cleanPreviewText(String(node));
      return capParamText(isPathLikeParamKey(name) ? relativizeWorkspacePaths(text, workspaceRoot) : text, budget, locale);
    }
    const isList = Array.isArray(node);
    const entries = (isList ? node.map((item): [string, unknown] => [name, item]) : Object.entries(node))
      .filter(([childKey, child]) => isShown(childKey, child));
    if (entries.length === 0) return '';
    if (depth >= PARAM_PREVIEW.NESTED_MAX_DEPTH) return copy.moreItems(entries.length);
    const secretValue = !isList && namesSecret(node as Record<string, unknown>);
    const parts: string[] = [];
    let left = budget;
    for (const [index, [childKey, child]] of entries.entries()) {
      if (index > 0 && (left < PARAM_PREVIEW.NESTED_MIN_CHARS || (isList && index >= PARAM_PREVIEW.NESTED_MAX_ITEMS))) {
        parts.push(copy.moreItems(entries.length - index));
        break;
      }
      const text = render(childKey, child, depth + 1, secretValue && childKey === 'value', left);
      if (!text) continue;
      const label = isList ? undefined : findToolParamLabel(childKey, locale) ?? catalogConnectorParamLabel(childKey, locale);
      const shown = !isList && typeof child === 'object' ? copy.group(text) : text;
      parts.push(label ? copy.labelled(label, shown) : shown);
      left -= shown.length;
    }
    return parts.join(isList ? copy.itemSeparator : copy.fieldSeparator);
  };

  return isShown(key, value) ? render(key, value, 0, false, PARAM_PREVIEW.NESTED_MAX_CHARS) : '';
}
