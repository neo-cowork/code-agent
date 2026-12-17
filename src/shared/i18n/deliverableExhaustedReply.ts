// ============================================================================
// Deliverable content exhaustion reply copy (zh / en)
//
// Used when the bounded deliverable repair round is exhausted and non-exempt
// content findings (placeholder or markdown_residue) still remain. Replaces
// the model's premature completion claim with one clear unfinished reply.
// ============================================================================

export interface DeliverableContentExhaustedItem {
  fileName: string;
  kind: 'placeholder' | 'markdown_residue';
  hits: readonly { location: string; fragment: string }[];
}

export interface DeliverableOtherMissingItem {
  fileName: string;
  kind: 'not_on_disk' | 'empty' | 'none_produced';
  requestedFormat?: string;
}

function localizeLocation(location: string, locale: 'zh' | 'en'): string {
  if (locale === 'zh') return location;
  const trimmed = location.trim();
  const pageMatch = /^第\s*(\d+)\s*页$/.exec(trimmed);
  if (pageMatch) return `page ${pageMatch[1]}`;
  const rowColMatch = /^第\s*(\d+)\s*行第\s*(\d+)\s*列$/.exec(trimmed);
  if (rowColMatch) return `row ${rowColMatch[1]}, column ${rowColMatch[2]}`;
  const sheetRowMatch = /^(.+?)\s+第\s*(\d+)\s*行$/.exec(trimmed);
  if (sheetRowMatch) return `${sheetRowMatch[1]}, row ${sheetRowMatch[2]}`;
  const lineMatch = /^第\s*(\d+)\s*行$/.exec(trimmed);
  if (lineMatch) return `line ${lineMatch[1]}`;
  return trimmed;
}

function deliverableSubject(fileName: string, locale: 'zh' | 'en'): string {
  const dot = fileName.lastIndexOf('.');
  const ext = dot >= 0 ? fileName.slice(dot + 1).toLowerCase() : '';
  if (ext === 'pptx' || ext === 'ppt') return locale === 'zh' ? '演示稿' : 'The presentation';
  if (ext === 'docx' || ext === 'doc') return locale === 'zh' ? '文档' : 'The document';
  if (ext === 'xlsx' || ext === 'xls') return locale === 'zh' ? '表格' : 'The spreadsheet';
  return locale === 'zh' ? '文件' : 'The file';
}

function formatItemDetail(item: DeliverableContentExhaustedItem, locale: 'zh' | 'en'): string {
  if (item.kind === 'markdown_residue') {
    return locale === 'zh'
      ? `${item.fileName} 正文还有未转换的格式符号`
      : `${item.fileName} still has raw formatting symbols in the body`;
  }
  const hits = item.hits
    .map((hit) => ({
      location: localizeLocation(hit.location, locale),
      fragment: hit.fragment.trim(),
    }))
    .filter((hit) => hit.location || hit.fragment);
  if (hits.length === 0) {
    return locale === 'zh'
      ? `${item.fileName} 还有未替换的占位文字`
      : `${item.fileName} still has unfinished text`;
  }
  if (hits.length === 1) {
    const { location, fragment } = hits[0];
    if (locale === 'zh') {
      const locPrefix = location ? ` ${location}` : '';
      return fragment
        ? `${item.fileName}${locPrefix}还有未替换的占位文字「${fragment}」`
        : `${item.fileName}${locPrefix}还有未替换的占位文字`;
    }
    const locPrefix = location ? ` ${location}` : '';
    return fragment
      ? `${item.fileName}${locPrefix} still has unfinished text "${fragment}"`
      : `${item.fileName}${locPrefix} still has unfinished text`;
  }
  if (locale === 'zh') {
    const parts = hits.map((hit) => (hit.fragment ? `${hit.location}「${hit.fragment}」` : hit.location));
    return `${item.fileName} 还有未替换的占位文字：${parts.join('、')}`;
  }
  const parts = hits.map((hit) => (hit.fragment ? `${hit.location}: "${hit.fragment}"` : hit.location));
  return `${item.fileName} still has unfinished text (${parts.join('; ')})`;
}

