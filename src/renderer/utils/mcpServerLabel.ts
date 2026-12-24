import { formatMcpServerName, isComputerUseMcpServer, knownMcpServerName } from '@shared/utils/mcpToolName';
export { formatMcpServerName, isComputerUseMcpServer, parseMcpToolName } from '@shared/utils/mcpToolName';

// server id 上屏口径（路由诊断等直接展示 server 列表的地方）：cua-driver →
// 「电脑操作」（computerUseLabel 由调用方从 i18n 传入，与 TaskPanel 上下文行、
// shared summary 同词），其余 server 走 formatMcpServerName 人话。
export function mcpServerDisplayName(server: string, computerUseLabel: string): string {
  return isComputerUseMcpServer(server) ? computerUseLabel : formatMcpServerName(server);
}

/**
 * server slug 是否不宜拼进步骤行：已知友好 server（见 MCP_SERVER_DISPLAY_NAMES）
 * 与即时通讯频道名（飞书/Slack…）照旧；目录连接器在调用方更早短路。其余 slug
 * 只有在名字本身是个干净词时才原样出现——带 - / _ 或纯数字的内部噪声一律
 * 隐藏，走通用「执行工具操作」句。
 */
export function shouldHideMcpServerSlug(
  server: string,
  channelNames: Record<string, string> | undefined,
): boolean {
  if (knownMcpServerName(server)) return false;
  if (channelNames?.[server]) return false;
  return /[-_]/u.test(server) || /^\d+$/u.test(server);
}
