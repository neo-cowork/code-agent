// 凭证清单的中文显示文案，按条目 id 收全。契约 src/shared/contract/authInventory.ts
// 只留 id 和示例名（产品名、字段名，不分语言），中文从这里组回去；英文在 src/renderer/i18n/privacyVoiceAuthEn.ts。
// 中文逐字节与迁出前相同。revoke 目前没有界面显示，原样保留。

import type { AuthInventoryItem, AuthInventoryItemId } from '../contract/authInventory';

export const authInventoryZh: Record<AuthInventoryItemId, Omit<AuthInventoryItem, 'id' | 'examples'>> = {
  'provider.api_key': {
    title: '模型服务密钥',
    storage: '受保护的存储位置、系统钥匙串或加密备份',
    display: '平时只显示是否已保存密钥，完整密钥不会显示。',
    revoke: '在模型设置删除密钥，或去服务商控制台轮换。',
    diagnosticPolicy: '诊断包和日志必须隐藏模型服务密钥。',
  },
  'channel.token': {
    title: '外部通道的连接密钥和应用密码',
    storage: '通道设置保存在受保护的位置。',
    display: '表单默认隐藏密钥和密码。只有你主动复制，才会取得完整内容。',
    revoke: '禁用/删除通道，或在外部平台撤销 token。',
    diagnosticPolicy: '通道的消息详情和日志默认隐藏连接密钥、密码、授权信息和登录信息（Cookie）。',
  },
  'mcp.env': {
    title: 'MCP 服务启动时使用的凭证',
    storage: '保存在本机的 MCP 服务设置中。',
    display: '看起来像密钥或密码的内容默认隐藏，只显示是否已设置。',
    revoke: '编辑 MCP server config 或禁用 server。',
    diagnosticPolicy: 'MCP 操作日志会隐藏各层记录中看起来像密钥或密码的启动设置。',
  },
  'mcp.header': {
    title: 'MCP 发送请求时使用的凭证',
    storage: '保存在本机的 MCP 服务设置中。',
    display: '随请求发送的凭证默认隐藏。直接编辑完整配置前会提示风险。',
    revoke: '编辑 MCP server config 或服务端轮换 key。',
    diagnosticPolicy: '诊断和日志隐藏授权信息、登录信息（Cookie）和密钥。',
  },
  'mcp.oauth': {
    title: 'MCP OAuth 授权',
    storage: '保存在授权凭证库或其他受保护的位置。',
    display: '页面只显示已连接或已过期，以及重新授权和撤销授权的选项。凭证不会显示。',
    revoke: 'MCP 设置里 revoke/reauthorize，或服务商控制台撤回授权。',
    diagnosticPolicy: '普通设置数据、日志和诊断资料永远不会包含可直接读取的授权凭证。',
  },
  'browser.relay_token': {
    title: '浏览器 Relay Token',
    storage: '浏览器扩展本地存储和本机 relay 配置。',
    display: '只显示密钥提示和连接状态。完整密钥只在受控的管理操作中显示。',
    revoke: '关闭 relay、移除扩展或重新生成 token。',
    diagnosticPolicy: '日志和诊断包会隐藏浏览器连接密钥、登录信息（Cookie）和授权信息。',
  },
};
