export const SKILL_DRAFT_NAME_CONFLICT = 'SKILL_DRAFT_NAME_CONFLICT';

export interface SkillDraftBackupConfirmation {
  /** Explicit approval to back up and replace this specific installed revision. */
  backupAndReplace: string;
}

export interface SkillDraftConfirmResult {
  success: boolean;
  skillPath?: string;
  backupPath?: string;
  error?: string;
}
