// ============================================================================
// 设置写入后的生效动作。设置页（settings.ipc）、对话工具（change_setting）和直接编辑
// config.json 三条路共用，避免「存下来了但没生效」。
// ============================================================================
import type { AppSettings } from '../../../shared/contract';
import type { SettingsEvent } from '../../../shared/contract/settingsEvents';
import { IPC_CHANNELS } from '../../../shared/ipc';
import { broadcastToRenderer } from '../../platform/windowBridge';
import { refreshRegisteredVoiceInstructions } from '../capabilities/hostCapabilityPorts';
import type { ConfigService } from '../core/configService';
import { createLogger } from '../infra/logger';

const logger = createLogger('SettingsUpdate');

// 自动整理开关变更 → 立即对齐 consolidation cron job 的 dryRun（失败不阻塞设置保存）
async function syncMemoryJob(autoConsolidate: boolean): Promise<void> {
  try {
    const { syncMemoryConsolidationJob } = await import('../../lightMemory/consolidationJobSync');
    await syncMemoryConsolidationJob(autoConsolidate);
  } catch (error) {
    logger.warn('memory consolidation job sync failed (settings saved):', (error as Error).message);
  }
}

export async function applySettingsUpdate(
  configService: Pick<ConfigService, 'updateSettings'>,
  updates: Partial<AppSettings>,
): Promise<void> {
  // 会前提醒只能由宿主在日历授权确认后打开（envAssist.enableSettingGrant，ADR-090）；这里只许关
  if (updates?.meeting?.calendarReminder === true) delete updates.meeting.calendarReminder;
  await configService.updateSettings((updates ?? {}) as Partial<AppSettings>);
  const liveUpdates = updates?.voice?.live;
  if (liveUpdates && Object.prototype.hasOwnProperty.call(liveUpdates, 'speechRate')) {
    refreshRegisteredVoiceInstructions();
  }
  if (updates?.memory && Object.prototype.hasOwnProperty.call(updates.memory, 'autoConsolidate')) {
    await syncMemoryJob(updates.memory.autoConsolidate === true);
  }
}

function broadcast(event: SettingsEvent): void {
  broadcastToRenderer(IPC_CHANNELS.SETTINGS_EVENT, event);
}

/** 启动时接一次：任意来源的设置变化通知界面；外部编辑 config.json 额外补跑宿主侧生效动作。 */
export function installSettingsSync(
  configService: Pick<ConfigService, 'getSettings' | 'onSettingsUpdated' | 'onExternalEdit'>,
): void {
  const snapshot = (settings: AppSettings) => new Map(
    Object.entries(settings).map(([key, value]) => [key, JSON.stringify(value)] as const),
  );
  let previous = snapshot(configService.getSettings());
  configService.onSettingsUpdated(() => {
    // 一律读 getSettings()：监听器收到的是内存原件，缺 apiKeyConfigured 等运行时字段，直接比会误报变化。
    const next = snapshot(configService.getSettings());
    const changed = [...new Set([...previous.keys(), ...next.keys()])]
      .filter((key) => previous.get(key) !== next.get(key)) as Array<keyof AppSettings>;
    previous = next;
    if (changed.length > 0) broadcast({ type: 'updated', changed });
  });
  configService.onExternalEdit((applied, problems) => {
    if (problems.length > 0) broadcast({ type: 'file-problem', rejected: !applied, problems });
    if (!applied) return;
    // 两个动作都幂等，不必比对前后值
    refreshRegisteredVoiceInstructions();
    void syncMemoryJob(configService.getSettings().memory?.autoConsolidate === true);
  });
}
