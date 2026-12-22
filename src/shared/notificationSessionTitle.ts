import { displayChannelSessionTitle } from './channelSessionTitle';
import { localizeCronSessionTitle } from './cronSessionTitle';

export function notificationSessionTitle(title: string, locale: 'zh' | 'en'): string {
  return displayChannelSessionTitle(title, locale === 'zh' ? '[渠道]' : '[Channel]')
    ?? localizeCronSessionTitle(title, locale);
}
