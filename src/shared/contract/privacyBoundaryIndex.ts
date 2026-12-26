// ============================================================================
// Privacy Boundary Index Contract
// ============================================================================

import { privacyBoundaryIndexZh } from '../i18n/privacyBoundaryIndexZh';
import type { AuthInventoryItemId } from './authInventory';
import type { PermissionBoundaryId } from './permissionBoundary';
import type { VoiceTranscriptionPathId } from './voiceTranscription';

export type PrivacyBoundaryIndexId =
  | 'desktop'
  | 'voice'
  | 'voiceprint'
  | 'call_recording'
  | 'channel'
  | 'mcp_plugin'
  | 'model_provider'
  | 'memory'
  | 'telemetry_diagnostic';

export interface PrivacyBoundaryActionTarget {
  tab: string;
  label: string;
}

export interface PrivacyBoundaryIndexEntry {
  id: PrivacyBoundaryIndexId;
  title: string;
  summary: string;
  data: string[];
  storage: string;
  cloud: string;
  revoke: string;
  actionTarget: PrivacyBoundaryActionTarget;
  permissionBoundaryIds: PermissionBoundaryId[];
  voicePathIds?: VoiceTranscriptionPathId[];
  authItemIds?: AuthInventoryItemId[];
}

interface PrivacyBoundaryIndexLinks {
  actionTab: string;
  permissionBoundaryIds: PermissionBoundaryId[];
  voicePathIds?: VoiceTranscriptionPathId[];
  authItemIds?: AuthInventoryItemId[];
}

// 条目 id 的声明顺序就是 PRIVACY_BOUNDARY_INDEX_IDS 和列表的顺序。显示文案在 src/shared/i18n/privacyBoundaryIndexZh.ts。
const PRIVACY_BOUNDARY_INDEX_LINKS: Record<PrivacyBoundaryIndexId, PrivacyBoundaryIndexLinks> = {
  desktop: {
    actionTab: 'appshots',
    permissionBoundaryIds: ['desktop.screen_capture', 'desktop.accessibility', 'desktop.audio.system'],
  },
  voice: {
    actionTab: 'privacy',
    permissionBoundaryIds: ['desktop.audio.microphone', 'desktop.audio.system', 'channel.connector'],
    voicePathIds: ['chat_voice', 'voice_paste', 'desktop_audio', 'channel_audio'],
  },
  // 声纹是生物识别数据，比录音更敏感（录音是「你说过的话」，声纹是「你是谁」），
  // 单列一条不并进 voice。文案四要点（隔离存储/准确率如实/删除时限具体数字/替代路径）
  // 是 N-L7-SPK 工单 §5 的硬要求，改动前先读那份工单。
  voiceprint: {
    actionTab: 'voiceLive',
    permissionBoundaryIds: ['desktop.audio.microphone'],
  },
  // 通话录音是「你说过的话」的原始音频，与 voice（转写路径，音频只临时落盘）性质不同：
  // 这条是**长期留存**的一份数据面，所以单列。默认关是它的第一属性，文案要先说这个。
  call_recording: {
    actionTab: 'voiceLive',
    permissionBoundaryIds: ['desktop.audio.microphone'],
  },
  channel: {
    actionTab: 'channels',
    permissionBoundaryIds: ['channel.connector'],
    authItemIds: ['channel.token'],
  },
  mcp_plugin: {
    actionTab: 'mcp',
    permissionBoundaryIds: ['mcp.server_tool', 'plugin.extension'],
    authItemIds: ['mcp.env', 'mcp.header', 'mcp.oauth'],
  },
  model_provider: {
    actionTab: 'model',
    permissionBoundaryIds: ['provider.api_key'],
    authItemIds: ['provider.api_key'],
  },
  memory: {
    actionTab: 'memory',
    permissionBoundaryIds: ['memory.local'],
  },
  telemetry_diagnostic: {
    actionTab: 'privacy',
    permissionBoundaryIds: ['telemetry.diagnostic'],
  },
};

export const PRIVACY_BOUNDARY_INDEX: Record<PrivacyBoundaryIndexId, PrivacyBoundaryIndexEntry> = Object.fromEntries(
  (Object.keys(PRIVACY_BOUNDARY_INDEX_LINKS) as PrivacyBoundaryIndexId[]).map((id) => {
    const { actionLabel, ...copy } = privacyBoundaryIndexZh[id];
    const { actionTab, ...links } = PRIVACY_BOUNDARY_INDEX_LINKS[id];
    const entry: PrivacyBoundaryIndexEntry = {
      id,
      ...copy,
      actionTarget: { tab: actionTab, label: actionLabel },
      ...links,
    };
    return [id, entry];
  }),
) as Record<PrivacyBoundaryIndexId, PrivacyBoundaryIndexEntry>;

export const PRIVACY_BOUNDARY_INDEX_IDS = Object.keys(PRIVACY_BOUNDARY_INDEX) as PrivacyBoundaryIndexId[];

export function listPrivacyBoundaryIndexEntries(): PrivacyBoundaryIndexEntry[] {
  return PRIVACY_BOUNDARY_INDEX_IDS.map((id) => PRIVACY_BOUNDARY_INDEX[id]);
}

/**
 * 紧凑按钮文案：去掉 actionTarget.label 的「打开」前缀（本索引是 zh 数据契约，
 * zh 耦合的文本处理放在数据同文件，渲染层不持有中文逻辑）。
 */
export function getPrivacyBoundaryActionShortLabel(entry: PrivacyBoundaryIndexEntry): string {
  return entry.actionTarget.label.replace(/^打开/, '');
}
