export const SKILL_DRAFT_NAME_CONFLICT = 'SKILL_DRAFT_NAME_CONFLICT';

export interface SkillDraftConfirmResult {
  success: boolean;
  skillPath?: string;
  error?: string;
}