function formatItemReason(item: DeliverableContentExhaustedItem, locale: 'zh' | 'en'): string {
  if (item.kind === 'markdown_residue') {
    return locale === 'zh'
      ? `${item.fileName} 正文仍有未转换的格式符号`
      : `${item.fileName} still has raw formatting symbols`;
  }
  const locations = [...new Set(item.hits.map((hit) => localizeLocation(hit.location, locale)).filter(Boolean))];
  if (locations.length === 0) {
    return locale === 'zh'
      ? `${item.fileName} 仍有未替换内容`
      : `${item.fileName} still has unfinished text`;
  }
  if (locations.length === 1) {
    return locale === 'zh'
      ? `${item.fileName} ${locations[0]}仍有未替换内容`
      : `${item.fileName} ${locations[0]} still has unfinished text`;
  }
  return locale === 'zh'
    ? `${item.fileName}（${locations.join('、')}）仍有未替换内容`
    : `${item.fileName} (${locations.join(', ')}) still has unfinished text`;
}

function formatOtherMissingSentence(
  locale: 'zh' | 'en',
  otherMissing: readonly DeliverableOtherMissingItem[] | undefined,
): string {
  if (!otherMissing || otherMissing.length === 0) return '';
  const parts = otherMissing.map((item) => {
    if (item.kind === 'none_produced') {
      const label = item.requestedFormat && item.requestedFormat !== 'file' && item.requestedFormat !== '文件'
        ? item.requestedFormat
        : undefined;
      if (locale === 'zh') return label ? `请求的 ${label} 文件未生成` : '请求的文件未生成';
      return label ? `requested ${label} file was not created` : 'requested file was not created';
    }
    if (item.kind === 'empty') {
      return locale === 'zh' ? `${item.fileName}（文件为空）` : `${item.fileName} (empty file)`;
    }
    return locale === 'zh' ? `${item.fileName}（文件不存在）` : `${item.fileName} (not found)`;
  });
  return locale === 'zh'
    ? ` 另外，以下文件也未交付：${parts.join('、')}。`
    : ` Also not delivered: ${parts.join(', ')}.`;
}

export function formatDeliverableContentExhaustedReply(
  locale: 'zh' | 'en',
  items: readonly DeliverableContentExhaustedItem[],
  otherMissing?: readonly DeliverableOtherMissingItem[],
): { reply: string; reason: string } {
  const reason = items.map((item) => formatItemReason(item, locale)).join(locale === 'zh' ? '；' : '; ');
  const extra = formatOtherMissingSentence(locale, otherMissing);
  if (items.length === 1) {
    const item = items[0];
    const subject = deliverableSubject(item.fileName, locale);
    const detail = formatItemDetail(item, locale);
    if (locale === 'zh') {
      const nextStep = item.kind === 'markdown_residue'
        ? '告诉我这里该怎么调整，或者直接回复让我再补一次。'
        : '告诉我这里该填什么，或者直接回复让我再补一次。';
      return {
        reply: `${subject}还没做完：${detail}，所以这次没有按成品交付。${nextStep}${extra}`,
        reason,
      };
    }
    const nextStep = item.kind === 'markdown_residue'
      ? 'Tell me how you would like it adjusted, or reply to let me try once more.'
      : 'Tell me what should go there, or reply to let me try once more.';
    return {
      reply: `${subject} is not finished: ${detail}, so it was not delivered as finished. ${nextStep}${extra}`,
      reason,
    };
  }
  const details = items.map((item) => formatItemDetail(item, locale));
  if (locale === 'zh') {
    return {
      reply: `以下文件还没做完：${details.join('；')}，所以这次没有按成品交付。告诉我这些位置该填什么，或者直接回复让我再补一次。${extra}`,
      reason,
    };
  }
  return {
    reply: `The files are not finished: ${details.join('; ')}, so they were not delivered as finished. Tell me what should go there, or reply to let me try once more.${extra}`,
    reason,
  };
}
