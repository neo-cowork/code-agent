import { CRON_PREAPPROVAL_CHANGED } from '@shared/cronPreapproval';
// ============================================================================
// CronFeaturedTemplates —— 自动化页首的推荐模板卡（一键开启，无需填写）。
// 图标不用 emoji（渲染破损、风格漂移）：统一 lucide 图标 + 品牌瓦片
// （--brand-primary color-mix 派生，与侧栏新任务/NeoBrandMark 同一配方）；
// 「开启」是卡片唯一主操作，统一走 Button primitive 品牌主按钮。
// ============================================================================

import React, { useMemo, useRef, useState } from 'react';
import type { CronJobDefinition } from '@shared/contract';
import { CalendarClock, CalendarRange, Check, ClipboardCheck, Sparkles, Sunrise, type LucideIcon } from 'lucide-react';
import { useCronStore } from '../../../stores/cronStore';
import { useAppStore } from '../../../stores/appStore';
import { useMcpServerStates } from '../../../hooks/useMcpServerStates';
import { useI18n } from '../../../hooks/useI18n';
import { Button } from '../../primitives/Button';
import { Modal } from '../../primitives/Modal';
import { formatCronTimeZoneSuffix } from '../../../utils/formatCronJobTime';
import {
  FEATURED_CRON_TEMPLATES,
  getMissingTemplateConnectors,
  getTemplateConnectorStatuses,
  getTemplateDisplayCopy,
  type CronTemplate,
  type TemplateConnectorStatus,
} from './cronTemplates';
import { CRON_CLOUD_NOT_CONFIGURED } from '@shared/constants/cronErrors';
import { CronCloudCreateNotice } from './CronCloudCreateNotice';
import { PendingRoutineRestate } from './PendingRoutineRestate';
import { usePendingRoutineGate, type PendingRoutineSave } from './usePendingRoutineGate';
import { buildCronJobInput } from './types';

/** 一键开启前先出保存前复述卡的推荐模板（N-CRON-MORNING-TRIAGE-REST2）。 */
const RESTATE_BEFORE_CREATE_TEMPLATE_IDS = new Set(['morning-triage']);

/** 模板 id → lucide 图标；未登记的模板（测试桩、未来新增）回退 Sparkles */
const TEMPLATE_ICONS: Record<string, LucideIcon> = {
  'daily-lookahead': CalendarClock,
  'daily-review': ClipboardCheck,
  'weekly-review': CalendarRange,
  'morning-triage': Sunrise,
};

function findExistingJob(
  template: CronTemplate,
  jobs: CronJobDefinition[],
): CronJobDefinition | undefined {
  // 名称/提示词都可能是 zh 或 en（切换 UI 语言前后创建）：两种都认，避免切语言后重复创建。
  const zhDraft = template.generate({}, 'zh');
  const enDraft = template.generate({}, 'en');
  return jobs.find(
    (job) =>
      (job.name === zhDraft.name || job.name === enDraft.name) &&
      job.action.type === 'agent' &&
      (job.action.prompt === zhDraft.agentPrompt || job.action.prompt === enDraft.agentPrompt),
  );
}

