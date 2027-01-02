import { getProviderDisplayName } from '../../i18n/settingsVocabulary';
import { createLogger } from '../../utils/logger';

const logger = createLogger('ModelOnboarding');
// ============================================================================
// ModelOnboardingModal —— 首次启动模型配置向导（连接来源 → 默认模型 两步，
// 其后紧跟「连上你平时用的工具」连接器步与「随时开口」绑键卡：这两个后置卡
// 都不塞进 ONBOARDING_STEPS，避免改漏斗契约）。
//
// P3 品牌升级「抵达新栖地」欢迎时刻（拍板 2026-08-02）：欢迎内容不独立成步，
// 而是作为首步（step === 'source'）页面的上半区同屏渲染——侵入最小，不增加
// 强制步骤、不改后续步骤；进入默认模型步即自然消失，配置完成后由既有
// onboarding 触发条件保证不再出现。星球复用品牌件 PlanetSphere（地球，
// 慢转 26s/周，静态 fx），reduced-motion 由组件内建停转。
// ============================================================================

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  KeyRound,
  Loader2,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import type {
  AppSettings,
  ModelConfig,
  ModelProvider,
  ModelProviderProtocol,
} from '@shared/contract';
import type {
  AgentEngineModelCatalog,
  AgentEngineModelCatalogResult,
  AgentEngineSourceDescriptor,
  ExternalAgentEngineKind,
} from '@shared/contract/agentEngine';
import { IPC_DOMAINS } from '@shared/ipc';
import { getProviderInfo } from '@shared/constants';
import { Button, Input, Modal } from '../primitives';
import { PlanetSphere } from '../brand/PlanetSphere';
import { NeoBrandMark } from '../features/sidebar/NeoBrandMark';
import ipcService from '../../services/ipcService';
import { useI18n } from '../../hooks/useI18n';
import { interpolate } from '../../i18n/interpolate';
import type { Translations } from '../../i18n/zh';
import { getEngineRecommendation } from '../../utils/engineManifestCopy';
import { useAppStore } from '../../stores/appStore';
import { useSessionStore } from '../../stores/sessionStore';
import { useBundledCapabilityStore } from '../../stores/bundledCapabilityStore';
import {
  buildOnboardingModelSelection,
  getOnboardingApiCompatibilityOptions,
  getOnboardingProviderCards,
  getOnboardingRelayCard,
  ONBOARDING_STEPS,
  selectOnboardingDefaultModel,
  type OnboardingDiscoveredModel,
  type OnboardingRoute,
  type OnboardingStep,
  type OnboardingTranslations,
} from './modelOnboarding';
import { buildDefaultModelSettingsUpdate } from '../features/settings/tabs/ModelSettings.helpers';
import { VoiceHotkeyOnboardingStep } from './VoiceHotkeyOnboardingStep';
import { ConnectorsOnboardingStep } from './ConnectorsOnboardingStep';

type ModalStep = OnboardingStep | 'connectors' | 'voiceHotkey';

interface ProviderTestResult {
  success: boolean;
  latencyMs: number;
  error?: {
    code: string;
    message: string;
    suggestion?: string;
  };
}

interface DiscoverModelsResult {
  success: boolean;
  models: OnboardingDiscoveredModel[];
  latencyMs: number;
  error?: ProviderTestResult['error'];
}

export interface ModelOnboardingModalProps {
  onComplete: (config: ModelConfig) => void;
  onSkip?: () => void;
}

type StepStatus = 'idle' | 'probing' | 'saving' | 'error';

function formatProviderError(result: ProviderTestResult, fallback: string) {
  const { error } = result;
  if (!error || (!error.message?.trim() && !error.suggestion?.trim())) return fallback;
  return error;
}

function EngineIcon({ source }: { source: AgentEngineSourceDescriptor }) {
  return (
    <span className="grid h-8 w-8 shrink-0 place-items-center overflow-hidden" data-engine-icon-slot>
      {source.iconAsset ? (
        <img src={source.iconAsset} alt="" className="h-8 w-8 object-contain" />
      ) : (
        <Terminal className="h-8 w-8 text-zinc-300" aria-hidden="true" />
      )}
    </span>
  );
}

