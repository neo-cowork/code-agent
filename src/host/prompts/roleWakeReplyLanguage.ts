import type { HostUiLocale } from '../config/hostUiLocale';

export function formatWakeReplyLanguage(language: HostUiLocale): string[] {
  if (language === 'zh') return [];
  return [
    '',
    'Write everything the user will read in English: the message body and the contents of <rationale>, <evidence>, <goal> and proposal cards.',
    // The wake prompt body and the stored work history stay Chinese (out of scope to translate), so a
    // verbatim citation would put Chinese in front of an English-UI reader in the "Why" note.
    'Internal notes such as the work history may be written in another language: when you rely on one in the message body, <rationale> or <evidence>, restate in English what it records instead of pasting its wording.',
    'Exception: if the user saved a reply-language preference in Settings, use that preference.',
    'Keep all tags and the decision words silence, report, suggest and advance exactly as given, and keep <verify> a shell command.',
    'Name a source you could not read as "Not read: <source name>", followed by the reason.',
  ];
}
