// Exposure only. The tool and the draft card still use their normal permission and confirmation paths.
const ZH_SKILL_DRAFT_RE = /(?:技能|\bskill\b).{0,48}(?:预览|草稿|确认后(?:再)?保存)|(?:预览|起草|草拟|草稿).{0,24}(?:技能|\bskill\b)/is;
const EN_SKILL_DRAFT_RE = /\b(?:draft|preview)\b[^.!?]{0,48}\bskills?\b|\bskills?\b[^.!?]{0,48}\b(?:draft|preview)\b/i;

export function isSkillDraftChatIntent(text: string): boolean {
  return ZH_SKILL_DRAFT_RE.test(text) || EN_SKILL_DRAFT_RE.test(text);
}