function getOnboardingEngineStatus(
  source: AgentEngineSourceDescriptor,
  text: OnboardingTranslations,
  engineCopy: Translations['engineManifest'],
): {
  detail: string;
  badge: string;
} {
  const s = text.engineStatus;
  if (source.selectable) {
    return {
      detail: interpolate(s.selectableDetail, {
        version: source.version || s.detectedFallbackVersion,
      }),
      badge: s.badgeAvailable,
    };
  }
  if (source.detected) {
    // 找到了客户端但探测没跑通：这是「此刻问不出来」，不是「你没装」也不是「你没登录」。
    // 说成后两者会让用户去装一个已经装好的东西、或去登一个已经登好的账号。
    if (source.probeError) {
      return { detail: s.probeErrorDetail, badge: s.badgeRetryLater };
    }
    if (source.evidence !== 'production') {
      if (source.authState === 'needs_login') {
        return {
          detail: s.cliNeedsLoginUnverifiedDetail,
          badge: s.badgeComingSoon,
        };
      }
      return {
        detail: source.evidence === 'local_spike'
          ? s.localSpikeDetectedDetail
          : s.unverifiedDetectedDetail,
        badge: s.badgeComingSoon,
      };
    }
    if (source.authState === 'needs_login') {
      return { detail: s.clientNeedsLoginDetail, badge: s.badgeNeedsLogin };
    }
    return { detail: s.authUnconfirmedDetail, badge: s.badgePendingVerification };
  }
  if (source.evidence === 'production') {
    return { detail: s.notInstalledDetail, badge: s.badgeNotInstalled };
  }
  if (source.evidence === 'local_spike') {
    return { detail: s.localSpikeNotInstalledDetail, badge: s.badgeComingSoon };
  }
  const recommendations: Record<string, { label: string; reason: string } | undefined> = s.recommendations;
  const recommendation = recommendations[source.manifestId] ?? getEngineRecommendation(source, engineCopy);
  return {
    detail: recommendation?.reason || s.noEvidenceDetail,
    badge: recommendation?.label || s.badgeRecommendedInstall,
  };
}

function OnboardingEngineCard({
  source,
  text,
  onSelect,
}: {
  source: AgentEngineSourceDescriptor;
  text: OnboardingTranslations;
  onSelect: (source: AgentEngineSourceDescriptor) => void;
}) {
  const { t } = useI18n();
  const status = getOnboardingEngineStatus(source, text, t.engineManifest);
  const content = (
    <>
      <EngineIcon source={source} />
      <span className="min-w-0 self-center">
        <strong className="block truncate text-sm text-zinc-100">{source.label}</strong>
        <span className="block truncate text-xs text-zinc-500">{status.detail}</span>
      </span>
      <span className={source.selectable ? 'text-[11px] text-badge-success' : 'text-[11px] text-zinc-500'}>
        {status.badge}
      </span>
    </>
  );
  const className = source.selectable
    ? 'grid grid-cols-[32px_minmax(0,1fr)_auto] items-center gap-3 rounded-lg border border-zinc-800 bg-zinc-950/30 p-3 text-left transition hover:border-badge-info/60 hover:bg-blue-500/10'
    : 'grid grid-cols-[32px_minmax(0,1fr)_auto] items-center gap-3 rounded-lg border border-zinc-800 bg-zinc-950/20 p-3 opacity-75';

  return source.selectable ? (
    <button
      type="button"
      onClick={() => onSelect(source)}
      data-onboarding-engine={source.manifestId}
      className={className}
    >
      {content}
    </button>
  ) : (
    <div
      data-onboarding-engine-status={source.manifestId}
      data-onboarding-recommendation={!source.detected ? source.manifestId : undefined}
      className={className}
    >
      {content}
    </div>
  );
}

function sourceModels(
  source: AgentEngineSourceDescriptor | null,
  catalog: AgentEngineModelCatalog | null,
): OnboardingDiscoveredModel[] {
  if (!source?.kind || source.kind === 'native' || source.modelSelection !== 'runtime_catalog') return [];
  return (catalog?.engines.find((entry) => entry.kind === source.kind)?.models ?? [])
    .filter((model) => !model.disabledReason)
    .map((model) => ({
      id: model.id,
      label: model.label,
      capabilities: model.capabilities,
    }));
}

