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

const KNOWN_HOST_SPEECH_UNKNOWN_CODES = new Set([
  'EMPTY_RESULT',
  'HALLUCINATION',
  'DISABLED',
  'AUDIO_TOO_LARGE',
  'AUDIO_TOO_SHORT',
  'INVALID_ARGS',
  'SEGMENT_FAILED',
  'FS_ERROR',
  'TIMEOUT',
  'AUDIO_CONVERT_FAILED',
  'ABORTED',
]);

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

export function containsCjk(message: string): boolean {
  return CJK_RE.test(message);
}

/** 含 CJK 视为本地化人话，仅保留给未带结构化码的旧路径/未知平台错误兜底。 */
function isLocalizedMessage(message: string): boolean {
  return containsCjk(message);
}

export function resolveHostSpeechErrorMessage(
  errorCode: string | null,
  missingCredential: SpeechMissingCredential | undefined,
  mode: SpeechTranscriptionMode,
  t: Translations,
): string | null {
  if (errorCode === 'SPEECH_NO_CHANNEL') {
    if (missingCredential === 'dashscope') return t.hostSpeechErrors.missingDashscopeKey;
    if (missingCredential === 'groq') {
      return mode === 'cloud-only'
        ? t.voiceInputButton.missingGroqKey
        : t.voiceInputButton.localUnavailableMissingGroqKey;
    }
  }
  switch (errorCode) {
    case 'EMPTY_RESULT':
      return t.hostSpeechErrors.emptyResult;
    case 'HALLUCINATION':
      return t.hostSpeechErrors.hallucination;
    case 'DISABLED':
      return t.voiceInputFailures.disabled;
    case 'AUDIO_TOO_LARGE':
      return t.hostSpeechErrors.audioTooLarge;
    case 'AUDIO_TOO_SHORT':
      return t.voiceInputFailures.recordingTooShort;
    case 'INVALID_ARGS':
      return t.hostSpeechErrors.invalidArgs;
    case 'SEGMENT_FAILED':
      return t.hostSpeechErrors.segmentFailed;
    case 'FS_ERROR':
      return t.hostSpeechErrors.audioFileMissing;
    case 'TIMEOUT':
      return t.hostSpeechErrors.timeout;
    case 'AUDIO_CONVERT_FAILED':
      return t.hostSpeechErrors.audioConvertFailed;
    case 'ABORTED':
      return t.hostSpeechErrors.aborted;
    default:
      return null;
  }
}

export function classifyVoiceInputError(
  errorCode: string | null,
  message: string | null,
  missingComponent: SpeechMissingComponent | null,
  missingCredential?: SpeechMissingCredential,
  localFailureCode?: VoiceInputFailureCode,
): VoiceInputErrorKind {
  if (errorCode === 'MICROPHONE_PERMISSION_DENIED') return 'mic-permission';
  if (missingComponent) return 'local-setup';
  if (errorCode === 'NOT_INITIALIZED') return 'config';
  if (errorCode === VOICE_INPUT_NETWORK_ERROR_CODE) return 'network';
  if ((missingCredential === 'groq' || missingCredential === 'dashscope') && errorCode === 'SPEECH_NO_CHANNEL') {
    return 'config';
  }
  if (localFailureCode) {
    // A host code still takes precedence if it came with a missing message.
    if (localFailureCode === 'transcriptionFailed' || localFailureCode === 'streamRecognitionFailed') {
      return errorCode === 'SPEECH_NO_CHANNEL' ? 'config' : 'unknown';
    }
    return localKinds[localFailureCode];
  }
  if (errorCode && KNOWN_HOST_SPEECH_UNKNOWN_CODES.has(errorCode)) return 'unknown';
  if (errorCode === 'SPEECH_NO_CHANNEL') {
    // host 复用了这个 code：未带 missingCredential 的裸平台错误串（TLS/socket 之类）按网络失败处理。
    return message !== null && isLocalizedMessage(message) ? 'config' : 'network';
  }
  // 默认档：裸英文技术串按网络失败给文案，其余一律 unknown（通用文案 + 重试）。
  if (message !== null && message.length > 0 && !isLocalizedMessage(message)) return 'network';
  return 'unknown';
}
