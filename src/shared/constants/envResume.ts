import { MCP_TIMEOUTS } from './timeouts';

/** Bounded passive environment polling (ADR-090 §8). */
export const ENV_RESUME_POLL_INTERVAL_MS = 1_000;
export const ENV_RESUME_FAST_PHASE_MS = 120_000;
export const ENV_RESUME_SLOW_INTERVAL_MS = 5_000;
export const ENV_RESUME_TIMEOUT_MS = 600_000;
/**
 * Bound on a single post-restart Calendar automatic recovery attempt after grant is confirmed.
 * Strictly below ENV_ASSIST_BRIDGE_TIMEOUT_MS (15s) so a stalled native calendar read transitions
 * to the manual Retry fallback instead of hanging behind the generic bridge timeout.
 */
export const ENV_RESUME_CALENDAR_AUTO_TIMEOUT_MS = 10_000;
/**
 * A runtime Neo installs itself (ADR-090 §3 row 7) has no hard window: a ~300 MB download legitimately takes minutes.
 * The wait only ends when the install reports failure, or when its progress has not moved for this long.
 */
export const ENV_RESUME_RUNTIME_STALL_MS = 300_000;
/** How often a "preparing" card re-reads install progress. */
export const ENV_RUNTIME_PROGRESS_INTERVAL_MS = 1_000;
/**
 * A runtime card that says the download servers were unreachable re-probes them this often (a read-only check, no
 * download) and retries the install once one answers — the "I will retry when you are online" the card promises.
 */
export const ENV_RUNTIME_OFFLINE_RECHECK_INTERVAL_MS = 30_000;
/** A parked call's user confirmation stays reusable for the auto-resumed run this long (N-ENV-ASSIST-S3-RESUME-REST2-FU2). */
export const PARKED_CALL_APPROVAL_TTL_MS = 600_000;

export const OFFLINE_RESUME_POLL_INTERVAL_MS = 5_000;
/**
 * How long a session return keeps retrying an arm before the sweeper can reclaim
 * the dead process. Session load can run as soon as the page is up, while durable
 * recover waits for capability bootstrap. One hung remote MCP server spends
 * MCP_TIMEOUTS.SSE_CONNECT on each attempt and retries once
 * (REMOTE_MCP_CONNECT_MAX_ATTEMPTS in src/host/mcp/mcpTransport.ts; shared code
 * does not import that host constant). The sweeper is a setInterval started only
 * after bootstrap, so its first tick is one interval later (default lease 15s / 2).
 * Adding that lease covers the delayed tick, and a lease that is still valid when
 * MCP connects quickly. This is a floor: an offline card still in phase "fixing"
 * keeps polling until its own deadlineAt.
 */
const REMOTE_MCP_CONNECT_ATTEMPTS = 2;
const DURABLE_LEASE_BEFORE_FIRST_SWEEP_MS = 15_000;
export const ENV_RESUME_RECLAIM_WAIT_MS =
  MCP_TIMEOUTS.SSE_CONNECT * REMOTE_MCP_CONNECT_ATTEMPTS + DURABLE_LEASE_BEFORE_FIRST_SWEEP_MS;
export const OFFLINE_RESUME_TIMEOUT_MS = 10 * 60_000;
export const OFFLINE_PROBE_TIMEOUT_MS = 3_000;
export const OFFLINE_NEUTRAL_PROBE_ENDPOINT = 'https://www.cloudflare.com/cdn-cgi/trace';

/** Latest usage-limit reset that can be offered as a short quota wait by Env Assist. */
export const NEAR_QUOTA_RESET_MAX_MS = 15 * 60_000;
