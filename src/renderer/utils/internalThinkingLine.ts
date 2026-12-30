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

// Thinking may draft the block that becomes a suggestion card. Show what the card shows, not the JSON.
// A block that is still streaming in stays hidden until it can be read.
const SUGGESTION_BLOCK = /\x60{3}wake_proposals\s*(?=\[)[\s\S]*?(?:\x60{3}|$)|\x60{3}wake\w*\s*$|\[\s*\{\s*"kind"\s*:\s*"create_role"[\s\S]*?\}\s*\]/gi;

// The tag of the prompt section, when a draft is wrapped in it. Inside a sentence it is named in plain words instead.
const SUGGESTION_TAG = /<\/new_role_suggestion>|^[ \t]*<new_role_suggestion>[ \t]*$/gm;

export function showDraftedSuggestions(text: string): string {
  return text.replace(SUGGESTION_TAG, '').replace(SUGGESTION_BLOCK, (block) => {
    try {
      const items = JSON.parse(block.replace(/^\x60{3}\w*\s*|\x60{3}$/g, '')) as Array<{ title?: unknown; draft?: Record<string, unknown> }>;
      return items.flatMap(({ title, draft }) => (
        draft ? [draft.name, draft.responsibilities, draft.initialRoutine] : [title]
      )).filter((value) => typeof value === 'string').join('\n');
    } catch {
      return '';
    }
  });
}

// Arguments of the background task tools, plus the path argument named in the
// folder attachment note. Generic keys such as event_id may be a user's own column.
const TOOL_ARGUMENT = /\b(?:short_name|lane_key|submission_key|read_only|confirm_before_run|queue_when_full|file_path)\b/;
const ARGUMENT_ENTRY = /^[ \t]*(?:[-*•]|\d+[.)])?[ \t]*[*\x60"]*[a-z]+(?:_[a-z]+)*[*\x60"]*(?:[ \t]*(?:,|\/|and\b)[ \t]*[*\x60"]*[a-z]+(?:_[a-z]+)*[*\x60"]*)*[ \t]*[:：]/;
// The last streamed entry may have no colon yet.
const PARTIAL_ENTRY = /^[ \t]*(?:[-*•]|\d+[.)])[*\x60"a-z_,/ \t]*$/;
const TASK_CALL_INTRO = /\b(?:delegate|steer|cancel)_task\b.*[:：][ \t]*$/;

/**
 * A model may list the arguments of a background task call before making it.
 * Drop the whole list when it names an internal argument or follows the call
 * name, so `prompt:` and `inputs:` entries are not left behind. The call name
 * also covers a list that is still streaming and has not named one yet.
 */
export function stripToolArgumentPlans(text: string): string {
  const kept: string[] = [];
  let plan: string[] = [];
  let afterCallName = false;
  const flush = () => {
    if (!afterCallName && !plan.some(line => TOOL_ARGUMENT.test(line))) kept.push(...plan);
    plan = [];
  };
  for (const line of text.split('\n')) {
    if (ARGUMENT_ENTRY.test(line) || (afterCallName && PARTIAL_ENTRY.test(line)) || (plan.length > 0 && !line.trim())) {
      plan.push(line);
      continue;
    }
    flush();
    kept.push(line);
    if (line.trim()) afterCallName = TASK_CALL_INTRO.test(line);
  }
  flush();
  return kept.join('\n');
}

// A model may restate the rule that keeps tool names out of replies.
const REPLY_RULE = /\b(?:without|no|not|never|avoid(?:ing)?|don['’]t|mention(?:ing)?|naming|expos(?:e|ing)|reveal(?:ing)?)\b[^.\n]{0,60}\btool names?\b|\b(?:without|not|no|avoid) naming (?:the|any) tools?\b|\btool names? out of\b|(?:不要|不能|不得|避免|别)[^。\n]{0,12}工具(?:函数)?名/i;

const PREVIEW_DIRECTIVE = /!preview\b|\binline_actions\b/i;
const INTERNAL_PATH = /\/(?:Users|home|workspace|private\/var|var\/folders|tmp)\/|[A-Za-z]:\\Users\\|~\//i;
const TOOL_IDENTIFIER = /\b(?:ListDirectory|Grep|Bash|pdftotext|pdfinfo)\b/;
const INTERNAL_IDENTIFIER = /\b(?:task_create|task_update|delegate_task|declare_deliverables|docx_generate|excel_generate|old_text|copy_format|output_style|non_programmer_communication_contract)\b/i;

// Read, Write and Edit can also be ordinary English imperatives. Only treat
// them as tool names in call descriptions, file plans and mid-sentence usage.
const FILE_TOOL = /\b(?:Read|Write|Edit)\b(?= (?:tool|call|result|operations?|directly|to verify)\b)|[\x60“"'](?:Read|Write|Edit)[\x60”"']|(?:[a-z,+:\u4e00-\u9fff]\s+|re-)\b(?:Read|Write|Edit)\b/;

export function isInternalThinkingLine(line: string, displayLine?: (line: string) => string): boolean {
  if (line.startsWith('[runtime]') || TOOL_LOOKUP_LINE.test(line) || TOOL_CATALOG_LINE.test(line)
    || VALIDATION_STATUS.test(line) || PREVIEW_DIRECTIVE.test(line) || TOOL_IDENTIFIER.test(line)
    || INTERNAL_IDENTIFIER.test(line) || TOOL_ARGUMENT.test(line) || REPLY_RULE.test(line)) return true;

  // Only the digest renders localized references. Never pass raw paths to progress summaries.
  if (!INTERNAL_PATH.test(line) && !FILE_TOOL.test(line)) return false;
  if (!displayLine) return true;
  const visible = displayLine(line);
  return INTERNAL_PATH.test(visible) || FILE_TOOL.test(visible);
}
