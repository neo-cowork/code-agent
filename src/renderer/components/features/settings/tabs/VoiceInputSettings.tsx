// ============================================================================
// VoiceInputSettings - composer voice input settings
// ============================================================================

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AudioLines, Check, Cloud, Cpu, KeyRound, Mic, RotateCcw, SlidersHorizontal, Trash2, Wand2 } from 'lucide-react';
import { IPC_CHANNELS, IPC_DOMAINS } from '@shared/ipc';
import type {
  AppSettings,
  ModelProviderSettings,
  SpeechInputSettings,
  SpeechRetainedAudioClearResult,
  SpeechTranscriptionMode,
} from '@shared/contract';
import type { BundledHostCapabilityReadiness } from '@shared/contract/bundledHostCapability';
import { DEFAULT_SPEECH_INPUT_SETTINGS, VOICE_INPUT_SETTINGS_UPDATED_EVENT } from '@shared/contract';
import { VOICE_VOCABULARY_MAX_ENTRIES, VOICE_VOCABULARY_MAX_TERM_LENGTH } from '@shared/constants/voice';
import ipcService from '../../../../services/ipcService';
import { createLogger } from '../../../../utils/logger';
import { useI18n } from '../../../../hooks/useI18n';
import { toast, useToastStore } from '../../../../hooks/useToast';
import { useAppStore } from '../../../../stores/appStore';
import { Toggle } from '../../../primitives/Toggle';
import { Button, Input } from '../../../primitives';
import { ConfirmDialog } from '../../../composites/ConfirmDialog';

const logger = createLogger('VoiceInputSettings');

/** 与 VoiceApiKeyConfig / JevKeyConfig 同一打码规则：前 8 位 + `...`。只用于本次刚保存的 key。 */
const maskApiKey = (key: string) => (key.length > 8 ? `${key.substring(0, 8)}...` : key);
/** host 不回传 key，只回 apiKeySource；重新进页时已保存态显示固定掩码。 */
const SAVED_KEY_MASK = '••••••••';

/**
 * 「说完再转写」读的就是 groq 这一格（speechTranscriptionService → getApiKey('groq')）。
 * 空串 = 删除已保存的 key（ConfigService.updateSettings 的显式空串分支）。
 */
function groqKeyUpdate(apiKey: string) {
  return { models: { providers: { groq: { apiKey } } } };
}

// 通知在切换设置页后仍可见，按 id 只替换上一条 Groq 密钥操作确认。
let lastGroqConfirmationId: string | undefined;

function showGroqConfirmation(message: string) {
  if (lastGroqConfirmationId) useToastStore.getState().removeToast(lastGroqConfirmationId);
  lastGroqConfirmationId = toast.success(message);
}

const MODE_OPTIONS: Array<{
  id: SpeechTranscriptionMode;
  icon: React.ReactNode;
}> = [
  // 排序 = 推荐顺序：云端自备 key 在前（识别率是这个功能的命根子），
  // 本地两档排后面，分别显示本机识别状态
  // （产品负责人 2026-07-27 拍板）。
  {
    id: 'stream',
    icon: <AudioLines className="h-4 w-4" />,
  },
  {
    id: 'cloud-only',
    icon: <Cloud className="h-4 w-4" />,
  },
  {
    id: 'local-first',
    icon: <Cpu className="h-4 w-4" />,
  },
  {
    id: 'local-only',
    icon: <Mic className="h-4 w-4" />,
  },
];

const LANGUAGE_OPTION_IDS = ['auto', 'zh', 'en', 'ja', 'ko', 'es', 'fr'] as const;

function mergeSpeechSettings(value?: Partial<SpeechInputSettings>): SpeechInputSettings {
  return {
    ...DEFAULT_SPEECH_INPUT_SETTINGS,
    ...(value ?? {}),
  };
}

