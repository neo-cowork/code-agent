// 运行详情顶部的「邮箱没能同步」提示：host 在读信前同步「邮件」没得到确认时给运行结果打 mailSyncFailed
// （cronMailSyncGate；未确认取回清单且收件箱一天多没进新信时另打 mailSyncStale，同步照收但「邮件」没确认向服务器
// 取过收件箱时另打 mailSyncUnconfirmed），这里说同一句话，
// 并给两个出口：重跑这个任务（重跑会再同步一次）、去连接器页设直连邮箱。
import React from 'react';
import { useI18n } from '../../../hooks/useI18n';
import { useAppStore } from '../../../stores/appStore';
import { Button } from '../../primitives/Button';

interface CronMailSyncWarningProps {
  result: unknown;
  rerunning: boolean;
  onSyncAgain: () => void;
}

export const CronMailSyncWarning: React.FC<CronMailSyncWarningProps> = ({ result, rerunning, onSyncAgain }) => {
  const copy = useI18n().t.cronMailSync;
  if (typeof result !== 'object' || result === null || (result as { mailSyncFailed?: unknown }).mailSyncFailed !== true) {
    return null;
  }
  const flags = result as { mailSyncStale?: unknown; mailSyncUnconfirmed?: unknown };
  const sentence = flags.mailSyncStale === true ? copy.staleNotice : flags.mailSyncUnconfirmed === true ? copy.unconfirmedNotice : copy.notice;
  return (
    <section
      className="mt-2 rounded-lg border border-badge-warning/30 bg-amber-500/5 px-3 py-2"
      data-testid="cron-mail-sync-warning"
    >
      <p className="text-sm text-zinc-100" data-testid="cron-mail-sync-warning-sentence">{sentence}</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="secondary"
          loading={rerunning}
          data-testid="cron-mail-sync-again"
          onClick={onSyncAgain}
        >
          {copy.syncAgain}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          data-testid="cron-mail-sync-open-settings"
          onClick={() => useAppStore.getState().openSettingsTab('mcp')}
        >
          {copy.openDirectMailbox}
        </Button>
      </div>
    </section>
  );
};
