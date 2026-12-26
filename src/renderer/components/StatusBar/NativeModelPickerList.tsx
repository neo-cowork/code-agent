import React from 'react';
import { BadgeCheck, Settings, Sparkles, Star } from 'lucide-react';
import type { AppSettings, ModelProvider } from '@shared/contract';
import {
  getModelDisplayLabel,
  isAgenticVerifiedModel,
  type ModelPricingEntry,
} from '@shared/constants';
import type { RuntimeModelOption, RuntimeModelOptionGroup } from '@shared/modelRuntime';
import { PRICING_BASELINE_DEFAULT } from '@shared/pricing/resolveModelPrice';
import type { Translations } from '../../i18n';
import { interpolate } from '../../i18n/interpolate';
import { localizeModelLabel } from '../../i18n/modelLabelDisplay';
import { resolveProviderLabel } from '../../i18n/providerDisplay';
import { Button } from '../primitives/Button';
import {
  CAPABILITY_CONFIG,
  ProviderLogo,
  buildModelRowHealthSummary,
  buildProviderMetaTitle,
  type ModelSwitcherPanelText,
  type ProviderHealthSnapshot,
} from './modelSwitcherHelpers';
import { formatModelSwitcherLabel } from './modelSwitcherTooltips';

interface GroupedModelPickerSection extends Omit<RuntimeModelOptionGroup, 'options'> {
  billingSummary: ReturnType<typeof import('./modelSwitcherHelpers').buildProviderBillingSummary>;
  healthSummary: ReturnType<typeof import('./modelSwitcherHelpers').buildProviderHealthSummary>;
  options: Array<{
    option: RuntimeModelOption;
    index: number;
  }>;
}

interface NativeModelPickerListProps {
  showModelSettingsPrompt: boolean;
  filteredOptionsCount: number;
  groupedFilteredOptions: GroupedModelPickerSection[];
  activeOptionIndex: number;
  overrideAdaptive: boolean;
  displayModel: string;
  displayProvider: ModelProvider;
  modelSettings: AppSettings | null;
  modelOptions: RuntimeModelOption[];
  healthMap: Record<string, ProviderHealthSnapshot>;
  language: 'zh' | 'en';
  modelText: Translations['settings']['model']['models'];
  panelText: ModelSwitcherPanelText;
  retiredDisplayName: string | null;
  getPriceBadge: (
    provider: string,
    model: string,
    livePricing?: ModelPricingEntry | null,
  ) => { label: string; known: boolean };
  onOpenModelSettings: () => void;
  onSelectAuto: () => void;
  onSelectOption: (option: RuntimeModelOption) => void;
  onChooseRetiredAlternative: () => void;
}

export function RetiredModelInlineNotice({
  retiredDisplayName,
  panelText,
  onChooseAlternative,
}: {
  retiredDisplayName: string;
  panelText: ModelSwitcherPanelText;
  onChooseAlternative: () => void;
}) {
  return (
    <div
      role="status"
      data-testid="model-retired-notice"
      className="mr-2 inline-flex min-w-0 max-w-[440px] items-center gap-1.5 whitespace-nowrap rounded border border-badge-warning/40 bg-amber-500/10 px-2 py-0.5 text-[11px] text-badge-warning"
    >
      <span className="truncate">
        {interpolate(panelText.retiredModelNotice, { model: retiredDisplayName })}
      </span>
      <button
        type="button"
        data-testid="model-retired-choose-button"
        onClick={onChooseAlternative}
        className="shrink-0 cursor-pointer font-medium underline underline-offset-2 hover:text-zinc-100"
      >
        {panelText.chooseAvailableModel}
      </button>
    </div>
  );
}

