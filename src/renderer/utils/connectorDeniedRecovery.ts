import type { CronMailSourcesResult } from '@shared/contract';
import { IPC_DOMAINS, type ConnectorStatusSummary } from '@shared/ipc';
import { languages, type Translations } from '../i18n';
import ipcService from '../services/ipcService';
import { useAppStore } from '../stores/appStore';
import { createLogger } from './logger';

type ConnectorStatus = Pick<ConnectorStatusSummary, 'id' | 'readiness' | 'errorCode' | 'settingsPane' | 'detailCode'>
  & Partial<Pick<ConnectorStatusSummary, 'label'>>;
const logger = createLogger('ConnectorDeniedRecovery');

export function getConnectorDeniedRecovery(
  status: ConnectorStatus | undefined,
  t: Translations = languages[useAppStore.getState().language],
) {
  const pane = status?.settingsPane === 'calendars'
    ? 'calendars'
    : status?.readiness === 'failed' && status.errorCode === 'not_authorized' ? 'automation' : undefined;
  if (!status || !pane) return undefined;

  const copy = t.settings.nativeConnectors;
  const labels = copy.grid.labels;
  const name = pane === 'calendars' ? labels.calendar : status.id === 'mail' ? labels.mail
    : status.id === 'reminders' ? labels.reminders : status.label ?? status.id;
  const writeOnly = pane === 'calendars' && status.detailCode === 'calendar_write_only';
  const guidance = pane === 'calendars'
    ? copy.grid.detailCode[writeOnly ? 'calendar_write_only' : 'calendar_denied']
    : copy.grid.detailCode.automation_not_authorized.replaceAll('{name}', name);
  const unavailable = t.connectorRecovery.settingsUnavailable[pane];
  return {
    pane,
    denied: !writeOnly,
    name,
    guidance,
    label: copy.openAutomationSettings,
    unavailable,
    open: async () => {
      try {
        const result = await ipcService.invokeDomain<{ opened: boolean }>(
          IPC_DOMAINS.CONNECTOR, pane === 'calendars' ? 'openCalendarSettings' : 'openAutomationSettings',
        );
        if (result?.opened) return;
      } catch (error) {
        logger.error('Failed to open System Settings', { pane, error });
      }
      throw new Error(unavailable);
    },
  };
}

// The cron Mail routes report the same denial as a source issue, rather than a status summary.
export function getMailDeniedRecovery(
  issue: Extract<CronMailSourcesResult, { ok: false }>['reason'] | undefined,
  t: Translations,
) {
  return issue === 'not-authorized'
    ? getConnectorDeniedRecovery({ id: 'mail', readiness: 'failed', errorCode: 'not_authorized' }, t)
    : undefined;
}
