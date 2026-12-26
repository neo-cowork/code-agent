import { useEffect, useState } from 'react';

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function isSameLocalDate(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear()
    && a.getMonth() === b.getMonth()
    && a.getDate() === b.getDate()
  );
}

function formatCloudQueueEtaTime(estimatedStartAt: number | undefined, nowMs: number): string | null {
  if (estimatedStartAt === undefined || !Number.isFinite(estimatedStartAt)) return null;
  if (estimatedStartAt <= nowMs) return null;
  const target = new Date(estimatedStartAt);
  const now = new Date(nowMs);
  if (!isSameLocalDate(target, now)) return null;
  return `${pad2(target.getHours())}:${pad2(target.getMinutes())}`;
}

/**
 * 格式化云端队列预计开始时刻（本地 24h HH:MM）。
 * 仅在未来且与用户当前本地日期为同一天时返回时刻，并在到期瞬间触发一次重绘自动回落到纯位次文案。
 */
export function useCloudQueueEtaTime(estimatedStartAt: number | undefined): string | null {
  const [tick, setTick] = useState(0);
  const formatted = formatCloudQueueEtaTime(estimatedStartAt, Date.now());

  useEffect(() => {
    if (formatted === null || estimatedStartAt === undefined) return;
    const delay = Math.max(1, estimatedStartAt - Date.now());
    const timer = setTimeout(() => {
      setTick((count) => count + 1);
    }, delay);
    return () => clearTimeout(timer);
  }, [estimatedStartAt, formatted, tick]);

  return formatted;
}