export function NativeModelPickerList({
  showModelSettingsPrompt,
  filteredOptionsCount,
  groupedFilteredOptions,
  activeOptionIndex,
  overrideAdaptive,
  displayModel,
  displayProvider,
  modelSettings,
  modelOptions,
  healthMap,
  language,
  modelText,
  panelText,
  retiredDisplayName,
  getPriceBadge,
  onOpenModelSettings,
  onSelectAuto,
  onSelectOption,
  onChooseRetiredAlternative,
}: NativeModelPickerListProps) {
  if (showModelSettingsPrompt && retiredDisplayName) {
    return (
      <div role="status" data-testid="model-retired-banner" className="px-3 py-4 text-center">
        <div className="break-words text-xs font-medium text-badge-warning">
          {interpolate(panelText.retiredModelNotice, { model: retiredDisplayName })}
        </div>
        <div className="mt-1 text-[11px] leading-relaxed text-zinc-400">
          {panelText.enableReplacementHint}
        </div>
        <Button
          size="sm"
          variant="secondary"
          className="mt-3"
          data-testid="model-retired-choose-button"
          onClick={onChooseRetiredAlternative}
        >
          {panelText.chooseAvailableModel}
        </Button>
      </div>
    );
  }

  if (showModelSettingsPrompt) {
    return (
      <div className="px-3 py-4 text-center">
        <div className="mx-auto mb-2 flex h-8 w-8 items-center justify-center rounded bg-zinc-700/60 text-zinc-300">
          <Settings className="h-4 w-4" />
        </div>
        <div className="text-xs font-medium text-zinc-200">{panelText.noModelTitle}</div>
        <div className="mt-1 text-[11px] leading-relaxed text-zinc-500">
          {panelText.noModelBody}
        </div>
        <Button size="sm" variant="secondary" className="mt-3" onClick={onOpenModelSettings}>
          {panelText.openModelSettings}
        </Button>
      </div>
    );
  }

  return (
    <>
      {retiredDisplayName && (
        <div
          role="status"
          data-testid="model-retired-banner"
          className="mx-2 mb-1.5 flex shrink-0 items-center justify-between gap-2 rounded border border-badge-warning/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-badge-warning"
        >
          <span className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">
            {interpolate(panelText.retiredModelNotice, { model: retiredDisplayName })}
          </span>
          <button
            type="button"
            data-testid="model-retired-choose-button"
            onClick={onChooseRetiredAlternative}
            className="shrink-0 whitespace-nowrap cursor-pointer rounded border border-badge-warning/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-badge-warning hover:bg-amber-500/25"
          >
            {panelText.chooseAvailableModel}
          </button>
        </div>
      )}
      <button
        type="button"
        onClick={onSelectAuto}
        data-model-option-index={0}
        className={`
          w-full text-left px-3 py-1.5 text-xs
          border-b border-zinc-700/50
          hover:bg-zinc-700 transition-colors
          ${activeOptionIndex === 0 ? 'bg-zinc-700/80' : ''}
          ${overrideAdaptive ? 'text-badge-accent' : 'text-zinc-200'}
        `}
      >
        <div className="flex items-center gap-1.5">
          <Sparkles className="w-3 h-3 text-badge-accent" />
          <span className="font-medium">{panelText.auto}</span>
          <span className="text-gray-500 text-[10px] ml-auto">{panelText.autoHint}</span>
        </div>
      </button>
      {filteredOptionsCount === 0 ? (
        <div className="px-3 py-2 text-xs text-gray-500 text-center">
          {panelText.noMatch}
        </div>
      ) : (
        groupedFilteredOptions.map((group) => {
          const providerMetaTitle = buildProviderMetaTitle(group, panelText);
          return (
            <div key={group.provider}>
              <div
                className="flex items-center gap-1.5 px-3 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-zinc-500"
                title={providerMetaTitle}
              >
                <ProviderLogo
                  provider={group.provider}
                  label={resolveProviderLabel(group.provider, group.providerLabel, language)}
                  icon={group.providerIcon}
                />
                <span>{resolveProviderLabel(group.provider, group.providerLabel, language)}</span>
                {group.providerFavorite && (
                  <Star className="h-3 w-3 fill-badge-warning text-badge-warning" />
                )}
                <span
                  className={`ml-auto h-1.5 w-1.5 rounded-full ${group.healthSummary.dotClass}`}
                  aria-label={interpolate(panelText.providerStatusAria, { label: group.healthSummary.label })}
                />
              </div>
              {group.options.map(({ option: opt, index }) => {
                const selected = displayModel === opt.model && displayProvider === opt.provider;
                const rowHealthSummary = buildModelRowHealthSummary(healthMap[opt.provider], opt.model, panelText);
                const badge = getPriceBadge(opt.provider, opt.model, opt.pricing);
                const baselineModel = PRICING_BASELINE_DEFAULT.modelId;
                const priceTitle = badge.known
                  ? modelText.priceCoefTitle.replace('{baseline}', localizeModelLabel(
                    baselineModel, getModelDisplayLabel(baselineModel), language))
                  : modelText.priceUnknownTitle;
                return (
                  <button
                    key={`${opt.provider}/${opt.model}`}
                    type="button"
                    onClick={() => onSelectOption(opt)}
                    data-model-option-index={index}
                    data-model-option-id={opt.model}
                    data-model-option-provider={opt.provider}
                    className={`
                      w-full text-left px-3 py-1.5 text-xs
                      hover:bg-zinc-700 transition-colors
                      ${activeOptionIndex === index ? 'bg-zinc-700/80' : ''}
                      ${selected ? 'text-badge-accent' : 'text-zinc-300'}
                    `}
                  >
                    <div className="flex items-center gap-1 flex-wrap">
                      <span className="font-medium">
                        {formatModelSwitcherLabel(opt.model, opt.provider, modelSettings, modelOptions, language, opt.label)}
                      </span>
                      {isAgenticVerifiedModel(opt.model) ? (
                        <span
                          className="inline-flex items-center gap-0.5 whitespace-nowrap text-[10px] px-1 py-0.5 rounded bg-emerald-500/15 text-badge-success"
                          title={modelText.verifiedBadgeTitle}
                        >
                          <BadgeCheck className="h-3 w-3" />
                        </span>
                      ) : (
                        <span
                          className="inline-flex items-center gap-0.5 whitespace-nowrap text-[10px] px-1 py-0.5 rounded bg-amber-500/10 text-badge-warning/90"
                          title={modelText.unverifiedHint}
                        >
                          {modelText.unverifiedShort}
                        </span>
                      )}
                      {opt.features.map((cap) => {
                        const cfg = CAPABILITY_CONFIG[cap];
                        if (!cfg) return null;
                        return (
                          <span
                            key={cap}
                            className={`inline-flex items-center gap-0.5 whitespace-nowrap text-[10px] px-1 py-0.5 rounded ${cfg.color}`}
                            title={panelText.capabilities[cap as keyof typeof panelText.capabilities] ?? cap}
                          >
                            {cfg.icon}
                          </span>
                        );
                      })}
                      <span
                        className={`ml-auto text-[10px] tabular-nums ${badge.known ? 'text-zinc-400' : 'text-zinc-500'}`}
                        title={priceTitle}
                        aria-hidden={!badge.known}
                      >
                        {badge.label}
                      </span>
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-gray-500">
                      <span className="inline-flex items-center gap-1">
                        {rowHealthSummary && (
                          <span
                            className={`inline-block w-1.5 h-1.5 rounded-full ${rowHealthSummary.dotClass}`}
                            title={`${rowHealthSummary.label} · ${rowHealthSummary.detail}`}
                          />
                        )}
                        {opt.model}
                      </span>
                      {!badge.known && (
                        <span className="text-zinc-500" data-model-price-unknown="true">
                          {modelText.priceUnknownTitle}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          );
        })
      )}
    </>
  );
}
