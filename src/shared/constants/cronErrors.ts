/** Stable failure code shared by cron creation and webhook setup. */
export const CRON_CLOUD_NOT_CONFIGURED = 'CRON_CLOUD_NOT_CONFIGURED';

export const CRON_CONNECTOR_LOST = 'CRON_CONNECTOR_LOST';

/** Cloud scheduled run was cancelled because the job was disabled or removed mid-run. */
export const CRON_CLOUD_RUN_CANCELLED_BY_OPERATOR = 'CRON_CLOUD_RUN_CANCELLED_BY_OPERATOR';

export const SCHEDULE_DRAFT_FAILURE = {
  GENERATION: 'SCHEDULE_DRAFT_GENERATION_FAILED',
  NOT_SHOWN: 'SCHEDULE_CARD_NOT_SHOWN',
  DISCARDED: 'SCHEDULE_DRAFT_DISCARDED',
} as const;
