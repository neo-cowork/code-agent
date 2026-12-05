export const BACKGROUND_QUESTION_REMINDER_MS = 30 * 60_000;

const BACKGROUND_QUESTION_REMINDER_ENV = 'CODE_AGENT_BACKGROUND_QUESTION_REMINDER_MS';

export function resolveBackgroundQuestionReminderMs(
  env: NodeJS.ProcessEnv = process.env,
  fallbackMs = BACKGROUND_QUESTION_REMINDER_MS,
): number {
  const raw = env[BACKGROUND_QUESTION_REMINDER_ENV]?.trim();
  if (!raw || !/^\d+$/.test(raw)) return fallbackMs;
  const parsed = Number(raw);
  // Node clamps delays above the signed 32-bit timer limit to one millisecond.
  return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= 0x7fff_ffff ? parsed : fallbackMs;
}
