// ============================================================================
// VoiceInputButton - 语音输入按钮组件
// 点击录音，录音完成后自动转写
//
// G4 起录音态反馈上移到 composer 输入行（DictationRecordingBar：波形铺满 +
// 计时 + 停止/发送），按钮本体只保留入口/二级停止职责（红底录音态 + tooltip），
// 不再内嵌迷你电平条和底部小计时——那是被点名「反馈层次弱」的旧形态。
// hook 由 ChatInput 持有并以 voice prop 传入（录音条与按钮共享同一路采集状态）。
// ============================================================================

import React from 'react';
import { AlertCircle, Loader2, Mic, RotateCcw, X } from 'lucide-react';
import { DEFAULT_SPEECH_INPUT_SETTINGS } from '@shared/contract';
import { WHISPER_DEFAULT_MODEL } from '@shared/constants/voice';
import type { UseVoiceInputReturn } from '../../../../hooks/useVoiceInput';
import { getAudioCaptureStatus, isNativeDesktopAvailable, openNativeDesktopSystemSettings } from '../../../../services/nativeDesktop';
import { useI18n } from '../../../../hooks/useI18n';
import { useAppStore } from '../../../../stores/appStore';
import { classifyVoiceInputError, containsCjk, resolveHostSpeechErrorMessage } from '../../../../utils/voiceInputError';
import { desktopPrepareCanFixLocalTranscription } from '../../settings/sections/audioCaptureReadiness';

export interface VoiceInputButtonProps {
  /** ChatInput 持有的语音输入状态（同一 hook 实例驱动录音条与按钮） */
  voice: UseVoiceInputReturn;
  /** 是否禁用 */
  disabled?: boolean;
}

type DesktopPrepareOffer = 'checking' | 'offered' | 'unavailable';

/**
 * 缺转写程序/默认语音模型时，先问一次桌面采集页会不会给「一键准备」（Intel Mac、已有 Qwen 识别时不给）。
 * 给才把用户指过去；问到之前错误卡只说缺什么、不给下一步，免得先说一句再改口。
 * 查询失败时 getAudioCaptureStatus 返回 null，按「不给」处理，落回语音设置。
 */
function useDesktopPrepareOffer(active: boolean): DesktopPrepareOffer {
  const [offer, setOffer] = React.useState<DesktopPrepareOffer>('checking');
  React.useEffect(() => {
    setOffer('checking');
    if (!active) return;
    let cancelled = false;
    void getAudioCaptureStatus().then((audioStatus) => {
      if (!cancelled) setOffer(desktopPrepareCanFixLocalTranscription(audioStatus) ? 'offered' : 'unavailable');
    });
    return () => { cancelled = true; };
  }, [active]);
  return offer;
}

/**
 * 格式化录音时长
 */
function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return mins > 0 ? `${mins}:${secs.toString().padStart(2, '0')}` : `${secs}s`;
}

function normalizeShortcutPart(part: string): string {
  return part.trim().toLowerCase();
}

function keyMatches(event: KeyboardEvent, key: string): boolean {
  if (key === 'space') return event.code === 'Space';
  if (key.length === 1) return event.key.toLowerCase() === key;
  return event.key.toLowerCase() === key || event.code.toLowerCase() === key;
}

function matchesShortcut(event: KeyboardEvent, shortcut: string): boolean {
  const parts = shortcut.split('+').map(normalizeShortcutPart).filter(Boolean);
  if (parts.length === 0) return false;

  const key = parts.find((part) => !['cmd', 'command', 'ctrl', 'control', 'alt', 'option', 'shift', 'mod'].includes(part));
  if (!key) return false;

  const wantsMod = parts.includes('mod');
  const wantsCmd = wantsMod || parts.includes('cmd') || parts.includes('command');
  const wantsCtrl = wantsMod || parts.includes('ctrl') || parts.includes('control');
  const isMac = navigator.platform.toLowerCase().includes('mac');

  if (wantsMod) {
    if (isMac ? !event.metaKey : !event.ctrlKey) return false;
  } else {
    if (event.metaKey !== wantsCmd) return false;
    if (event.ctrlKey !== wantsCtrl) return false;
  }

  if (event.altKey !== (parts.includes('alt') || parts.includes('option'))) return false;
  if (event.shiftKey !== parts.includes('shift')) return false;
  return keyMatches(event, key);
}

/**
 * 语音输入按钮
 *
 * 点击开始录音，再次点击停止录音并自动转写
 */
