// ============================================================================
// Auth and Token Inventory Contract
// ============================================================================

import { authInventoryZh } from '../i18n/authInventoryZh';

export type AuthInventoryItemId =
  | 'provider.api_key'
  | 'channel.token'
  | 'mcp.env'
  | 'mcp.header'
  | 'mcp.oauth'
  | 'browser.relay_token';

export interface AuthInventoryItem {
  id: AuthInventoryItemId;
  title: string;
  examples: string[];
  storage: string;
  display: string;
  revoke: string;
  diagnosticPolicy: string;
}

// 条目 id 的声明顺序就是 AUTH_INVENTORY_IDS 和列表的顺序。示例名是产品名和字段名，不分语言；
// 其余显示文案在 src/shared/i18n/authInventoryZh.ts。
const AUTH_INVENTORY_EXAMPLES: Record<AuthInventoryItemId, string[]> = {
  'provider.api_key': ['OpenAI', 'Anthropic', 'Groq', 'Moonshot', 'Zhipu'],
  'channel.token': ['HTTP API key', 'Feishu appSecret', 'Telegram botToken'],
  'mcp.env': ['TOKEN', 'API_KEY', 'PRIVATE_KEY'],
  'mcp.header': ['Authorization', 'X-API-Key', 'Cookie'],
  'mcp.oauth': ['access token', 'refresh token', 'client secret'],
  'browser.relay_token': ['Chrome extension token', 'local relay token'],
};

export const AUTH_INVENTORY: Record<AuthInventoryItemId, AuthInventoryItem> = Object.fromEntries(
  (Object.keys(AUTH_INVENTORY_EXAMPLES) as AuthInventoryItemId[]).map((id) => {
    const copy = authInventoryZh[id];
    const item: AuthInventoryItem = {
      id,
      title: copy.title,
      examples: AUTH_INVENTORY_EXAMPLES[id],
      storage: copy.storage,
      display: copy.display,
      revoke: copy.revoke,
      diagnosticPolicy: copy.diagnosticPolicy,
    };
    return [id, item];
  }),
) as Record<AuthInventoryItemId, AuthInventoryItem>;

export const AUTH_INVENTORY_IDS = Object.keys(AUTH_INVENTORY) as AuthInventoryItemId[];

export function listAuthInventoryItems(): AuthInventoryItem[] {
  return AUTH_INVENTORY_IDS.map((id) => AUTH_INVENTORY[id]);
}
