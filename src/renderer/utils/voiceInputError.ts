// ============================================================================
// 语音输入错误的渲染侧分类（现象 8）
//
// 背景：host 把上游网络失败（如 `Client network socket disconnected before secure
// TLS connection was established`）也塞进 SPEECH_NO_CHANNEL，UI 于是把网络抖动
// 引导到「去配置语音转文字」——改了也没用的页面。
//
// 判据纪律：
//   - 优先看 errorCode；
//   - 只能靠 message 时不枚举英文子串（那是漏洞制造机）——用「消息是否本地化」
//     区分：此规则只保留给没有结构化细节的 host 消息；
//   - 默认档要安全：未知错误给通用文案 + 重试，绝不掉进「去配置」那条。
//   - 本机缺件：host 带结构化 missingComponent，消息是给日志看的英文短句；
//     必须先于 SPEECH_NO_CHANNEL 的「是否本地化」判据，否则会被误判成网络失败。
// ============================================================================

import type { Translations } from '../i18n';
import type {
  SpeechFailureDetail,
  SpeechFailureReason,
  SpeechMissingComponent,
  SpeechMissingCredential,
  SpeechTranscriptionMode,
} from '@shared/contract';

export type VoiceInputErrorKind = 'mic-permission' | 'local-setup' | 'config' | 'network' | 'unknown';

/** 渲染侧自建的网络失败码：host 的错误码不可信（见上），连接类失败由 hook 显式打出。 */
export const VOICE_INPUT_NETWORK_ERROR_CODE = 'SPEECH_NETWORK';

export type VoiceInputFailureCode = keyof Translations['voiceInputFailures'];

const localKinds: Record<VoiceInputFailureCode, VoiceInputErrorKind> = {
  disabled: 'unknown',
  unsupported: 'unknown',
  microphoneDenied: 'mic-permission',
  microphoneUnavailable: 'unknown',
  recordingFailed: 'unknown',
  recordingTooShort: 'unknown',
  transcriptionFailed: 'unknown',
  transcriptionUnavailable: 'unknown',
  streamRecognitionFailed: 'config',
  streamConnectionFailed: 'network',
  streamDisconnected: 'network',
  streamConnectFailed: 'network',
  streamNotReady: 'network',
};

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

/** 只用来拦未知原始报错：英文界面不许把它的中文放进错误卡或按钮 title。已知失败一律走结构化字段。 */
export function containsCjk(message: string): boolean {
  return CJK_RE.test(message);
}

/** 含 CJK 视为本地化人话，仅保留给不带结构化字段的未知平台错误兜底。 */
function isLocalizedMessage(message: string): boolean {
  return containsCjk(message);
}

function hostFailureTemplate(reason: SpeechFailureReason, t: Translations): string {
  switch (reason) {
    case 'disabled':
      return t.voiceInputFailures.disabled;
    case 'audioTooShort':
      return t.voiceInputFailures.recordingTooShort;
    default:
      return t.hostSpeechErrors[reason];
  }
}

/**
 * 已知服务端语音失败 → 界面语言文案；未知的返回 null，由调用方走原始报错兜底。
 * 占位符用函数替换：底层原因是原始报错串，不能让其中的 `$` 被当成替换序列。
 */
export function resolveHostSpeechErrorMessage(
  errorCode: string | null,
  missingCredential: SpeechMissingCredential | undefined,
  mode: SpeechTranscriptionMode,
  t: Translations,
  failure?: SpeechFailureDetail,
): string | null {
  if (errorCode === 'SPEECH_NO_CHANNEL') {
    if (missingCredential === 'dashscope') return t.hostSpeechErrors.missingDashscopeKey;
    if (missingCredential === 'groq') {
      return mode === 'cloud-only'
        ? t.voiceInputButton.missingGroqKey
        : t.voiceInputButton.localUnavailableMissingGroqKey;
    }
  }
  if (!failure) return null;
  const params = failure.params ?? {};
  return hostFailureTemplate(failure.reason, t).replace(/\{(\w+)\}/g, (placeholder, key: string) => (
    Object.hasOwn(params, key) ? String(params[key]) : placeholder
  ));
}

export function classifyVoiceInputError(
  errorCode: string | null,
  message: string | null,
  missingComponent: SpeechMissingComponent | null,
  missingCredential?: SpeechMissingCredential,
  localFailureCode?: VoiceInputFailureCode,
  hostFailureReason?: SpeechFailureReason,
): VoiceInputErrorKind {
  if (errorCode === 'MICROPHONE_PERMISSION_DENIED') return 'mic-permission';
  if (missingComponent) return 'local-setup';
  if (errorCode === 'NOT_INITIALIZED') return 'config';
  if (errorCode === VOICE_INPUT_NETWORK_ERROR_CODE) return 'network';
  if ((missingCredential === 'groq' || missingCredential === 'dashscope') && errorCode === 'SPEECH_NO_CHANNEL') {
    return 'config';
  }
  // 服务端给了稳定原因码的失败都不是配置或网络问题：通用文案 + 重试，和改动前的中文结果一致。
  if (hostFailureReason) return 'unknown';
  if (localFailureCode) {
    // A host code still takes precedence if it came with a missing message.
    if (localFailureCode === 'transcriptionFailed' || localFailureCode === 'streamRecognitionFailed') {
      return errorCode === 'SPEECH_NO_CHANNEL' ? 'config' : 'unknown';
    }
    return localKinds[localFailureCode];
  }
  if (errorCode === 'SPEECH_NO_CHANNEL') {
    // host 复用了这个 code：本地化消息才是真「没有可用通道」，
    // 裸平台错误串（TLS/socket 之类）按网络失败处理。
    return message !== null && isLocalizedMessage(message) ? 'config' : 'network';
  }
  // 默认档：裸英文技术串按网络失败给文案，其余一律 unknown（通用文案 + 重试）。
  if (message !== null && message.length > 0 && !isLocalizedMessage(message)) return 'network';
  return 'unknown';
}
