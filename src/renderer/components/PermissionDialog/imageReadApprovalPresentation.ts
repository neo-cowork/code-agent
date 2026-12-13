import { redactCredentialText } from '@shared/security/secretPatterns';
import type { Language } from '../../i18n';
import { imageReadApproval } from '../../i18n/imageReadApproval';

export function describeImageReadApproval(path: string | undefined, language: Language) {
  const copy = imageReadApproval[language];
  const name = path?.split(/[\\/]/u).pop()?.trim() ?? '';
  return {
    title: copy.title,
    question: copy.question(redactCredentialText(name)),
    consequence: copy.consequence,
  };
}
