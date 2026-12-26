import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { isIncompleteCronResult, type CronRunDigest } from '../../src/shared/cronRunDigest';

type Row = Record<string, unknown>;

export function checkWeeklyTime(text: string, schedule: unknown): void {
  const plan = schedule as { type?: string; expression?: string; timezone?: string } | undefined;
  const zone = plan?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (plan?.type !== 'cron' || plan.expression !== '0 9 * * 1' || zone !== 'Asia/Shanghai') {
    throw new Error(`预期 Asia/Shanghai 每周一 09:00，实际 ${zone} ${plan?.expression}`);
  }
  const date = /(\d{4})\/(\d{1,2})\/(\d{1,2})\s+09:00(?![\d:])/.exec(text);
  if (!date) throw new Error(`下次运行须显示日期和 09:00：${text}`);
  const [, year, month, day] = date.map(Number);
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day || calendar.getUTCDay() !== 1) {
    throw new Error(`下次运行日期不是有效的周一：${text}`);
  }
}

function hasReportBody(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  // 至少一条有正文的周工作项，不能只报“周报已完成”或给出文件名。
  return /周报|本周|上周/.test(text)
    && /(?:进展|完成|下周|计划|风险|交付|解决|新增)[：:\s]*[\p{L}\d]{2,}/u.test(text);
}

export async function checkWeeklyReport(run: Row, workspace: string): Promise<void> {
  if (run.status !== 'completed') throw new Error(`周报未完成：${run.id} status=${run.status}`);
  let result: { sessionId?: string; digest?: CronRunDigest };
  try {
    result = JSON.parse(String(run.result));
  } catch {
    throw new Error('周报结果格式错误');
  }
  const digest = result?.digest;
  if (!run.session_id || result?.sessionId !== run.session_id || !digest || isIncompleteCronResult(result)) {
    throw new Error('周报缺少本轮会话的完成结果');
  }
  if (!Array.isArray(digest.artifacts)) throw new Error('周报产物清单无效');
  if (!digest.artifacts.length) {
    if (!hasReportBody(digest.fullSummary ?? digest.summary)) throw new Error('没有本轮周报正文');
    return;
  }
  // 声明了文件就读文件，不允许用摘要掩盖空文件或复用上轮产物。
  if (!workspace) throw new Error('周报缺少工作目录');
  const root = await realpath(workspace);
  for (const artifact of digest.artifacts) {
    if (typeof artifact !== 'string') continue;
    const unquoted = artifact.trim().replace(/^`(.*)`$/, '$1');
    if (/^[a-z][a-z\d+.-]*:\/\//i.test(unquoted)) continue;
    // 和 cronRunArtifacts 一样先试原名，避免误删文件名自带的括号。
    const bare = unquoted.replace(/\s*(?:（[^）]*）|\([^)]*\))$/, '');
    for (const candidate of new Set([unquoted, bare])) {
      try {
        const file = await realpath(path.resolve(root, candidate));
        if (!file.startsWith(root + path.sep)) continue;
        const info = await stat(file);
        if (info.isFile() && info.mtimeMs >= Number(run.started_at) && info.mtimeMs < Number(run.completed_at) + 1
          && hasReportBody(await readFile(file, 'utf8'))) return;
      } catch {
        // 产物可能已删除或不可读，继续核对其余候选文件。
        continue;
      }
    }
  }
  throw new Error(`没有本轮写入的非空周报文件，已尝试：${JSON.stringify(digest.artifacts)}`);
}
