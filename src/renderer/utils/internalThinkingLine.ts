// Reasoning can echo a deferred tool lookup, including its arguments, across lines.
// Drop the instruction before extracting progress summaries or humanizing tool names.
const TOOL_LOOKUP_LINE = /\b(?:tool_?search|validate_html_in_app)\b|(?:^|[\s"'\x60])select:[a-z_]/i;
const TOOL_CATALOG_LINE = /\b(?:tools available|available tools|tool list)\b.*(?:\b\w+_\w+\b|\w+,\s*\w+,)/i;

// A model may quote the numbered receipt inside a fence, or echo just one
// check. Limit incomplete streaming blocks to check rows, preserving prose.
const VALIDATION_BLOCK = /^(?:[ \t]*\x60{3}\w*[ \t]*\r?\n)?[ \t]*["']?<artifact-validation-[\w-]+[^>\n]*>(?:\r?\n[ \t]*\d+\.[^\n]*)*(?:\r?\n[ \t]*<\/artifact-validation-[\w-]+>["']?(?:\r?\n[ \t]*\x60{3})?)?/gim;
const VALIDATION_STATUS = /\b(?:artifact-validation-[\w-]+|light playability smoke|interactive runtime smoke probe|preview smoke check|validation (?:block|passed message))\b/i;

export function stripValidationReceipts(text: string): string {
  return text.replace(VALIDATION_BLOCK, '');
}

const PREVIEW_DIRECTIVE = /!preview\b|\binline_actions\b/i;
const INTERNAL_PATH = /\/(?:Users|home|workspace|private\/var|var\/folders|tmp)\/|[A-Za-z]:\\Users\\|~\//i;
const TOOL_IDENTIFIER = /\b(?:ListDirectory|Grep|Bash)\b/;
const INTERNAL_IDENTIFIER = /\b(?:task_create|task_update|delegate_task|declare_deliverables|docx_generate|excel_generate|old_text|copy_format|output_style|non_programmer_communication_contract)\b/i;

// Read, Write and Edit can also be ordinary English imperatives. Only treat
// them as tool names in call descriptions, file plans and mid-sentence usage.
const FILE_TOOL = /\b(?:Read|Write|Edit)\b(?= (?:tool|call|result|operations?|directly|to verify)\b)|[\x60“"'](?:Read|Write|Edit)[\x60”"']|(?:[a-z,+:\u4e00-\u9fff]\s+|re-)\b(?:Read|Write|Edit)\b/;

export function isInternalThinkingLine(line: string, displayLine?: (line: string) => string): boolean {
  if (line.startsWith('[runtime]') || TOOL_LOOKUP_LINE.test(line) || TOOL_CATALOG_LINE.test(line)
    || VALIDATION_STATUS.test(line) || PREVIEW_DIRECTIVE.test(line) || TOOL_IDENTIFIER.test(line)
    || INTERNAL_IDENTIFIER.test(line)) return true;

  // Only the digest renders localized references. Never pass raw paths to progress summaries.
  if (!INTERNAL_PATH.test(line) && !FILE_TOOL.test(line)) return false;
  if (!displayLine) return true;
  const visible = displayLine(line);
  return INTERNAL_PATH.test(visible) || FILE_TOOL.test(visible);
}
