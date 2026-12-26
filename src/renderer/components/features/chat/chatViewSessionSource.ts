import type { SessionOrigin } from '@shared/contract/session';
import type { automationPresentationZh } from '../../../i18n/automationPresentation';

// Same opaque identifiers as sidebar channel titles, plus signed Telegram IDs.
const opaqueChannelId = /^(?:[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}|(?:oc|ou|chat|ch)_[\w-]+|(?=[a-z\d_-]*\d)[a-z\d_-]{24,}|-?\d{8,})$/i;

export function formatChannelSessionSource(
  session: { origin?: SessionOrigin } | undefined,
  labels: typeof automationPresentationZh.automationPresentation,
): string | null {
  if (session?.origin?.kind !== 'channel') return null;
  const metadata = session.origin.metadata ?? {};
  const type = metadata.channelType ?? metadata.channelId;
  const platform = type === 'feishu' || type === 'lark' || type === 'telegram'
    ? labels[type] : labels.channel;
  const readable = (value: unknown) => {
    const name = typeof value === 'string' ? value.trim() : '';
    return name && name !== metadata.chatId && !opaqueChannelId.test(name) ? name : undefined;
  };
  const placeholder = metadata.chatType === 'p2p' ? labels.directChat : labels.groupChat;
  const chatName = readable(metadata.chatName) ?? placeholder;
  return [platform, readable(metadata.accountName), chatName].filter(Boolean).join(' · ');
}
