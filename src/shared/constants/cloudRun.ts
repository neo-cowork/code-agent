export const CLOUD_RUN_MAX_IN_FLIGHT = 2;

/** 云端 cron 调度器的 tick 间隔（ADR-087 S4 方案 B：cloud webServer 自己排程）。 */
export const CLOUD_CRON_TICK_INTERVAL_MS = 30_000;

export const CLOUD_UNATTENDED_DEFAULT_USD = 3;
export const CLOUD_UNATTENDED_UNLIMITED = 0;
export const CLOUD_UNATTENDED_WINDOW_MS = 24 * 60 * 60 * 1000;
