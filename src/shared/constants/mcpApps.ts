// ============================================================================
// MCP Apps（连接器自带界面，N-CONNECTOR-APP-CARDS-VIEW 第一刀：只看）
// ============================================================================
// 规范：modelcontextprotocol/ext-apps specification/2026-01-26/apps.mdx。
// 扩展 id（:40）、mimeType（:1507）、握手协议版本均逐字取自规范；host 与 renderer 共用。
// 超时进 MCP_TIMEOUTS.APP_HANDSHAKE（timeouts.ts），不在这里。
// ============================================================================

/** initialize 时在 capabilities.extensions 下声明的扩展 id */
export const MCP_APPS_EXTENSION_ID = 'io.modelcontextprotocol/ui';

/** 规范唯一认的 UI 资源 mimeType（其他类型留给后续扩展） */
export const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app';

/** ui/initialize 应答里的协议版本 */
export const MCP_APPS_PROTOCOL_VERSION = '2026-01-26';

/** 独立源沙箱监听器唯一提供的路径（其余一律 404） */
export const MCP_APP_SANDBOX_PATH = '/mcp-app-sandbox.html';

/** 对话里界面卡的高度上限（size-changed 超过就夹到这里，不把对话撑开） */
export const MCP_APP_FRAME_MAX_HEIGHT_PX = 480;

/** 界面握手完成、但还没报 size-changed 时的初始高度 */
export const MCP_APP_FRAME_INITIAL_HEIGHT_PX = 160;

/**
 * 工具结果 structuredContent 随 metadata 落库的上限（JSON 字节）。界面渲染要用结构化结果
 * （示例时钟只认 structuredContent.time），超限就只给文字结果，不把大对象塞进会话库。
 */
export const MCP_APP_STRUCTURED_CONTENT_MAX_BYTES = 64 * 1024;
