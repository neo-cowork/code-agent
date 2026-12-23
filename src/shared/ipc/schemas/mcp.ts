// ============================================================================
// Mcp Domain Schemas - mcp 域 action 集合真源（RQ-183 续作·MCP 刀）
// ============================================================================
//
// 最小表形态（方案 2.1/2.5）：action 用 z.enum 钉死合法字面量，payload 保持
// z.unknown。集合与 shellCapabilities 的 mcp 域、handler 表（src/host/ipc/mcp.ipc.ts）三面由
// tests/scripts/domainRouteParity.test.ts 做结构枚举对账——新 action 三处一起改。
import { z } from 'zod';
import { IPC_DOMAINS } from '../domains';
import { channelSchema } from './core';

const McpDomainRequestSchema = z.object({
  action: z.enum([
    'addServer',
    'callAppTool',
    'cancelAppTool',
    'cancelServerInstall',
    'externalImportMcpApply',
    'externalImportMcpPreview',
    'getCatalog',
    'getServerStates',
    'getStatus',
    'listResources',
    'listTools',
    'readAppResource',
    'reauthorizeServer',
    'reconnectServer',
    'refreshFromCloud',
    'removeServer',
    'setServerEnabled',
    'signOutServer',
  ]),
  payload: z.unknown().optional(),
  requestId: z.string().optional(),
});

export type McpDomainRequest = z.infer<typeof McpDomainRequestSchema>;

const McpEnableOutcomeSchema = z.object({
  // registration_rejected：授权方拒绝 Neo 自动登记（动态客户端注册被拒），重新登录也没用。
  // personal_account_required：浏览器里登录的是企业账号，这项服务只收个人账号，换号后可以再登录。
  status: z.enum([
    'connected', 'disabled', 'unchanged', 'authorization_not_completed', 'registration_rejected', 'personal_account_required',
  ]),
});
export type McpEnableOutcome = z.infer<typeof McpEnableOutcomeSchema>;

/** MCP 服务器状态里的稳定错误码：授权方拒绝自动登记。用户文案在 renderer i18n。 */
export const MCP_OAUTH_REGISTRATION_REJECTED_ERROR = 'mcp-oauth-registration-rejected';

/** Start of a server state error that means "the user has to sign in through the browser again". */
export const MCP_SIGN_IN_REQUIRED_ERROR_PREFIX = 'oauth-authorization-required';

export const McpSchemas = {
  ENABLE_OUTCOME: McpEnableOutcomeSchema,
  REQUEST: channelSchema({ channel: IPC_DOMAINS.MCP, payload: McpDomainRequestSchema }),
  /** action 字面量集合：shellCapabilities 派生用（shared 层零 host 依赖） */
  ACTIONS: McpDomainRequestSchema.shape.action.options,
} as const;
