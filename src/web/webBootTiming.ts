import { createLogger } from '../host/services/infra/logger';

const logger = createLogger('WebServer');

// ── Boot timing instrumentation ─────────────────────────────────────
// 结构化启动分段耗时。每段边界打点，listen 时输出一张 delta 表，用于对账
// 「体感慢的大头在页外」这一诊断（对应 renderer 的 boot:* mark）。
// 关：CODE_AGENT_BOOT_TIMING=0。
const bootMarks: Array<{ label: string; t: number }> = [];
export function bootMark(label: string): void {
  if (process.env.CODE_AGENT_BOOT_TIMING === '0') return;
  bootMarks.push({ label, t: performance.now() });
}
export function dumpBootTiming(): void {
  if (bootMarks.length < 2) return;
  const t0 = bootMarks[0].t;
  const segments = bootMarks.map((m, i) => ({
    seg: m.label,
    at_ms: +(m.t - t0).toFixed(1),
    delta_ms: i === 0 ? 0 : +(m.t - bootMarks[i - 1].t).toFixed(1),
  }));
  logger.info('[boot-timing] webServer startup segments', {
    total_ms: +(bootMarks[bootMarks.length - 1].t - t0).toFixed(1),
    segments,
  });
}