export const CronFeaturedTemplates: React.FC = () => {
  const { t } = useI18n();
  const cc = t.cronCenter;
  const { jobs, createJob, updateJob } = useCronStore();
  const language = useAppStore((state) => state.language);
  const openSettingsTab = useAppStore((state) => state.openSettingsTab);
  const mcpServerStates = useMcpServerStates();
  const connectedConnectorIds = useMemo(
    () => new Set(
      mcpServerStates
        .filter((server) => server.status === 'connected')
        .map((server) => server.config.name),
    ),
    [mcpServerStates],
  );
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [cloudTemplate, setCloudTemplate] = useState<CronTemplate | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [gateHint, setGateHint] = useState<{ templateId: string; missing: TemplateConnectorStatus[] } | null>(null);
  const [pendingTemplate, setPendingTemplate] = useState<CronTemplate | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [preapprovalRevision, setPreapprovalRevision] = useState(0);
  const [restateError, setRestateError] = useState<string | null>(null);
  const pendingTemplateRef = useRef<CronTemplate | null>(null);

  const persistPending = async (pending: PendingRoutineSave): Promise<boolean> => {
    const template = pendingTemplateRef.current;
    setConfirming(true);
    setRestateError(null);
    setError(null);
    setCloudTemplate(null);
    try {
      if (pending.preapprovalConfirmation === undefined) await createJob(pending.input);
      else await createJob(pending.input, pending.preapprovalConfirmation);
      pendingTemplateRef.current = null;
      setPendingTemplate(null);
      return true;
    } catch (err) {
      if (err instanceof Error && 'code' in err && err.code === CRON_PREAPPROVAL_CHANGED) {
        setPreapprovalRevision((value) => value + 1);
        setRestateError(t.cronPreapproval.preapprovalChanged);
        return false;
      }
      if (err instanceof Error && 'code' in err && err.code === CRON_CLOUD_NOT_CONFIGURED) {
        setCloudTemplate(template);
        pendingTemplateRef.current = null;
        setPendingTemplate(null);
        backPending();
        return false;
      }
      setRestateError(err instanceof Error && err.message ? err.message : cc.templateEnableFailed);
      return false;
    } finally {
      setConfirming(false);
    }
  };
  const { pending: pendingSave, gateOrPersist, confirm: confirmPending, back: backPending } =
    usePendingRoutineGate(persistPending);

  const handleCloseRestate = () => {
    pendingTemplateRef.current = null;
    setPendingTemplate(null);
    setRestateError(null);
    backPending();
  };

  const handleEnable = async (
    template: CronTemplate,
    existingJob: CronJobDefinition | undefined,
    runsOn?: 'local',
  ) => {
    const missing = getMissingTemplateConnectors(
      getTemplateConnectorStatuses(template, connectedConnectorIds),
    );
    setGateHint(missing.length > 0 ? { templateId: template.id, missing } : null);
    setPendingId(template.id);
    setError(null);
    setCloudTemplate(null);
    try {
      if (existingJob) {
        await updateJob(existingJob.id, { enabled: true });
      } else {
        const input = buildCronJobInput(template.generate({}, language === 'en' ? 'en' : 'zh'), cc.editorChrome.validation);
        const inputWithRunsOn = runsOn ? { ...input, runsOn } : input;
        if (!runsOn && RESTATE_BEFORE_CREATE_TEMPLATE_IDS.has(template.id)) {
          pendingTemplateRef.current = template;
          setPendingTemplate(template);
          setRestateError(null);
          await gateOrPersist(inputWithRunsOn, 'create');
        } else {
          await createJob(inputWithRunsOn);
        }
      }
    } catch (err) {
      if (err instanceof Error && 'code' in err && err.code === CRON_CLOUD_NOT_CONFIGURED) setCloudTemplate(template);
      else setError(err instanceof Error && err.message ? err.message : cc.templateEnableFailed);
    } finally {
      setPendingId(null);
    }
  };

  return (
    <section
      /* 2026-07-27 审美关：整块 amber 渐变强调条降噪成中性区（对标 WorkBuddy 的模板区）。
         彩色只留 Sparkles 图标——推荐是常驻内容，不是要你立刻处理的告警。 */
      className="shrink-0 border-b border-zinc-800 bg-zinc-900/40 px-6 py-4"
      data-testid="cron-featured-templates"
    >
      <div className="mb-3 flex items-center gap-2">
        <Sparkles className="h-4 w-4 text-badge-warning" />
        <div>
          <h3 className="text-sm font-medium text-zinc-100">{cc.templatesTitle}</h3>
          <p className="mt-0.5 text-xs text-zinc-500">{cc.templatesSubtitle}</p>
        </div>
      </div>

      {cloudTemplate && <CronCloudCreateNotice onSwitchLocal={() => void handleEnable(cloudTemplate, undefined, 'local')} />}
      {error && (
        <div className="mb-3 rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-sm text-badge-danger">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        {FEATURED_CRON_TEMPLATES.map((template) => {
          const existingJob = findExistingJob(template, jobs);
          const isEnabled = existingJob?.enabled === true;
          const isPending = pendingId === template.id;
          const connectorStatuses = getTemplateConnectorStatuses(template, connectedConnectorIds);
          const copy = getTemplateDisplayCopy(template, cc.templates);
          const generated = template.generate({}, language);
          const scheduleLabel = formatCronTimeZoneSuffix(
            copy.scheduleLabel,
            generated.scheduleType === 'cron' ? generated.cronTimezone : undefined,
            language,
          );
          const cardStateClassName = isPending || isEnabled
            ? 'border-badge-success/30 bg-emerald-500/5'
            : 'border-zinc-700/80 bg-zinc-900/80 hover:border-badge-warning/50 hover:bg-zinc-900';
          const TemplateIcon = TEMPLATE_ICONS[template.id] ?? Sparkles;
          const enableLabel = isEnabled
            ? cc.templateEnabled
            : existingJob
              ? cc.templateReenable
              : cc.templateEnable;

          return (
            <div
              key={template.id}
              className={`flex min-h-24 flex-col gap-1.5 rounded-xl border p-3 transition-colors ${cardStateClassName}`}
            >
              <div className="flex w-full items-center gap-3">
                {/* 品牌瓦片与侧栏新任务/NeoBrandMark 同一配方（--brand-primary color-mix 派生） */}
                <span
                  className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-md"
                  style={{
                    color: 'var(--brand-primary)',
                    background: 'color-mix(in srgb, var(--brand-primary) 18%, transparent)',
                    boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--brand-primary) 42%, transparent)',
                  }}
                  aria-hidden="true"
                >
                  <TemplateIcon className="h-5 w-5" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-zinc-100">{copy.name}</span>
                  <span className="mt-1 block text-xs text-zinc-400">{copy.description}</span>
                  <span className="mt-1.5 block text-[11px] text-badge-warning/90">
                    {scheduleLabel}
                  </span>
                </span>
                <Button
                  size="sm"
                  variant={isEnabled ? 'secondary' : 'primary'}
                  onClick={() => handleEnable(template, existingJob)}
                  disabled={isEnabled}
                  loading={isPending}
                  leftIcon={isEnabled ? <Check className="h-3.5 w-3.5" /> : undefined}
                  aria-label={`${enableLabel}${copy.name}`}
                  data-testid={`cron-featured-${template.id}`}
                >
                  {enableLabel}
                </Button>
              </div>

              {connectorStatuses.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 pl-12" data-testid={`cron-featured-${template.id}-connectors`}>
                  {connectorStatuses.map((status) => (
                    <span key={status.id} className="inline-flex items-center gap-1 text-[11px]">
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${status.connected ? 'bg-mark-success' : 'bg-zinc-600'}`}
                        aria-hidden="true"
                      />
                      <span className={status.connected ? 'text-badge-success' : 'text-zinc-500'}>
                        {status.label}{status.connected ? `·${cc.connectorConnected}` : `·${cc.connectorNotConnected}`}
                      </span>
                    </span>
                  ))}
                </div>
              )}

              {gateHint?.templateId === template.id && (
                <div className="flex flex-wrap items-center gap-1.5 pl-12 text-[11px] text-badge-warning">
                  <span>
                    {cc.connectorNeededHint.replace(
                      '{name}',
                      gateHint.missing.map((status) => status.label).join(t.punctuation.listSeparator),
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={() => openSettingsTab('mcp')}
                    className="underline decoration-dotted hover:text-badge-warning"
                  >
                    {cc.connectorConnectAction}
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {pendingSave && (
        <Modal
          isOpen
          onClose={confirming ? undefined : handleCloseRestate}
          title={pendingTemplate ? getTemplateDisplayCopy(pendingTemplate, cc.templates).name : cc.pendingRestateTitle}
          size="lg"
        >
          <PendingRoutineRestate
            input={pendingSave.input}
            mode={pendingSave.mode}
            confirming={confirming}
            error={restateError}
            onConfirm={(confirmation) => void confirmPending(confirmation)}
            preapprovalRevision={preapprovalRevision}
            onBack={handleCloseRestate}
          />
        </Modal>
      )}
    </section>
  );
};