/** 前端清洗规则与 Host `getVoiceVocabulary` 严格一致：trim、去空、稳定去重、超长丢弃、最多 100 条。 */
export function cleanVocabularyInput(raw: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const line of raw.split('\n')) {
    const term = line.trim();
    if (!term || term.length > VOICE_VOCABULARY_MAX_TERM_LENGTH || seen.has(term)) continue;
    seen.add(term);
    result.push(term);
    if (result.length >= VOICE_VOCABULARY_MAX_ENTRIES) break;
  }
  return result;
}

export const VoiceInputSettings: React.FC = () => {
  const { t } = useI18n();
  const voiceText = t.settings.voiceInput;
  const groqText = voiceText.groqKey;
  const providerName = t.settings.model.providers.qwen.name;
  const openModelSettings = useAppStore((state) => state.openModelSettings);
  const [settings, setSettings] = useState<SpeechInputSettings>(DEFAULT_SPEECH_INPUT_SETTINGS);
  const [saving, setSaving] = useState(false);
  const [clearingAudio, setClearingAudio] = useState(false);
  const [clearAudioMessage, setClearAudioMessage] = useState<string | null>(null);
  const [vocabularyText, setVocabularyText] = useState('');
  const [localReadiness, setLocalReadiness] = useState<BundledHostCapabilityReadiness['status'] | null>();
  const readinessRequest = useRef<Promise<BundledHostCapabilityReadiness['status'] | null> | null>(null);
  // Groq 密钥行：已保存与否只认 host 回的 apiKeySource（'environment' / 'account' 不算已保存，照常给输入框）。
  const [groqKeySource, setGroqKeySource] = useState<ModelProviderSettings['apiKeySource']>();
  const [groqDraft, setGroqDraft] = useState('');
  const [groqEditing, setGroqEditing] = useState(false);
  const [groqBusy, setGroqBusy] = useState(false);
  const [groqMasked, setGroqMasked] = useState<string | null>(null);
  const [groqRemovePending, setGroqRemovePending] = useState(false);
  const [groqFocusRequest, setGroqFocusRequest] = useState(0);
  const groqRowRef = useRef<HTMLDivElement>(null);
  const groqInputRef = useRef<HTMLInputElement>(null);
  const groqSaved = groqKeySource === 'saved';
  const showGroqInput = !groqSaved || groqEditing;

  const vocabularyCount = useMemo(() => cleanVocabularyInput(vocabularyText).length, [vocabularyText]);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const appSettings = await ipcService.invokeDomain<AppSettings>(IPC_DOMAINS.SETTINGS, 'get');
        if (!cancelled) {
          setSettings(mergeSpeechSettings(appSettings.speech));
          const cleaned = cleanVocabularyInput((appSettings.voice?.vocabulary ?? []).join('\n'));
          setVocabularyText(cleaned.join('\n'));
          setGroqKeySource(appSettings.models?.providers?.groq?.apiKeySource);
        }
      } catch (error) {
        logger.error(voiceText.loadSettingsFailedLog, error);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [voiceText.loadSettingsFailedLog]);

  // 输入框要等「已保存 → 编辑」这次渲染挂上去才能聚焦，所以聚焦放在渲染之后。
  useEffect(() => {
    if (groqFocusRequest > 0) groqInputRef.current?.focus({ preventScroll: true });
  }, [groqFocusRequest]);

  useEffect(() => {
    let cancelled = false;
    // Reuse the in-flight request when Strict Mode replays this effect.
    readinessRequest.current ??= Promise.resolve()
      .then(() => ipcService.invoke(IPC_CHANNELS.CAPABILITY_STATE_READINESS, 'builtin.voice-input'))
      .then((result) => result?.status ?? null, () => null);
    void readinessRequest.current.then((status) => {
      if (!cancelled) setLocalReadiness(status);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const persist = async (patch: Partial<SpeechInputSettings>) => {
    const next = mergeSpeechSettings({ ...settings, ...patch });
    setSettings(next);
    setSaving(true);
    try {
      await ipcService.invokeDomain(IPC_DOMAINS.SETTINGS, 'set', {
        speech: next,
      } as Partial<AppSettings>);
      window.dispatchEvent(new CustomEvent(VOICE_INPUT_SETTINGS_UPDATED_EVENT, { detail: next }));
    } catch (error) {
      logger.error(voiceText.saveSettingsFailedLog, error);
    } finally {
      setSaving(false);
    }
  };

  const saveVocabulary = async (cleaned: string[]) => {
    try {
      await ipcService.invokeDomain(IPC_DOMAINS.SETTINGS, 'set', {
        voice: { vocabulary: cleaned },
      } as Partial<AppSettings>);
    } catch (error) {
      logger.error(voiceText.saveSettingsFailedLog, error);
    }
  };

  const normalizeVocabularyText = () => {
    const cleaned = cleanVocabularyInput(vocabularyText);
    const normalized = cleaned.join('\n');
    if (normalized !== vocabularyText) setVocabularyText(normalized);
    void saveVocabulary(cleaned);
  };

  const clearRetainedAudio = async () => {
    setClearingAudio(true);
    setClearAudioMessage(null);
    try {
      const result = await ipcService.unsafeInvoke<SpeechRetainedAudioClearResult>('speech:clear-retained-audio');
      setClearAudioMessage(`${voiceText.clearAudioSuccessPrefix}${result?.deletedFiles ?? 0}${voiceText.clearAudioSuccessSuffix}`);
    } catch (error) {
      logger.error(voiceText.clearAudioFailedLog, error);
      setClearAudioMessage(voiceText.clearAudioFailed);
    } finally {
      setClearingAudio(false);
    }
  };

  const refreshGroqKeySource = async () => {
    try {
      const appSettings = await ipcService.invokeDomain<AppSettings>(IPC_DOMAINS.SETTINGS, 'get');
      setGroqKeySource(appSettings.models?.providers?.groq?.apiKeySource);
    } catch (error) {
      logger.error(voiceText.loadSettingsFailedLog, error);
    }
  };

  const editGroqKey = () => {
    setGroqEditing(true);
    setGroqFocusRequest((count) => count + 1);
  };

  const jumpToGroqKey = () => {
    groqRowRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    editGroqKey();
  };

  const cancelGroqEdit = () => {
    setGroqEditing(false);
    setGroqDraft('');
  };

  const saveGroqKey = async () => {
    const draft = groqDraft.trim();
    if (!draft) return;
    setGroqBusy(true);
    try {
      await ipcService.invokeDomain(IPC_DOMAINS.SETTINGS, 'set', groqKeyUpdate(draft));
      setGroqMasked(maskApiKey(draft));
      setGroqDraft('');
      setGroqEditing(false);
      showGroqConfirmation(groqText.savedToast);
      await refreshGroqKeySource();
    } catch (error) {
      logger.error(voiceText.saveSettingsFailedLog, error);
      toast.error(groqText.saveFailed);
    } finally {
      setGroqBusy(false);
    }
  };

  const removeGroqKey = async () => {
    setGroqRemovePending(false);
    setGroqBusy(true);
    try {
      await ipcService.invokeDomain(IPC_DOMAINS.SETTINGS, 'set', groqKeyUpdate(''));
      setGroqMasked(null);
      setGroqDraft('');
      setGroqEditing(false);
      showGroqConfirmation(groqText.removedToast);
      await refreshGroqKeySource();
    } catch (error) {
      logger.error(voiceText.saveSettingsFailedLog, error);
      toast.error(groqText.removeFailed);
    } finally {
      setGroqBusy(false);
    }
  };

  // 本地模型 / 线程数仅本地档（local-first / local-only）有意义，非本地档置灰
  const isLocalMode = settings.mode === 'local-first' || settings.mode === 'local-only';
  const localStatus = localReadiness === 'ready' ? voiceText.localReady
    : localReadiness === null ? voiceText.localCheckUnavailable
    : undefined;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="pr-4">
          <h3 className="mb-1 text-sm font-medium text-zinc-200">{voiceText.enableTitle}</h3>
          <p className="text-xs text-zinc-500">{voiceText.enableDescription}</p>
        </div>
        <Toggle
          size="md"
          checked={settings.enabled}
          onChange={(next) => persist({ enabled: next })}
          aria-label={voiceText.enableTitle}
        />
      </div>

      <div className="border-t border-zinc-700 pt-4">
        <h3 className="mb-3 text-sm font-medium text-zinc-200">{voiceText.modeTitle}</h3>
        <div className="grid grid-cols-2 gap-3">
          {MODE_OPTIONS.map((option) => {
            const active = settings.mode === option.id;
            const optionText = voiceText.modes[option.id];
            let status: string | undefined;
            if (localReadiness !== undefined) {
              if (option.id === 'local-first') status = localStatus ?? voiceText.localFirstNotReady;
              if (option.id === 'local-only') status = localStatus ?? voiceText.localOnlyNotReady;
            }
            // 卡内的「去填密钥」按钮：放在选模式的 button 外面，点它不切换模式
            const keyAction = option.id === 'stream'
              ? { label: voiceText.fillProviderKey.replace('{provider}', providerName), onClick: () => openModelSettings('qwen') }
              : option.id === 'cloud-only' && !groqSaved
                ? { label: voiceText.fillGroqKey, onClick: jumpToGroqKey }
                : null;
            return (
              <div
                key={option.id}
                className={`relative flex flex-col rounded-lg border transition-colors ${
                  active
                    ? 'border-zinc-500 bg-zinc-800/60 ring-1 ring-white/10'
                    : 'border-zinc-700 hover:border-zinc-600 hover:bg-zinc-800'
                }`}
              >
                <button
                  type="button"
                  aria-pressed={active}
                  onClick={() => persist({ mode: option.id })}
                  className="flex flex-1 flex-col rounded-lg p-3 text-left"
                >
                  <span className="mb-2 flex items-center gap-2 pr-5 text-sm font-medium leading-5 text-zinc-300">
                    {option.icon}
                    {optionText.label}
                  </span>
                  <span className="text-xs leading-5 text-zinc-400">
                    {optionText.description.replace('{provider}', providerName)}
                  </span>
                  {status && <span className="mt-2 text-xs leading-5 text-zinc-300">{status}</span>}
                  {active && (
                    <span className="absolute right-2 top-2 flex h-5 w-5 items-center justify-center rounded-full bg-zinc-200">
                      <Check className="h-3 w-3 text-zinc-950" />
                    </span>
                  )}
                </button>
                {keyAction && (
                  <div className="px-3 pb-3">
                    <Button
                      variant="secondary"
                      size="sm"
                      className="h-auto max-w-full whitespace-normal py-1.5 text-left"
                      onClick={keyAction.onClick}
                    >
                      {keyAction.label}
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Groq 密钥行（「说完再转写」用）：没保存 = 输入框 + 保存；已保存 = 掩码 + 更换 + 移除（先确认） */}
        <div ref={groqRowRef} className="mt-4 rounded-lg border border-zinc-700 p-3" data-testid="voice-groq-key-row">
          <h4 className="mb-1 text-sm font-medium text-zinc-200">{groqText.title}</h4>
          <p className="mb-3 text-xs text-zinc-500">{groqText.help}</p>
          {showGroqInput ? (
            <div className="flex items-center gap-2">
              <div className="w-72 max-w-full">
                <Input
                  ref={groqInputRef}
                  type="password"
                  inputSize="sm"
                  autoComplete="off"
                  value={groqDraft}
                  onChange={(event) => setGroqDraft(event.target.value)}
                  placeholder={groqText.placeholder}
                  aria-label={groqText.title}
                  data-testid="voice-groq-key-input"
                />
              </div>
              <Button
                variant="primary"
                size="sm"
                loading={groqBusy}
                disabled={!groqDraft.trim()}
                onClick={() => void saveGroqKey()}
              >
                {groqText.save}
              </Button>
              {groqSaved && (
                <Button variant="ghost" size="sm" disabled={groqBusy} onClick={cancelGroqEdit}>
                  {t.common.cancel}
                </Button>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-2 text-xs text-zinc-400">
              <KeyRound className="h-3.5 w-3.5 text-zinc-500" />
              <span className="font-mono" data-testid="voice-groq-key-masked">{groqMasked ?? SAVED_KEY_MASK}</span>
              <span>{groqText.saved}</span>
              <Button variant="ghost" size="sm" disabled={groqBusy} onClick={editGroqKey}>
                {groqText.replace}
              </Button>
              <Button variant="ghost" size="sm" disabled={groqBusy} onClick={() => setGroqRemovePending(true)}>
                {groqText.remove}
              </Button>
            </div>
          )}
        </div>
        <ConfirmDialog
          isOpen={groqRemovePending}
          title={groqText.removeTitle}
          message={groqText.removeMessage}
          variant="danger"
          confirmText={groqText.remove}
          cancelText={t.common.cancel}
          onConfirm={() => void removeGroqKey()}
          onCancel={() => setGroqRemovePending(false)}
        />
      </div>

      {/* 识别组：语言（本地模型已搬「模型与能力」组的「语音模型」tab，T1） */}
      <div className="border-t border-zinc-700 pt-4">
        <h3 className="mb-3 text-sm font-medium text-zinc-200">{voiceText.groupRecognition}</h3>
        <label className="block space-y-2">
          <span className="text-sm font-medium text-zinc-200">{voiceText.languageLabel}</span>
          <select
            value={settings.language}
            onChange={(event) => persist({ language: event.target.value })}
            className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-200 outline-none focus:border-accent-accessible"
          >
            {LANGUAGE_OPTION_IDS.map((id) => (
              <option key={id} value={id}>{voiceText.languages[id]}</option>
            ))}
          </select>
        </label>
      </div>

      {/* 性能组：线程数（仅本地档）+ 最长录音 */}
      <div className="border-t border-zinc-700 pt-4">
        <h3 className="mb-3 text-sm font-medium text-zinc-200">{voiceText.groupPerformance}</h3>
        <div className="grid grid-cols-2 gap-4">
          <label className={`space-y-2${isLocalMode ? '' : ' opacity-50'}`}>
            <span className="text-sm font-medium text-zinc-200">{voiceText.threadsLabel}</span>
            <div className="flex items-center gap-3">
              <input
                type="range"
                min={1}
                max={16}
                value={settings.threads}
                onChange={(event) => persist({ threads: Number(event.target.value) })}
                disabled={!isLocalMode}
                className="min-w-0 flex-1 disabled:cursor-not-allowed"
              />
              <span className="w-8 rounded bg-zinc-800 px-2 py-1 text-center text-xs text-zinc-300">
                {settings.threads}
              </span>
            </div>
          </label>

          <label className="space-y-2">
            <span className="text-sm font-medium text-zinc-200">{voiceText.maxDurationLabel}</span>
            <div className="flex items-center gap-3">
              <input
                type="range"
                min={15}
                max={300}
                step={15}
                value={settings.maxDurationSeconds}
                onChange={(event) => persist({ maxDurationSeconds: Number(event.target.value) })}
                className="min-w-0 flex-1"
              />
              <span className="w-14 rounded bg-zinc-800 px-2 py-1 text-center text-xs text-zinc-300">
                {settings.maxDurationSeconds}s
              </span>
            </div>
          </label>
        </div>
      </div>

      {/* 录音组：快捷键 + 失败后保留重试（开关）+ 清理失败录音（动作，点了真删文件） */}
      <div className="border-t border-zinc-700 pt-4">
        <h3 className="mb-3 text-sm font-medium text-zinc-200">{voiceText.groupRecording}</h3>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-4">
            <label className="space-y-2">
              <span className="text-sm font-medium text-zinc-200">{voiceText.shortcutLabel}</span>
              <input
                value={settings.shortcut || ''}
                onChange={(event) => persist({ shortcut: event.target.value.trim() })}
                placeholder="Mod+Shift+V"
                className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-200 outline-none placeholder:text-zinc-600 focus:border-accent-accessible"
              />
            </label>
          </div>

          <button
            type="button"
            onClick={() => persist({ preserveAudioOnFailure: !settings.preserveAudioOnFailure })}
            className={`flex w-full items-center gap-3 rounded-lg border p-3 text-left transition-all ${
              settings.preserveAudioOnFailure
                ? 'border-zinc-500 bg-zinc-800/60'
                : 'border-zinc-700 hover:border-zinc-600 hover:bg-zinc-800'
            }`}
          >
            <RotateCcw className="h-4 w-4 shrink-0 text-zinc-400" />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium text-zinc-200">{voiceText.preserveAudioTitle}</div>
              <div className="mt-1 text-xs text-zinc-500">{voiceText.preserveAudioDescription}</div>
            </div>
            {settings.preserveAudioOnFailure && <Check className="h-4 w-4 text-zinc-200" />}
          </button>

          <div className="flex items-center gap-3">
            {/* 图标必须自带尺寸：Button 只给外层 span 加尺寸类，不约束里面的 svg，
                lucide 不给 className 就按默认 24px 画，会溢出来压在文字上。 */}
            <Button
              variant="secondary"
              size="sm"
              leftIcon={<Trash2 className="h-3.5 w-3.5" />}
              loading={clearingAudio}
              onClick={() => void clearRetainedAudio()}
            >
              {voiceText.clearAudioTitle}
            </Button>
            <span className="text-xs text-zinc-500">
              {clearAudioMessage || voiceText.clearAudioDescription}
            </span>
          </div>
        </div>
      </div>

      {/* 转写后处理组 */}
      <div className="border-t border-zinc-700 pt-4">
        <h3 className="mb-3 text-sm font-medium text-zinc-200">{voiceText.groupPostProcessing}</h3>
        <button
          type="button"
          onClick={() => persist({ postProcessingEnabled: !settings.postProcessingEnabled })}
          className={`flex w-full items-center gap-3 rounded-lg border p-3 text-left transition-all ${
            settings.postProcessingEnabled
              ? 'border-zinc-500 bg-zinc-800/60'
              : 'border-zinc-700 hover:border-zinc-600 hover:bg-zinc-800'
          }`}
        >
          <Wand2 className="h-4 w-4 shrink-0 text-zinc-400" />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium text-zinc-200">{voiceText.postProcessingTitle}</div>
            <div className="mt-1 text-xs text-zinc-500">{voiceText.postProcessingDescription}</div>
          </div>
          {settings.postProcessingEnabled && <Check className="h-4 w-4 text-zinc-200" />}
        </button>
      </div>

      {/* 口述词表：本地清洗后保存，按 Host 相同规则过滤 */}
      <div className="border-t border-zinc-700 pt-4" data-testid="voice-vocabulary-section">
        <h3 className="mb-1 text-sm font-medium text-zinc-200">{voiceText.vocabularyTitle}</h3>
        <p className="mb-3 text-xs text-zinc-500">{voiceText.vocabularyDescription}</p>
        <textarea
          data-testid="voice-vocabulary"
          value={vocabularyText}
          onChange={(event) => setVocabularyText(event.target.value)}
          onBlur={normalizeVocabularyText}
          placeholder={voiceText.vocabularyPlaceholder}
          rows={6}
          className="w-full resize-y rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-200 outline-none placeholder:text-zinc-600 focus:border-accent-accessible"
        />
        <p className="mt-2 text-xs text-zinc-500" data-testid="voice-vocabulary-count">
          {voiceText.vocabularyCount.replace('{count}', String(vocabularyCount))}
        </p>
      </div>

      <div className="flex items-center gap-2 border-t border-zinc-700 pt-4 text-xs text-zinc-500">
        <SlidersHorizontal className="h-3.5 w-3.5" />
        <span>{saving ? voiceText.saving : voiceText.effectiveNextRecording}</span>
      </div>
    </div>
  );
};

export default VoiceInputSettings;
