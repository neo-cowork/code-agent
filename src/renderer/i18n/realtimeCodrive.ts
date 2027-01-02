// ============================================================================
// Real-Time Co-Drive UI Copy (zh / en)
// ============================================================================

import type {
  RealtimeCodriveMode,
  RealtimeCodriveSpeedTier,
  RealtimeCodriveStatus,
  RealtimeCodriveYieldReason,
} from '@shared/contract/realtimeCodrive';

export const realtimeCodriveZh = {
  title: '实时协同',
  zeroRetention: '仅内存处理，不留存画面',
  status: {
    idle: '待命',
    listening: '倾听中',
    driving: '操作中',
    tutoring: '指引中',
    human_control: '你已接管',
    paused: '已暂停',
    stopped: '已结束',
  } satisfies Record<RealtimeCodriveStatus, string>,
  modeLabel: '协同方式',
  mode: {
    operate: '代操作',
    tutor: '只标注指导',
  } satisfies Record<RealtimeCodriveMode, string>,
  modeHint: {
    operate: '实时查看画面并执行可逆步骤',
    tutor: '只在画面标注指引，不改动页面或应用',
  } satisfies Record<RealtimeCodriveMode, string>,
  speedLabel: '节奏档位',
  speed: {
    careful: '稳健',
    balanced: '均衡',
    fast: '快速',
  } satisfies Record<RealtimeCodriveSpeedTier, string>,
  speedHint: {
    careful: '每秒 1 帧，适合细致核对',
    balanced: '每秒 2 帧，日常协同默认档',
    fast: '每秒 4 帧，响应更紧凑',
  } satisfies Record<RealtimeCodriveSpeedTier, string>,
  actions: {
    start: '开始协同',
    pause: '暂停',
    resume: '继续',
    takeOver: '我来接管',
    stop: '停止',
    sendSteer: '发送指引',
    voiceSteer: '语音指引',
  },
  steerInputLabel: '实时调整方向',
  steerPlaceholder: '随时说或输入新要求，直接转向不重来…',
  lastSteerLabel: '最新指引',
  voiceSourceBadge: '语音',
  textSourceBadge: '文字',
  safetyPauseNotice: '遇到不可逆操作，已暂停等待你确认后再继续',
  humanControlHint: '按两次 Esc 或点击「我来接管」可随时拿回控制权',
  yieldReason: {
    pointer_moved: '检测到你移动了鼠标，已立即让出控制权',
    double_escape: '已通过双击 Esc 立即交还控制权',
    user_click: '你已接管当前画面，准备好后可点继续',
  } satisfies Record<RealtimeCodriveYieldReason, string>,
  actionFailed: '刚才的协同控制未生效，请重试',
};

export const realtimeCodriveEn: typeof realtimeCodriveZh = {
  title: 'Live Co-Drive',
  zeroRetention: 'In-memory only, zero frame retention',
  status: {
    idle: 'Standby',
    listening: 'Listening',
    driving: 'Driving',
    tutoring: 'Tutoring',
    human_control: 'You have control',
    paused: 'Paused',
    stopped: 'Stopped',
  },
  modeLabel: 'Co-drive mode',
  mode: {
    operate: 'Operate',
    tutor: 'Tutor only',
  },
  modeHint: {
    operate: 'Watch live frames and run reversible steps',
    tutor: 'Show on-screen guidance annotations without changing state',
  },
  speedLabel: 'Frame pace',
  speed: {
    careful: 'Careful',
    balanced: 'Balanced',
    fast: 'Fast',
  },
  speedHint: {
    careful: '1 frame per second for careful review',
    balanced: '2 frames per second for everyday co-driving',
    fast: '4 frames per second for brisk visual tracking',
  },
  actions: {
    start: 'Start Co-Drive',
    pause: 'Pause',
    resume: 'Resume',
    takeOver: 'Take Over',
    stop: 'Stop',
    sendSteer: 'Steer',
    voiceSteer: 'Voice Steer',
  },
  steerInputLabel: 'Live steering instruction',
  steerPlaceholder: 'Steer or redirect anytime without restarting...',
  lastSteerLabel: 'Latest steer',
  voiceSourceBadge: 'Voice',
  textSourceBadge: 'Text',
  safetyPauseNotice: 'Paused before an irreversible step so you can confirm first',
  humanControlHint: 'Press Esc twice or choose Take Over to step in immediately',
  yieldReason: {
    pointer_moved: 'Pointer movement detected; control yielded immediately',
    double_escape: 'Double Escape received; control yielded immediately',
    user_click: 'You have control now. Choose Resume whenever ready',
  },
  actionFailed: 'Could not apply co-drive control. Please try again.',
};

export function getRealtimeCodriveTranslations(language: 'zh' | 'en'): typeof realtimeCodriveZh {
  return language === 'en' ? realtimeCodriveEn : realtimeCodriveZh;
}
