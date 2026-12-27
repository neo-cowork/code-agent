import type { HostUiLocale } from '../config/hostUiLocale';

export function formatWakeReplyLanguage(language: HostUiLocale): string[] {
  if (language === 'zh') return [];
  return [
    '',
    'Write everything the user will read in English: the message body and the contents of <rationale>, <evidence>, <goal> and proposal cards.',
    'Exception: if the user saved a reply-language preference in Settings, use that preference.',
    'Keep all tags and the decision words silence, report, suggest and advance exactly as given, and keep <verify> a shell command.',
    'Name a source you could not read as "Not read: <source name>", followed by the reason.',
  ];
}
