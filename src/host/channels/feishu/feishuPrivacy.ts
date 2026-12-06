import type { ChannelMessage, ChannelPrivacyMode } from '../../../shared/contract/channel';
import {
  resolveChannelPrivacyMode,
  sanitizeChannelMessage,
  sanitizeChannelText,
} from '../privacy/channelPrivacyFirewall';

export function resolveFeishuPrivacyMode(mode: unknown): ChannelPrivacyMode {
  return resolveChannelPrivacyMode(mode);
}

export function sanitizeFeishuInboundMessage(
  message: ChannelMessage,
  privacyMode?: ChannelPrivacyMode | null,
): ChannelMessage {
  const options = { retainRaw: true, mode: privacyMode };
  return sanitizeChannelMessage({
    ...message,
    forwardSpeakerLabels: message.forwardSpeakerLabels?.map(label => sanitizeChannelText(label, 12_000, options)),
  }, options);
}
