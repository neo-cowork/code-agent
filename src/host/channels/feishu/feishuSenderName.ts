// ============================================================================
// Feishu Sender Display Name Resolver
// ----------------------------------------------------------------------------
// Resolves a human-readable display name for Feishu group senders:
//   1. Contact API (resolveContactName, cached per client)
//   2. Group member list (client.im.chatMembers.get, paged & cached per client+chat)
//   3. Empty string '' (never falls back to user_id / open_id / union_id)
// ============================================================================

import {
  FEISHU_CHAT_MEMBERS_MAX_PAGES,
  FEISHU_CHAT_MEMBERS_PAGE_SIZE,
  FEISHU_CONTACT_CACHE_TTL_MS,
  FEISHU_CONTACT_LOOKUP_TIMEOUT_MS,
  FEISHU_CONTACT_MISS_TTL_MS,
} from '../../../shared/constants/feishu';
import { resolveContactName } from './feishuInboundContext';
import { isRecord, readStringField } from './feishuMessageEvent';

interface ChatMembersGet {
  (payload: {
    path: { chat_id: string };
    params: {
      member_id_type: 'open_id';
      page_size: number;
      page_token?: string;
    };
  }): Promise<unknown>;
}

interface CachedMemberName {
  name: string | undefined;
  expiresAt: number;
}

interface ChatMemberCache {
  members: Map<string, CachedMemberName>;
  failedUntil: number;
}

const chatMemberCaches = new WeakMap<object, Map<string, ChatMemberCache>>();

function isChatMembersGet(value: unknown): value is ChatMembersGet {
  return typeof value === 'function';
}

function sanitizeReadableSenderName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith('ou_') || trimmed.startsWith('on_')) return undefined;
  return trimmed;
}

function getChatCache(client: object, chatId: string, now: number): ChatMemberCache {
  let byChat = chatMemberCaches.get(client);
  if (!byChat) {
    byChat = new Map();
    chatMemberCaches.set(client, byChat);
  }
  let chatCache = byChat.get(chatId);
  if (!chatCache) {
    chatCache = { members: new Map(), failedUntil: 0 };
    byChat.set(chatId, chatCache);
  }
  for (const [id, entry] of chatCache.members) {
    if (entry.expiresAt <= now) chatCache.members.delete(id);
  }
  return chatCache;
}

async function resolveFromChatMembers(
  client: unknown,
  chatId: string,
  openId: string,
): Promise<string | undefined> {
  if (!isRecord(client) || !chatId) return undefined;
  const now = Date.now();
  const chatCache = getChatCache(client, chatId, now);
  const cached = chatCache.members.get(openId);
  if (cached) return cached.name;
  if (chatCache.failedUntil > now) return undefined;

  if (!isRecord(client.im) || !isRecord(client.im.chatMembers)) return undefined;
  const chatMembers = client.im.chatMembers;
  const get = chatMembers.get;
  if (!isChatMembersGet(get)) return undefined;

  const deadline = now + FEISHU_CONTACT_LOOKUP_TIMEOUT_MS;
  let pageToken: string | undefined;

  for (let page = 0; page < FEISHU_CHAT_MEMBERS_MAX_PAGES; page += 1) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      chatCache.failedUntil = Date.now() + FEISHU_CONTACT_MISS_TTL_MS;
      return undefined;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    let response: unknown;
    try {
      const params: { member_id_type: 'open_id'; page_size: number; page_token?: string } = {
        member_id_type: 'open_id',
        page_size: FEISHU_CHAT_MEMBERS_PAGE_SIZE,
      };
      if (pageToken) params.page_token = pageToken;
      response = await Promise.race([
        get.call(chatMembers, { path: { chat_id: chatId }, params }),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => {
            timedOut = true;
            resolve(undefined);
          }, remainingMs);
        }),
      ]);
    } catch {
      chatCache.failedUntil = Date.now() + FEISHU_CONTACT_MISS_TTL_MS;
      return undefined;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }

    if (
      timedOut
      || !isRecord(response)
      || (response.code !== undefined && response.code !== 0 && response.code !== '0')
    ) {
      chatCache.failedUntil = Date.now() + FEISHU_CONTACT_MISS_TTL_MS;
      return undefined;
    }

    const data = isRecord(response.data) ? response.data : undefined;
    const items = Array.isArray(data?.items) ? data.items : [];
    const fetchedAt = Date.now();
    for (const item of items) {
      if (!isRecord(item)) continue;
      const memberId = readStringField(item, 'member_id')?.trim();
      if (!memberId) continue;
      const readable = sanitizeReadableSenderName(readStringField(item, 'name'));
      chatCache.members.set(memberId, {
        name: readable,
        expiresAt: fetchedAt + (readable ? FEISHU_CONTACT_CACHE_TTL_MS : FEISHU_CONTACT_MISS_TTL_MS),
      });
    }

    const matched = chatCache.members.get(openId);
    if (matched) return matched.name;

    const hasMore = data?.has_more === true;
    const nextToken = data ? readStringField(data, 'page_token')?.trim() : undefined;
    if (!hasMore || !nextToken || nextToken === pageToken) break;
    pageToken = nextToken;
  }

  chatCache.members.set(openId, {
    name: undefined,
    expiresAt: Date.now() + FEISHU_CONTACT_MISS_TTL_MS,
  });
  return undefined;
}

export async function resolveFeishuSenderName(input: {
  client: unknown;
  openId: string;
  userId?: string;
  chatId: string;
  chatType: 'p2p' | 'group';
}): Promise<string> {
  if (input.chatType !== 'group') return '';
  const openId = input.openId.trim();
  if (!openId) return '';
  const rejectedUserId = input.userId?.trim();
  const acceptName = (value: unknown): string | undefined => {
    const readable = sanitizeReadableSenderName(value);
    if (!readable) return undefined;
    if (rejectedUserId && readable === rejectedUserId) return undefined;
    return readable;
  };

  try {
    const contactName = acceptName(await resolveContactName(input.client, openId, rejectedUserId));
    if (contactName) return contactName;

    const memberName = acceptName(await resolveFromChatMembers(input.client, input.chatId, openId));
    return memberName ?? '';
  } catch {
    return '';
  }
}
