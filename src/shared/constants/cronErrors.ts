/** Stable failure code shared by cron creation and webhook setup. */
export const CRON_CLOUD_NOT_CONFIGURED = 'CRON_CLOUD_NOT_CONFIGURED';

export const CLOUD_CRON_APPROVAL_RETRY = 'CLOUD_CRON_APPROVAL_RETRY';

export const CRON_CONNECTOR_LOST = 'CRON_CONNECTOR_LOST';

/** Cloud scheduled run was cancelled because the job was disabled or removed mid-run. */
export const CRON_CLOUD_RUN_CANCELLED_BY_OPERATOR = 'CRON_CLOUD_RUN_CANCELLED_BY_OPERATOR';

/** cron:generateFromPrompt failure codes the renderer tells apart (own copy + log reason). */
export const SCHEDULE_GENERATION_FAILURE = {
  /** Reply still hit max_tokens after the one larger-cap retry. */
  TRUNCATED: 'TRUNCATED_RESPONSE',
  /** Complete reply, but no JSON object or one that does not parse. */
  PARSE: 'PARSE_ERROR',
} as const;

export const SCHEDULE_DRAFT_FAILURE = {
  GENERATION: 'SCHEDULE_DRAFT_GENERATION_FAILED',
  NOT_SHOWN: 'SCHEDULE_CARD_NOT_SHOWN',
  DISCARDED: 'SCHEDULE_DRAFT_DISCARDED',
} as const;

/** Persisted line prefix in cron_executions.error, independent of UI language. */
export const CRON_RESULT_PUSH_FAILURE_PREFIX = '结果推送失败：';