export const ModelOnboardingModal: React.FC<ModelOnboardingModalProps> = ({ onComplete, onSkip }) => {
  const { t, language } = useI18n();
  const text = t.onboarding;
  const cards = useMemo(() => getOnboardingProviderCards(text).map((card) => ({
    ...card, name: getProviderDisplayName(card.id, undefined, card.name, language),
  })), [text, language]);
  const compatibilityOptions = useMemo(() => getOnboardingApiCompatibilityOptions(text), [text]);
  const relayCard = useMemo(() => getOnboardingRelayCard(text), [text]);
  const [step, setStep] = useState<ModalStep>('source');
  const voiceLiveInstalled = useBundledCapabilityStore(
    (state) => state.installed['builtin.voice-live'],
  );
  const [route, setRoute] = useState<OnboardingRoute>('subscription');
  const [engineSources, setEngineSources] = useState<AgentEngineSourceDescriptor[] | null>(null);
  const [engineCatalog, setEngineCatalog] = useState<AgentEngineModelCatalog | null>(null);
  const [selectedSource, setSelectedSource] = useState<AgentEngineSourceDescriptor | null>(null);
  const [selectedProvider, setSelectedProvider] = useState<ModelProvider>('deepseek');
  const [customProtocol, setCustomProtocol] = useState<ModelProviderProtocol>('openai');
  const [apiKey, setApiKey] = useState('');
  const [customBaseUrl, setCustomBaseUrl] = useState('');
  const [discoveredModels, setDiscoveredModels] = useState<OnboardingDiscoveredModel[]>([]);
  const [selectedModel, setSelectedModel] = useState('');
  const [status, setStatus] = useState<StepStatus>('idle');
  const [message, setMessage] = useState<string | NonNullable<ProviderTestResult['error']>>('');
  const serviceDetails = useRef<HTMLDetailsElement>(null);
  // 连接器步点「去连接」只记意图；深链推迟到 onComplete 之后发（返工 10-12）
  const [pendingConnectorId, setPendingConnectorId] = useState<string | null>(null);
  const currentModelConfig = useAppStore((state) => state.modelConfig);
  const appWorkingDirectory = useAppStore((state) => state.workingDirectory);
  const openCapabilitySettingsTarget = useAppStore((state) => state.openCapabilitySettingsTarget);
  const currentSessionId = useSessionStore((state) => state.currentSessionId);
  const currentSession = useSessionStore((state) =>
    state.currentSessionId
      ? state.sessions.find((session) => session.id === state.currentSessionId) ?? null
      : null
  );
  const updateSessionEngine = useSessionStore((state) => state.updateSessionEngine);
  const finishingRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      ipcService.invokeDomain<AgentEngineSourceDescriptor[]>(IPC_DOMAINS.AGENT_ENGINE, 'listSources'),
      ipcService.invokeDomain<AgentEngineModelCatalogResult>(IPC_DOMAINS.AGENT_ENGINE, 'listModels'),
    ]).then(([sources, catalog]) => {
      if (cancelled) return;
      setEngineSources(Array.isArray(sources) ? sources : []);
      setEngineCatalog(catalog?.catalog ?? null);
    }).catch((error: unknown) => {
      if (cancelled) return;
      setEngineSources([]);
      setMessage(error instanceof Error ? error.message : text.probeLocalClientsFailed);
    });
    return () => {
      cancelled = true;
    };
  }, [text.probeLocalClientsFailed]);

  const selectedCompatibility = compatibilityOptions.find(
    (option) => option.protocol === customProtocol,
  );
  const selectedCard = selectedProvider === 'custom'
    ? {
        ...relayCard,
        name: getProviderDisplayName('custom', undefined, selectedCompatibility?.label || relayCard.name, language),
        description: selectedCompatibility?.description || relayCard.description,
      }
    : cards.find((card) => card.id === selectedProvider);
  const isCustom = selectedProvider === 'custom';
  const endpoint = isCustom
    ? customBaseUrl.trim().replace(/\/+$/, '')
    : getProviderInfo(selectedProvider)?.endpoint || '';
  const officialClientSources = (engineSources ?? [])
    .filter((source) => source.credentialOwner === 'official_client');
  const detectedClientSources = officialClientSources.filter((source) => source.detected);
  const installClientSources = officialClientSources.filter((source) => !source.detected);
  const subscriptionModels = sourceModels(selectedSource, engineCatalog);
  const visibleModels = route === 'subscription' ? subscriptionModels : discoveredModels;
  const isBusy = status === 'probing' || status === 'saving';

  const serviceGuide: Record<string, string> = text.serviceGuide;
  const compactWelcome = route === 'api';
  const chooseCustom = (protocol: ModelProviderProtocol) => {
    setSelectedProvider('custom');
    setCustomProtocol(protocol);
    setStatus('idle');
    setMessage('');
  };

  const chooseSubscriptionSource = (source: AgentEngineSourceDescriptor) => {
    if (!source.selectable || !source.kind) return;
    const models = sourceModels(source, engineCatalog);
    setSelectedSource(source);
    setSelectedModel(
      source.modelSelection === 'runtime_catalog'
        ? engineCatalog?.engines.find((entry) => entry.kind === source.kind)?.defaultModel || models[0]?.id || ''
        : '',
    );
    setMessage('');
    setStep('model');
  };

  const probeApiSource = async () => {
    const trimmedKey = apiKey.trim();
    if (!trimmedKey) {
      setStatus('error');
      setMessage(text.missingApiKey);
      return;
    }
    if (isCustom && !endpoint) {
      setStatus('error');
      setMessage(text.missingBaseUrl);
      return;
    }

    setStatus('probing');
    setMessage(text.testingConnection);
    try {
      const protocol = isCustom ? customProtocol : undefined;
      const testResult = await ipcService.invokeDomain<ProviderTestResult>(
        IPC_DOMAINS.PROVIDER,
        'test_connection',
        {
          provider: selectedProvider,
          apiKey: trimmedKey,
          baseUrl: endpoint,
          protocol,
        },
      );
      if (!testResult.success) {
        setStatus('error');
        setMessage(formatProviderError(testResult, text.connectionFailedFallback));
        return;
      }

      const discovery = await ipcService.invokeDomain<DiscoverModelsResult>(
        IPC_DOMAINS.PROVIDER,
        'discover_models',
        {
          provider: selectedProvider,
          apiKey: trimmedKey,
          baseUrl: endpoint,
          protocol,
        },
      ).catch(() => null);
      const models = discovery?.success ? discovery.models : [];
      if (isCustom && models.length === 0) {
        setStatus('error');
        setMessage(text.relayNoModels);
        return;
      }
      const fallbackModel = selectOnboardingDefaultModel(selectedProvider, models);
      const nextModels = models.length > 0
        ? models
        : [{ id: fallbackModel, label: fallbackModel }];
      setDiscoveredModels(nextModels);
      setSelectedModel(fallbackModel);
      setStatus('idle');
      setMessage('');
      setStep('model');
    } catch (error) {
      setStatus('error');
      setMessage(error instanceof Error ? error.message : text.saveFailedFallback);
    }
  };

  /** 完成向导：先让 App 的 onComplete 同步跑完（内含 setShowSettings(false)），
      再发连接器深链——早发会被 modal 遮罩挡住、面板也会被收尾逻辑关掉（返工 10-12）。 */
  const finishWithConfig = (config: ModelConfig) => {
    onComplete(config);
    if (pendingConnectorId) {
      // source: 'onboarding' 让落页横幅按引导措辞展示显示名，而不是会话页措辞 + 内部 id
      openCapabilitySettingsTarget({ kind: 'connector', id: pendingConnectorId, source: 'onboarding' });
    }
  };

  const completeOnboarding = async () => {
    if (finishingRef.current) return;
    finishingRef.current = true;
    setStatus('saving');
    setMessage('');
    try {
      if (route === 'subscription') {
        if (!selectedSource?.kind || !selectedSource.selectable) {
          throw new Error(text.selectExecutableClientError);
        }
        const workingDirectory = currentSession?.workingDirectory ?? appWorkingDirectory ?? undefined;
        if (currentSessionId && workingDirectory) {
          await updateSessionEngine(currentSessionId, {
            kind: selectedSource.kind,
            permissionProfile: selectedSource.kind === 'native' ? 'default' : 'read_only',
            ...(selectedModel ? { model: selectedModel } : {}),
            cwd: workingDirectory,
          });
        }
        await ipcService.invokeDomain(IPC_DOMAINS.SETTINGS, 'set', {
          onboarding: {
            completedAt: Date.now(),
            defaultEngine: selectedSource.kind,
          },
          ...(selectedSource.kind !== 'native' && selectedModel ? {
            models: {
              agentEngines: {
                [selectedSource.kind as ExternalAgentEngineKind]: {
                  defaultModel: selectedModel,
                  updatedAt: Date.now(),
                },
              },
            },
          } : {}),
        } as Partial<AppSettings>);
        finishWithConfig(currentModelConfig);
        return;
      }

      const protocol = isCustom ? customProtocol : undefined;
      const selection = buildOnboardingModelSelection({
        provider: selectedProvider,
        apiKey: apiKey.trim(),
        baseUrl: endpoint,
        protocol,
        preferredModelId: selectedModel,
        discoveredModels,
      });
      if (isCustom) {
        try {
          selection.providerSettings.displayName = new URL(endpoint).hostname;
        } catch {
          // Keep the generic label for an unusual but already validated URL.
        }
      }
      // FB-1800 同源问题在首启向导的复现：运行时的代码/文件/产物任务走 taskStrategy
      // profiles.main，不跟随默认模型指针。保存前先读最新 settings，交给
      // buildDefaultModelSettingsUpdate 在 main 档指向运行时不可用（无 key）的 provider
      // 时一并接管；读取失败仅告警并按 undefined 继续，保存本身不受阻。
      let latestSettings: AppSettings | undefined;
      try {
        latestSettings = await ipcService.invokeDomain<AppSettings>(IPC_DOMAINS.SETTINGS, 'get');
      } catch (settingsReadError) {
        logger.warn('Failed to read latest settings before onboarding save; task main slot left untouched', {
          error: settingsReadError instanceof Error ? settingsReadError.message : String(settingsReadError),
        });
      }
      await ipcService.invokeDomain(IPC_DOMAINS.SETTINGS, 'set', {
        ...buildDefaultModelSettingsUpdate(selectedProvider, selection.providerSettings, latestSettings),
        onboarding: {
          completedAt: Date.now(),
          defaultEngine: 'native',
        },
      } as Partial<AppSettings>);
      finishWithConfig(selection.modelConfig);
    } catch (error) {
      finishingRef.current = false;
      setStatus('error');
      setMessage(error instanceof Error ? error.message : text.saveFailedFallback);
    }
  };

  return (
    <Modal
      isOpen
      size="full"
      title={text.wizardTitle}
      closeOnBackdropClick={false}
      closeOnEsc={false}
      showCloseButton={false}
      headerIcon={(
        /* 2026-08-02 修订：头部图标从通用 Brain 换成星芒 N 品牌标——
           初始化向导是第一次亮相，必须有 Neo 自己的识别 */
        <NeoBrandMark size={34} showWordmark={false} />
      )}
      footer={(
        <div className="flex w-full items-center justify-between gap-3">
          <div className={`text-xs ${status === 'error' ? 'text-badge-danger' : 'text-zinc-500'}`}>
            {isBusy ? <Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin" /> : null}
            {typeof message === 'object' ? (
              <div role="alert" className="space-y-1 wrap-anywhere">
                {message.message?.trim() && (
                  <p><strong className="mr-2">{text.failureReason}</strong>{message.message}</p>
                )}
                {message.suggestion?.trim() && (
                  <p><strong className="mr-2">{text.failureNextStep}</strong>{message.suggestion}</p>
                )}
              </div>
            ) : message || (step === 'voiceHotkey'
              ? text.voiceHotkeyImmediateHint
              : step === 'connectors'
                ? text.connectorsFootnote
                : route === 'subscription' ? text.officialCredentialFootnote : text.keyStaysLocal)}
          </div>
          <div className="flex items-center gap-2">
            {step === 'source' && onSkip ? (
              <Button variant="ghost" onClick={onSkip} disabled={isBusy}>{text.skipButton}</Button>
            ) : null}
            {step !== 'source' ? (
              <Button
                variant="ghost"
                onClick={() => {
                  setStep(step === 'voiceHotkey' ? 'connectors' : step === 'connectors' ? 'model' : 'source');
                  setStatus('idle');
                  setMessage('');
                }}
                disabled={isBusy}
                leftIcon={<ArrowLeft className="h-4 w-4" />}
              >
                {text.backButton}
              </Button>
            ) : null}
            {step === 'connectors' ? (
              <Button
                variant="secondary"
                data-testid="onboarding-connectors-skip"
                onClick={() => {
                  setStatus('idle');
                  setMessage('');
                  setStep('voiceHotkey');
                }}
                disabled={isBusy}
              >
                {text.connectorsSkip}
              </Button>
            ) : null}
            {step === 'voiceHotkey' ? (
              <Button
                variant="ghost"
                data-testid="onboarding-voice-hotkey-skip"
                onClick={() => void completeOnboarding()}
                disabled={isBusy}
              >
                {text.voiceHotkeySkip}
              </Button>
            ) : null}
            {step === 'source' && route === 'api' ? (
              <Button
                onClick={() => void probeApiSource()}
                loading={isBusy}
                disabled={!apiKey.trim() || (isCustom && !endpoint)}
                leftIcon={<ShieldCheck className="h-4 w-4" />}
              >
                {text.verifyAndSelectModelButton}
              </Button>
            ) : null}
            {step === 'model' ? (
              <Button
                data-testid="onboarding-continue-to-chat"
                onClick={() => {
                  setStatus('idle');
                  setMessage('');
                  setStep('connectors');
                }}
                disabled={route === 'subscription'
                  ? !selectedSource
                    || (selectedSource.modelSelection === 'runtime_catalog' && !selectedModel)
                  : !selectedModel}
              >
                {text.nextButton}
              </Button>
            ) : null}
            {step === 'connectors' ? (
              <Button
                data-testid="onboarding-connectors-next"
                onClick={() => {
                  setStatus('idle');
                  setMessage('');
                  setStep('voiceHotkey');
                }}
                disabled={isBusy}
              >
                {text.connectorsNext}
              </Button>
            ) : null}
          </div>
        </div>
      )}
    >
      <div className="min-h-[540px] space-y-5">
        {step === 'source' ? (
          <section
            className={compactWelcome
              ? 'flex flex-wrap items-center justify-center gap-3'
              : 'flex flex-col items-center gap-3 pt-2 text-center'}
            data-testid="onboarding-welcome"
          >
            <PlanetSphere
              kind="earth"
              size={compactWelcome ? 44 : 76}
              spinSeconds={26}
              fx="none"
              glowColor="rgba(96,165,250,.18)"
            />
            <div className={compactWelcome ? 'min-w-0 flex-1' : 'max-w-md space-y-3'}>
              <h2 className="text-lg font-semibold text-zinc-100">{text.welcomeTitle}</h2>
              <p className="text-sm text-zinc-500">{text.welcomeSubtitle}</p>
            </div>
          </section>
        ) : null}
        <div className="grid grid-cols-2 gap-2 text-xs text-zinc-400" data-testid="onboarding-stepper">
          {ONBOARDING_STEPS.map((id, index) => {
            const active = step === id;
            // connectors/voiceHotkey 都在漏斗两步之后：不属于 ONBOARDING_STEPS，按"已全部完成"计
            const stepIndex = step === 'source' || step === 'model'
              ? ONBOARDING_STEPS.indexOf(step)
              : ONBOARDING_STEPS.length;
            const done = stepIndex > index;
            return (
              <div
                key={id}
                data-testid={`onboarding-step-${id}`}
                data-active={active ? 'true' : 'false'}
                className={`rounded-lg border px-3 py-2 ${active ? 'border-badge-info/60 bg-blue-500/10' : 'border-zinc-800 bg-zinc-950/40'}`}
              >
                <div className="flex items-center gap-2">
                  <span className="grid h-5 w-5 place-items-center rounded-full bg-zinc-800 text-[11px] text-zinc-200">
                    {done ? '✓' : index + 1}
                  </span>
                  <span className={active ? 'font-medium text-zinc-100' : 'font-medium text-zinc-300'}>
                    {id === 'source' ? text.stepSource : text.stepDefaultModel}
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        {step === 'voiceHotkey' ? (
          <VoiceHotkeyOnboardingStep
            canCapture={Boolean(voiceLiveInstalled)}
            disabled={isBusy}
            onBound={() => void completeOnboarding()}
          />
        ) : step === 'connectors' ? (
          <ConnectorsOnboardingStep
            disabled={isBusy}
            pendingConnectorId={pendingConnectorId}
            onConnectIntent={setPendingConnectorId}
          />
        ) : step === 'source' ? (
          <>
            <div
              className="flex border-b border-zinc-700"
              role="tablist"
              aria-label={text.routeTabAriaLabel}
              data-testid="onboarding-route-tabs"
            >
              <button
                type="button"
                onClick={() => setRoute('subscription')}
                data-testid="onboarding-route-subscription"
                role="tab"
                aria-selected={route === 'subscription'}
                aria-controls="onboarding-subscription-panel"
                className={`relative -mb-px flex-1 rounded-t-lg border px-3 py-2.5 text-sm font-medium ${
                  route === 'subscription'
                    ? 'border-badge-info/60 border-b-zinc-900 bg-zinc-900 text-zinc-100'
                    : 'border-transparent border-b-zinc-700 text-zinc-500 hover:bg-zinc-900/50 hover:text-zinc-300'
                }`}
              >
                {text.routeTabSubscription}
              </button>
              <button
                type="button"
                onClick={() => setRoute('api')}
                data-testid="onboarding-route-api"
                role="tab"
                aria-selected={route === 'api'}
                aria-controls="onboarding-api-panel"
                className={`relative -mb-px flex-1 rounded-t-lg border px-3 py-2.5 text-sm font-medium ${
                  route === 'api'
                    ? 'border-badge-info/60 border-b-zinc-900 bg-zinc-900 text-zinc-100'
                    : 'border-transparent border-b-zinc-700 text-zinc-500 hover:bg-zinc-900/50 hover:text-zinc-300'
                }`}
              >
                {text.routeTabApi}
              </button>
            </div>

            {route === 'subscription' ? (
              <section
                id="onboarding-subscription-panel"
                role="tabpanel"
                className="space-y-4"
                data-testid="onboarding-subscription-sources"
              >
                <div>
                  <h3 className="text-sm font-medium text-zinc-100">{text.subscriptionHeading}</h3>
                  <p className="mt-1 text-xs text-zinc-500">{text.subscriptionHint}</p>
                </div>
                {engineSources === null ? (
                  <div className="rounded-lg border border-zinc-800 p-6 text-center text-xs text-zinc-500">
                    <Loader2 className="mx-auto mb-2 h-4 w-4 animate-spin" />
                    {text.detectingClients}
                  </div>
                ) : (
                  <>
                    <div>
                      <h4 className="text-xs font-medium text-zinc-300">{text.detectedSectionTitle}</h4>
                      <div className="mt-2 grid gap-2 md:grid-cols-2">
                        {detectedClientSources.map((source) => (
                          <OnboardingEngineCard
                            key={source.manifestId}
                            source={source}
                            text={text}
                            onSelect={chooseSubscriptionSource}
                          />
                        ))}
                      </div>
                    </div>
                    {detectedClientSources.length === 0 ? (
                      <div className="rounded-lg border border-zinc-800 bg-zinc-950/30 p-5 text-center text-xs text-zinc-500">
                        {text.noClientsDetected}
                      </div>
                    ) : null}
                    {installClientSources.length > 0 ? <div>
                      <h4 className="text-xs font-medium text-zinc-300">{text.notInstalledSectionTitle}</h4>
                      <div className="mt-2 grid gap-2 md:grid-cols-2">
                        {installClientSources.map((source) => (
                          <OnboardingEngineCard
                            key={source.manifestId}
                            source={source}
                            text={text}
                            onSelect={chooseSubscriptionSource}
                          />
                        ))}
                      </div>
                    </div> : null}
                  </>
                )}
              </section>
            ) : (
              <section
                id="onboarding-api-panel"
                role="tabpanel"
                className="space-y-3"
                data-testid="onboarding-api-source"
              >
                <div>
                  <h3 className="text-sm font-medium text-zinc-100">{text.serviceHeading}</h3>
                  <p className="mt-1 text-sm text-zinc-400">{text.serviceHint}</p>
                </div>
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                  {cards.map((card) => (
                    <button
                      key={card.id}
                      type="button"
                      aria-pressed={selectedProvider === card.id}
                      onClick={() => {
                        setSelectedProvider(card.id);
                        setStatus('idle');
                        setMessage('');
                      }}
                      className={`rounded-lg border px-3 py-2 text-left ${selectedProvider === card.id ? 'border-badge-info/60 bg-blue-500/10' : 'border-zinc-800 bg-zinc-950/30'}`}
                    >
                      <span className="text-sm font-medium text-zinc-100">{card.name}</span>
                      <span className="mt-0.5 block text-xs text-zinc-400">{serviceGuide[card.id]}</span>
                    </button>
                  ))}
                  {compatibilityOptions.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      data-api-compatibility={option.id}
                      aria-pressed={isCustom && customProtocol === option.protocol}
                      onClick={() => chooseCustom(option.protocol)}
                      className={`rounded-lg border border-dashed px-3 py-2 text-left ${isCustom && customProtocol === option.protocol ? 'border-badge-info/60 bg-blue-500/10' : 'border-zinc-800 bg-zinc-950/30'}`}
                    >
                      <span className="text-sm font-medium text-zinc-100">{text.customGuide[option.id].title}</span>
                      <span className="mt-0.5 block text-xs text-zinc-400">{text.customGuide[option.id].hint}</span>
                    </button>
                  ))}
                </div>
                <div className={`grid gap-4 ${isCustom ? 'md:grid-cols-2' : ''}`}>
                  {isCustom && (
                    <div>
                      <label htmlFor="onboarding-address" className="mb-2 block text-sm text-zinc-200">{text.serviceAddress}</label>
                      <Input id="onboarding-address" value={customBaseUrl} onChange={(event) => setCustomBaseUrl(event.target.value)} placeholder="https://example.com/v1" />
                    </div>
                  )}
                  <div>
                    <label htmlFor="onboarding-key" className="mb-2 block text-sm text-zinc-200">{text.keyFieldLabel}</label>
                    <Input
                      id="onboarding-key"
                      type="password"
                      value={apiKey}
                      onChange={(event) => setApiKey(event.target.value)}
                      placeholder={text.apiKeyPlaceholder}
                      leftIcon={<KeyRound className="h-4 w-4" />}
                    />
                  </div>
                </div>
                <details ref={serviceDetails} className="rounded-lg border border-zinc-800 px-3 py-2 text-xs text-zinc-400">
                  <summary className="cursor-pointer text-sm font-medium text-zinc-200">{text.serviceDetails}</summary>
                  <div className="mt-3 space-y-3 wrap-anywhere">
                    <div className="rounded-md bg-zinc-950/40 p-3">
                      <h4 className="font-medium text-zinc-100">{selectedCard?.name}</h4>
                      <p>{selectedCard?.description}</p>
                      {endpoint && <p className="mt-1 font-mono">{endpoint}</p>}
                      {isCustom && <p className="mt-1">{text.baseUrlHint}</p>}
                    </div>
                    <div>
                      <h4 className="font-medium text-zinc-200">{text.apiHeading}</h4>
                      <p>{text.apiHint}</p>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      {compatibilityOptions.map((option) => (
                        <div key={option.id}>
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            aria-pressed={isCustom && customProtocol === option.protocol}
                            onClick={() => {
                              chooseCustom(option.protocol);
                              if (serviceDetails.current) serviceDetails.current.open = true;
                            }}
                          >
                            {option.label}
                          </Button>
                          <p className="mt-1">{option.description}</p>
                        </div>
                      ))}
                    </div>
                    <dl className="grid gap-3 sm:grid-cols-2">
                      {cards.filter(card => card.id !== selectedProvider).map((card) => (
                        <div key={card.id}>
                          <dt className="font-medium text-zinc-200">{card.name}</dt>
                          <dd>{card.description}</dd>
                          <dd className="font-mono">{getProviderInfo(card.id)?.endpoint}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                </details>
              </section>
            )}
          </>
        ) : (
          <section className="space-y-4" data-testid="onboarding-model-step">
            <div>
              <h3 className="text-sm font-medium text-zinc-100">{text.confirmDefaultModelHeading}</h3>
              <p className="mt-1 text-xs text-zinc-500">
                {route === 'subscription'
                  ? interpolate(text.subscriptionModelHint, {
                      source: selectedSource?.label || text.officialClientFallbackName,
                    })
                  : interpolate(text.apiModelVerifiedHint, {
                      provider: isCustom && selectedCompatibility
                        ? text.customGuide[selectedCompatibility.id].title
                        : selectedCard?.name || selectedProvider,
                    })}
              </p>
            </div>
            {route === 'subscription' && selectedSource?.modelSelection === 'client_default' ? (
              <button
                type="button"
                onClick={() => setSelectedModel('')}
                className="w-full rounded-lg border border-badge-info/60 bg-blue-500/10 p-4 text-left"
                data-client-default-model
              >
                <span className="flex items-center gap-2 text-sm font-medium text-zinc-100">
                  <Check className="h-4 w-4 text-badge-info" />
                  {text.clientDefaultModelTitle}
                </span>
                <span className="mt-1 block text-xs text-zinc-500">{text.clientDefaultModelHint}</span>
              </button>
            ) : (
              <div className="grid gap-2 md:grid-cols-2">
                {visibleModels.map((model) => (
                  <button
                    key={model.id}
                    type="button"
                    onClick={() => setSelectedModel(model.id)}
                    data-onboarding-model={model.id}
                    aria-pressed={selectedModel === model.id}
                    className={`rounded-lg border p-3 text-left wrap-anywhere ${selectedModel === model.id ? 'border-badge-info/60 bg-blue-500/10' : 'border-zinc-800 bg-zinc-950/30'}`}
                  >
                    <span className="flex items-center gap-2 text-sm font-medium text-zinc-100">
                      {selectedModel === model.id ? <Check className="h-4 w-4 text-badge-info" /> : null}
                      {model.label}
                    </span>
                    {model.label !== model.id && (
                      <span className="mt-1 block text-xs text-zinc-400">{model.id}</span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </section>
        )}
      </div>
    </Modal>
  );
};