export const VoiceInputButton: React.FC<VoiceInputButtonProps> = ({
  voice,
  disabled = false,
}) => {
  const { t, language } = useI18n();
  const v = t.voiceInputButton;
  const openSettingsTab = useAppStore((s) => s.openSettingsTab);
  const setShowDesktopPanel = useAppStore((s) => s.setShowDesktopPanel);
  const {
    status,
    duration,
    isSupported,
    isEnabled,
    settings,
    start,
    toggle,
    retry,
    canRetry,
    clearError,
    error,
    errorCode,
    localFailureCode,
    missingComponent,
    missingCredential,
    hostFailure,
    silenceWarning,
  } = voice;

  const isRecording = status === 'recording';
  const isTranscribing = status === 'transcribing';
  // 错误分类（现象 8）：host 会把 TLS/网络失败也塞进 SPEECH_NO_CHANNEL，
  // 不能按 code 直接给「去设置」。分类细则见 utils/voiceInputError。
  const errorKind = classifyVoiceInputError(errorCode, error, missingComponent, missingCredential, localFailureCode, hostFailure?.reason);
  const browserMicBlocked = errorKind === 'mic-permission' && !isNativeDesktopAvailable();
  const effectiveSettings = settings ?? DEFAULT_SPEECH_INPUT_SETTINGS;
  // 桌面采集页的「一键准备」只会下载默认模型；这次转写用的就是 settings.localModel（hook 原样传给 host）。
  // 用户在设置里选了别的模型又没下载时，指去换模型，否则「去准备」之后还是同一张卡。
  const missingSelectedModel = missingComponent === 'speech-model'
    && (effectiveSettings.localModel || WHISPER_DEFAULT_MODEL.fileName) !== WHISPER_DEFAULT_MODEL.fileName;
  // 缺转写程序或默认模型：只有桌面采集页真给「一键准备」时才指过去，否则落回语音设置改用云端。
  const preparablePart = errorKind === 'local-setup'
    && (missingComponent === 'transcription-program' || (missingComponent === 'speech-model' && !missingSelectedModel));
  const prepareOffer = useDesktopPrepareOffer(status === 'error' && preparablePart);
  const preparableCopy = missingComponent === 'transcription-program'
    ? { lead: v.localMissingProgramLead, prepare: v.localMissingProgram, manual: v.localMissingProgramManual }
    : { lead: v.localMissingModelLead, prepare: v.localMissingModel, manual: v.localMissingModelManual };
  // 本机缺件：host 只给结构化 missingComponent，人话按缺的那一件取 i18n。
  const localSetupError =
    missingComponent === 'ffmpeg'
      ? v.localMissingFfmpeg
      : missingSelectedModel
        ? v.localMissingSelectedModel
        : prepareOffer === 'offered'
          ? preparableCopy.prepare
          : prepareOffer === 'unavailable'
            ? preparableCopy.manual
            : preparableCopy.lead;
  // 主文案只放本地化人话；裸英文技术串只留在 tooltip（title），不占主文案。
  // 英文界面下绝不把未知原始报错里的中文放进错误卡或按钮 title。
  const knownHostError = resolveHostSpeechErrorMessage(errorCode, missingCredential, effectiveSettings.mode, t, hostFailure);
  const safeRawError = error && (language !== 'en' || !containsCjk(error)) ? error : null;
  const configError = knownHostError ?? safeRawError ?? v.genericError;
  const displayError =
    errorKind === 'local-setup'
      ? localSetupError
      : errorKind === 'network'
        ? v.networkError
        : errorKind === 'unknown'
          ? v.genericError
          : browserMicBlocked ? v.browserMicBlocked : configError;
  const openVoiceSettings = { label: v.openVoiceSettingsButton, run: () => { clearError(); openSettingsTab('voiceInput'); } };
  // 错误卡只留一个「去解决」的落点，落到哪由错误分类决定：桌面麦克风权限 → 系统设置，网页按提示授权后重试；
  // 缺所选的非默认模型 → 语音模型设置换模型；缺转写程序/默认语音模型 → 桌面采集页给「一键准备」时去那里，
  // 不给时（或还在问）→ 语音输入设置 / 先不给；缺 ffmpeg（应用内装不了，只能改用云端）和其余配置问题
  // → 语音输入设置；网络/未知 → 重试（默认档，绝不掉进「去配置」）。
  const fixAction: { label: string; run: () => void } | null =
    errorKind === 'mic-permission' && !browserMicBlocked
      ? { label: v.openSettingsButton, run: () => void openNativeDesktopSystemSettings('microphone') }
      : missingSelectedModel
        ? { label: v.changeModelButton, run: () => { clearError(); openSettingsTab('voiceModel'); } }
        : preparablePart
          ? prepareOffer === 'offered'
            ? { label: v.setUpLocalButton, run: () => { clearError(); setShowDesktopPanel(true); } }
            : prepareOffer === 'unavailable' ? openVoiceSettings : null
          : errorKind === 'config' || errorKind === 'local-setup'
            ? openVoiceSettings
            // 非流式且有 pendingAudio 时沿用下方 hook 的 retry（重转同一段音频），
            // 这里不再重复给一个重试按钮。
            : canRetry
              ? null
              : { label: v.retryButton, run: () => { clearError(); start(); } };

  React.useEffect(() => {
    if (!isSupported || !isEnabled) return;
    const shortcut = effectiveSettings.shortcut?.trim();
    if (!shortcut) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || disabled || isTranscribing) return;
      if (!matchesShortcut(event, shortcut)) return;
      event.preventDefault();
      toggle();
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [disabled, effectiveSettings.shortcut, isEnabled, isSupported, isTranscribing, toggle]);

  // 不支持语音输入时不渲染
  if (!isSupported || !isEnabled) {
    return null;
  }

  const getTitle = () => {
    if (error) {
      const detail = browserMicBlocked || errorKind === 'local-setup'
        ? displayError
        : knownHostError ?? safeRawError ?? displayError;
      return `${v.errorTitlePrefix}${detail}`;
    }
    if (isTranscribing) return v.transcribingTitle;
    if (isRecording && silenceWarning) return v.silenceWarningTitle;
    if (isRecording) return `${v.recordingTitlePrefix}${formatDuration(duration)}${v.recordingTitleSuffix}`;
    return v.idleTitle;
  };

  return (
    <div className="relative">
      <button
        type="button"
        onClick={toggle}
        disabled={disabled || isTranscribing}
        title={getTitle()}
        aria-label={isRecording ? v.stopRecordingAria : v.idleTitle}
        className={`relative flex-shrink-0 w-9 h-9 overflow-hidden rounded-xl flex items-center justify-center transition-all duration-300 ${
          isRecording
            ? silenceWarning
              ? 'bg-amber-700 hover:bg-amber-800 text-white shadow-lg shadow-amber-500/25'
              : 'bg-red-500 hover:bg-red-600 text-white shadow-lg shadow-red-500/30'
            : isTranscribing
              ? 'bg-primary-700 text-white'
              : 'text-zinc-500 hover:text-zinc-400 hover:bg-zinc-700'
        } ${(disabled || isTranscribing) ? 'opacity-50 cursor-not-allowed' : ''}`}
      >
        {isTranscribing ? (
          <Loader2 className="w-4 h-4 animate-spin" />
        ) : (
          <Mic
            className={`w-4 h-4 transition-all ${
              isRecording ? 'text-white animate-pulse' : ''
            }`}
          />
        )}
      </button>

      {/* 错误恢复 */}
      {status === 'error' && error && (
        <div className="absolute bottom-11 right-0 z-20 w-72 rounded-lg border border-zinc-700 bg-zinc-900 p-3 shadow-xl shadow-black/30">
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-badge-warning" />
            <div className="min-w-0 flex-1">
              <p className="break-words text-xs leading-5 text-zinc-200">{displayError}</p>
              <p className="mt-1 text-2xs text-zinc-500">
                {effectiveSettings.mode === 'stream'
                  ? v.modeStream
                  : effectiveSettings.mode === 'local-first'
                    ? v.modeLocalFirst
                    : effectiveSettings.mode === 'local-only'
                      ? v.modeLocalOnly
                      : v.modeCloudOnly}
                {' · '}
                {effectiveSettings.language === 'auto' ? v.autoLanguage : effectiveSettings.language}
              </p>
            </div>
          </div>
          <div className="mt-3 flex items-center justify-end gap-2">
            {fixAction && (
              <button
                type="button"
                onClick={fixAction.run}
                className="inline-flex h-7 items-center rounded-md bg-zinc-800 px-2 text-xs text-zinc-200 hover:bg-zinc-700"
              >
                {fixAction.label}
              </button>
            )}
            {canRetry && (
              <button
                type="button"
                onClick={retry}
                className="inline-flex h-7 items-center gap-1 rounded-md bg-zinc-800 px-2 text-xs text-zinc-200 hover:bg-zinc-700"
              >
                <RotateCcw className="h-3 w-3" />
                {v.retryButton}
              </button>
            )}
            <button
              type="button"
              onClick={clearError}
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
            >
              <X className="h-3 w-3" />
              {v.closeButton}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default VoiceInputButton;
