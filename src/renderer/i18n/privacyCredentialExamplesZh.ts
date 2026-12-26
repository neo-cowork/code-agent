import type { AuthInventoryItemId } from '@shared/contract/authInventory';

export const privacyCredentialExamplesZh: Record<AuthInventoryItemId, string[]> = {
  'provider.api_key': ['OpenAI', 'Anthropic', 'Groq', 'Moonshot', 'Zhipu'],
  'channel.token': ['HTTP 接口密钥', '飞书应用密码', 'Telegram 机器人连接密钥'],
  'mcp.env': ['连接密钥', '服务密钥', '私钥'],
  'mcp.header': ['授权信息', '服务密钥', '登录信息（Cookie）'],
  'mcp.oauth': ['访问凭证', '续期凭证', '应用密码'],
  'browser.relay_token': ['Chrome 扩展连接密钥', '本机浏览器连接密钥'],
};
