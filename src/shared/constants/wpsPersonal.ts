// ============================================================================
// WPS personal account sign-in (Kingsoft Docs / 金山文档)
// ============================================================================
// The service has no standard OAuth discovery. Neo opens a WPS page carrying a
// one-time code and polls until WPS hands back a token for that code.
// Flow source: kdocs-app/kdocs-skill references/auth.md; live check 2026-12-22.
// ============================================================================

/** `auth` value of a connector that signs in with a personal WPS account. */
export const WPS_PERSONAL_AUTH_MODE = 'wps-personal';

export const WPS_PERSONAL = {
  /** The only address the token may be sent to. */
  MCP_ENDPOINT: 'https://mcp-center.wps.cn/skill_hub/mcp',
  SKILL_VERSION_HEADER: 'X-Skill-Version',
  SKILL_VERSION: '1.6.14',
  AUTH_GUIDE_URL: 'https://mcp-center.wps.cn/kdocs-auth/auth-guide',
  TOKEN_EXCHANGE_URL: 'https://api.wps.cn/office/v5/ai/skill_hub/wps_auth/exchange',
  POLL_INTERVAL_MS: 2_000,
  SIGN_IN_TIMEOUT_MS: 300_000,
  /** One stuck poll must not eat the whole sign-in window. */
  POLL_REQUEST_TIMEOUT_MS: 15_000,
} as const;

/** `code` in the JSON body of the token exchange. */
export const WPS_PERSONAL_EXCHANGE_CODES = {
  SIGNED_IN: 200,
  WAITING: 202,
  ENTERPRISE_ACCOUNT: 403,
  CANCELLED: 409,
} as const;

/** Why "Reconnect" / "sign in again" ended without a token. The capability sheet turns these into words. */
export const WPS_PERSONAL_SIGN_IN_ERRORS = {
  NOT_COMPLETED: 'wps-sign-in-not-completed',
  ENTERPRISE_ACCOUNT: 'wps-sign-in-enterprise-account',
} as const;

/**
 * `code` in a tool result when the token is missing or rejected. The service answers
 * HTTP 200 without `isError`, and still accepts `initialize` and `tools/list`.
 */
export const WPS_PERSONAL_SIGN_IN_REQUIRED_CODE = 400006;
