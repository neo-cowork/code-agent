// ============================================================================
// ChannelsSettings - 多通道接入设置
// ============================================================================

import React, { useState, useEffect } from 'react';
import {
  Plus,
  Trash2,
  Edit,
  Power,
  PowerOff,
  Loader2,
  CheckCircle,
  AlertCircle,
  Globe,
  MessageSquare,
  Search,
  Eye,
  EyeOff,
} from 'lucide-react';
import { FormField, Input } from '../../../composites/FormField';
import { Button, Modal } from '../../../primitives';
import { SettingsDetails, SettingsPage, SettingsSection } from '../SettingsLayout';
import { createLogger } from '../../../../utils/logger';
import { CHANNEL_CREDENTIAL_PLACEHOLDER } from '@shared/constants/channelCredentials';
import { ChannelHttpApiKey } from './ChannelHttpApiKey';
import { IPC_CHANNELS } from '@shared/ipc';
import { normalizeChannelAccountsPayload } from './channelAccountsPayload';
import type {
  ChannelAccount,
  ChannelType,
  ChannelAccountConfig,
  ChannelPrivacyMode,
  HttpApiChannelConfig,
  FeishuChannelConfig,
  LarkChannelConfig,
  TelegramChannelConfig,
} from '@shared/contract/channel';
import { isWebMode } from '../../../../utils/platform';
import { WebModeBanner } from '../WebModeBanner';
import ipcService from '../../../../services/ipcService';
import { useI18n } from '../../../../hooks/useI18n';
import { zh } from '../../../../i18n/zh';
import { CompanionSection } from '../sections/CompanionSection';
import { ChannelAccountWarningStrip } from './ChannelAccountWarningStrip';
import { TelegramGroupAccessPrerequisite, TelegramPrivacyModeBadge, TelegramPrivacyModeHint } from './TelegramPrivacyModeHint';
import { FeishuSharedAppHint } from './FeishuSharedAppHint';
import { FeishuLastInboundLine } from './FeishuLastInboundLine';
import {
  buildChannelConfig, ChannelRequiredField, clearChannelFormError, validateChannelForm, type ChannelFormErrors,
} from './channelFormValidation';
import { requestConfirm } from '../../../../services/confirmPrompt';

const logger = createLogger('ChannelsSettings');

// ============================================================================
// Types
// ============================================================================

export interface ChannelTypeInfo {
  type: ChannelType;
  name: string;
  description?: string;
}

export type ChannelStatusFilter = 'all' | ChannelAccount['status'];
type ChannelsSettingsText = typeof zh.settings.channels;
type ChannelStatusFilterOption = { value: ChannelStatusFilter; label: string };
type ChannelPrivacyModeOption = { value: ChannelPrivacyMode; label: string; description: string };

export const CHANNEL_PRIVACY_MODE_OPTIONS =
  zh.settings.channels.privacyModes as ChannelPrivacyModeOption[];

export function getChannelPrivacyModeCopy(
  mode: ChannelPrivacyMode,
  options: ChannelPrivacyModeOption[] = CHANNEL_PRIVACY_MODE_OPTIONS,
): { label: string; description: string } {
  const copy = options.find((option) => option.value === mode) ?? options[0];
  if (!copy) throw new Error('Channel privacy mode options are empty');
  return copy;
}

export function getChannelTypeLabel(
  type: ChannelType,
  channelTypes: ChannelTypeInfo[],
  typeNames: Record<string, string> = zh.settings.channels.typeNames,
): string {
  return typeNames[type] || channelTypes.find((channelType) => channelType.type === type)?.name || type;
}

export function getChannelConfigSummary(
  account: ChannelAccount,
  labels: ChannelsSettingsText['configSummary'] = zh.settings.channels.configSummary,
): string {
  if (account.type === 'http-api') {
    const config = account.config as HttpApiChannelConfig;
    return `${labels.portPrefix}${config.port}`;
  }

  if (account.type === 'feishu') {
    const config = account.config as FeishuChannelConfig;
    return config.useWebSocket ? labels.webSocket : `${labels.webhookPortPrefix}${config.webhookPort || 3200}`;
  }

  if (account.type === 'lark') {
    const config = account.config as LarkChannelConfig;
    return config.useWebSocket ? labels.webSocket : `${labels.webhookPortPrefix}${config.webhookPort || 3200}`;
  }

  if (account.type === 'telegram') {
    const config = account.config as TelegramChannelConfig;
    return config.allowedUserIds?.length
      ? `${config.allowedUserIds.length}${labels.allowlistUserSuffix}`
      : labels.longPolling;
  }

  return labels.configured;
}

function needsApprovalCardSecurityConfig(account: ChannelAccount): boolean {
  if (account.type !== 'feishu' && account.type !== 'lark') return false;
  const config = account.config as FeishuChannelConfig | LarkChannelConfig;
  return !config.verificationToken?.trim();
}

export function getChannelStatusSummary(accounts: ChannelAccount[]) {
  return {
    total: accounts.length,
    connected: accounts.filter((account) => account.status === 'connected').length,
    connecting: accounts.filter((account) => account.status === 'connecting').length,
    error: accounts.filter((account) => account.status === 'error').length,
    disconnected: accounts.filter((account) => account.status === 'disconnected').length,
  };
}

export function filterChannelAccounts({
  accounts,
  channelTypes,
  statusFilter,
  query,
}: {
  accounts: ChannelAccount[];
  channelTypes: ChannelTypeInfo[];
  statusFilter: ChannelStatusFilter;
  query: string;
}): ChannelAccount[] {
  const normalizedQuery = query.trim().toLowerCase();

  return accounts.filter((account) => {
    const matchesStatus = statusFilter === 'all' || account.status === statusFilter;
    const matchesQuery =
      !normalizedQuery ||
      account.name.toLowerCase().includes(normalizedQuery) ||
      account.type.toLowerCase().includes(normalizedQuery) ||
      getChannelTypeLabel(account.type, channelTypes).toLowerCase().includes(normalizedQuery) ||
      account.status.toLowerCase().includes(normalizedQuery);

    return matchesStatus && matchesQuery;
  });
}

const ChannelFilterButton: React.FC<{
  active: boolean;
  children: React.ReactNode;
  onClick: () => void;
}> = ({ active, children, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    className={`shrink-0 whitespace-nowrap h-7 rounded-md px-2.5 text-xs transition-colors ${
      active
        ? 'bg-zinc-200 text-zinc-950'
        : 'bg-zinc-800 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-200'
    }`}
  >
    {children}
  </button>
);

const ChannelSummaryTile: React.FC<{
  label: string;
  value: number;
  tone?: 'default' | 'success' | 'warning' | 'danger';
}> = ({ label, value, tone = 'default' }) => {
  const toneClass =
    tone === 'success'
      ? 'text-badge-success'
      : tone === 'warning'
        ? 'text-badge-warning'
        : tone === 'danger'
          ? 'text-badge-danger'
          : 'text-zinc-200';

  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-2">
      <div className={`text-lg font-semibold ${toneClass}`}>{value}</div>
      <div className="mt-0.5 text-xs text-zinc-500">{label}</div>
    </div>
  );
};

// ============================================================================
// Add/Edit Modal
// ============================================================================

interface ChannelModalProps {
  account?: ChannelAccount;
  channelTypes: ChannelTypeInfo[];
  onSave: (data: {
    name: string;
    type: ChannelType;
    config: ChannelAccountConfig;
  }) => void;
  onClose: () => void;
}

export const ChannelModal: React.FC<ChannelModalProps> = ({
  account,
  channelTypes,
  onSave,
  onClose,
}) => {
  const { t } = useI18n();
  const formId = React.useId();
  const channelText = t.settings.channels;
  const privacyModeOptions = channelText.privacyModes as ChannelPrivacyModeOption[];
  const [name, setName] = useState(account?.name || '');
  const [type, setType] = useState<ChannelType>(account?.type || 'http-api');
  const [showSecrets, setShowSecrets] = useState(false);
  const [privacyMode, setPrivacyMode] = useState<ChannelPrivacyMode>(
    account?.config.privacyMode || 'local-redact'
  );

  // HTTP API 配置
  const [apiPort, setApiPort] = useState(
    (account?.config as HttpApiChannelConfig)?.port?.toString() || '8080'
  );
  const hasHttpCredential = (account?.config as HttpApiChannelConfig)?.apiKey === CHANNEL_CREDENTIAL_PLACEHOLDER;
  const [apiKey, setApiKey] = useState('');
  const [enableCors, setEnableCors] = useState(
    (account?.config as HttpApiChannelConfig)?.enableCors ?? true
  );

  // 飞书配置
  const larkLikeConfig = account?.config as FeishuChannelConfig | LarkChannelConfig | undefined;
  const [appId, setAppId] = useState(larkLikeConfig?.appId || '');
  const hasAppCredential = larkLikeConfig?.appSecret === CHANNEL_CREDENTIAL_PLACEHOLDER;
  const [appSecret, setAppSecret] = useState('');
  const [encryptKey, setEncryptKey] = useState('');
  const [verificationToken, setVerificationToken] = useState('');
  const [webhookPort, setWebhookPort] = useState(larkLikeConfig?.webhookPort?.toString() || '3200');
  const [useWebSocket, setUseWebSocket] = useState(larkLikeConfig?.useWebSocket ?? true);
  const [outboundTargets, setOutboundTargets] = useState(larkLikeConfig?.outboundAllowlist?.join(', ') || '');

  // Telegram 配置
  const hasBotToken = (account?.config as TelegramChannelConfig)?.botToken === CHANNEL_CREDENTIAL_PLACEHOLDER;
  const [botToken, setBotToken] = useState('');
  const [tgProxyUrl, setTgProxyUrl] = useState(
    (account?.config as TelegramChannelConfig)?.proxyUrl || ''
  );
  const [tgFallbackProxy, setTgFallbackProxy] = useState(
    (account?.config as TelegramChannelConfig)?.fallbackProxyUrl || ''
  );
  const [tgAllowedUserIds, setTgAllowedUserIds] = useState(
    (account?.config as TelegramChannelConfig)?.allowedUserIds?.join(', ') || ''
  );
  const [tgGroupAccessMode, setTgGroupAccessMode] = useState<'allowlist' | 'all_members'>(
    (account?.config as TelegramChannelConfig)?.groupAccessMode || 'allowlist'
  );
  const [errors, setErrors] = useState<ChannelFormErrors>({});
  const portInputRef = React.useRef<HTMLInputElement>(null);
  const nameInputRef = React.useRef<HTMLInputElement>(null);
  const appIdInputRef = React.useRef<HTMLInputElement>(null);
  const appSecretInputRef = React.useRef<HTMLInputElement>(null);
  const botTokenInputRef = React.useRef<HTMLInputElement>(null);

  const clearError = (field: keyof ChannelFormErrors) => setErrors((current) => clearChannelFormError(current, field));
  const updateField = (field: keyof ChannelFormErrors, setter: (value: string) => void) => (value: string) => {
      setter(value);
      clearError(field);
    };

  const handleTypeChange = (nextType: ChannelType) => { setType(nextType); setErrors({}); };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    const nextErrors = validateChannelForm(
      { name, type, appId, appCredential: appSecret, botToken, hasAppCredential, hasBotToken },
      {
        port: channelText.modal.portInvalidError,
        name: channelText.modal.nameRequiredError,
        appId: channelText.modal.appIdRequiredError,
        appCredential: channelText.modal.appCredentialRequiredError,
        botToken: channelText.modal.botTokenRequiredError,
      },
      portInputRef.current,
    );
    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      const firstMissingField = Object.keys(nextErrors)[0] as keyof ChannelFormErrors;
      const firstMissingInput = {
        port: portInputRef, name: nameInputRef, appId: appIdInputRef, appCredential: appSecretInputRef, botToken: botTokenInputRef,
      }[firstMissingField];
      firstMissingInput?.current?.focus();
      return;
    }

    const config = buildChannelConfig({
      type,
      apiPort,
      httpCredential: apiKey,
      hasHttpCredential,
      enableCors,
      appId,
      appCredential: appSecret,
      encryptKey,
      verificationToken,
      webhookPort,
      useWebSocket,
      outboundTargets,
      hadTelegramTargets: account?.config.type === 'telegram' && account.config.outboundAllowlist != null,
      larkLikeConfig,
      botToken,
      tgProxyUrl,
      tgFallbackProxy,
      tgAllowedUserIds,
      tgGroupAccessMode,
      privacyMode,
    });
    if (!config) {
      console.warn('Unknown channel type:', type);
      return;
    }

    onSave({ name, type, config });
  };

  return (
    <Modal
      isOpen={true}
      onClose={onClose}
      title={account ? channelText.modal.editTitle : channelText.modal.addTitle}
      size="md"
      className="h-[min(40rem,90vh)]"
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose}>
            {channelText.actions.cancel}
          </Button>
          <Button type="submit" form={formId} variant="primary">
            {account ? channelText.actions.save : channelText.actions.add}
          </Button>
        </>
      }
    >
        <form id={formId} noValidate onSubmit={handleSubmit} className="space-y-4">
          {/* 名称 */}
          <ChannelRequiredField
            label={channelText.modal.nameLabel}
            error={errors.name}
            id={`${formId}-name`}
            inputRef={nameInputRef}
            value={name}
            onChange={updateField('name', setName)}
            placeholder={channelText.modal.namePlaceholder}
          />

          {/* 类型 */}
          {!account && (
            <div>
              <label className="block text-sm text-zinc-400 mb-1">{channelText.modal.typeLabel}</label>
              <select
                value={type}
                onChange={(e) => handleTypeChange(e.target.value as ChannelType)}
                className="w-full px-3 py-2 bg-zinc-700 border border-zinc-700 rounded-lg text-zinc-200 text-sm focus:outline-hidden focus:border-badge-accent"
              >
                {channelTypes.map((ct) => (
                  <option key={ct.type} value={ct.type}>
                    {ct.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label className="block text-sm text-zinc-400 mb-1">{channelText.modal.privacyModeLabel}</label>
            <select
              value={privacyMode}
              onChange={(e) => setPrivacyMode(e.target.value as ChannelPrivacyMode)}
              className="w-full px-3 py-2 bg-zinc-700 border border-zinc-700 rounded-lg text-zinc-200 text-sm focus:outline-hidden focus:border-badge-accent"
            >
              {privacyModeOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <p className="mt-1 text-xs text-zinc-500">
              {getChannelPrivacyModeCopy(privacyMode, privacyModeOptions).description}
            </p>
          </div>

          {/* HTTP API 配置 */}
          {type === 'http-api' && (
            <>
              <FormField label={channelText.modal.portLabel} error={errors.port} htmlFor={`${formId}-port`}>
                <Input ref={portInputRef} type="number" value={apiPort}
                  onChange={(e) => updateField('port', setApiPort)(e.target.value)}
                  placeholder="8080" min={1} max={65535} />
              </FormField>
              <div>
                <label className="block text-sm text-zinc-400 mb-1">
                  {t.settings.model.connection.apiKey}
                  <button
                    type="button"
                    onClick={() => setShowSecrets(!showSecrets)}
                    className="ml-2 text-zinc-500 hover:text-zinc-400"
                  >
                    {showSecrets ? <EyeOff className="w-3 h-3 inline" /> : <Eye className="w-3 h-3 inline" />}
                  </button>
                </label>
                <input
                  type={showSecrets ? 'text' : 'password'}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  className="w-full px-3 py-2 bg-zinc-700 border border-zinc-700 rounded-lg text-zinc-200 text-sm focus:outline-hidden focus:border-badge-accent"
                  placeholder={hasHttpCredential ? channelText.modal.credentialSet : channelText.modal.apiKeyPlaceholder}
                />
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id="enableCors"
                  checked={enableCors}
                  onChange={(e) => setEnableCors(e.target.checked)}
                  className="rounded border-zinc-600"
                />
                <label htmlFor="enableCors" className="text-sm text-zinc-400">
                  {channelText.modal.enableCors}
                </label>
              </div>
            </>
          )}

          {/* 飞书 / Lark 配置 */}
          {(type === 'feishu' || type === 'lark') && (
            <>
              <ChannelRequiredField
                label="App ID"
                error={errors.appId}
                id={`${formId}-app-id`}
                inputRef={appIdInputRef}
                value={appId}
                onChange={updateField('appId', setAppId)}
                placeholder="cli_xxxxxxxxxx"
              />
              <ChannelRequiredField
                label={channelText.modal.appSecretLabel}
                required={!hasAppCredential}
                placeholder={hasAppCredential ? channelText.modal.credentialSet : undefined}
                error={errors.appCredential}
                id={`${formId}-app-secret`}
                inputRef={appSecretInputRef}
                value={appSecret}
                onChange={updateField('appCredential', setAppSecret)}
                type={showSecrets ? 'text' : 'password'}
                showSensitiveValue={showSecrets}
                onToggleSensitiveValue={() => setShowSecrets(!showSecrets)}
                showSensitiveValueLabel={channelText.modal.showSensitiveValue}
                hideSensitiveValueLabel={channelText.modal.hideSensitiveValue}
              />
              <div className="rounded-lg border border-zinc-700 bg-zinc-800 p-3">
                <label className="flex items-center gap-2 text-sm text-zinc-300">
                  <input
                    type="checkbox"
                    checked={useWebSocket}
                    onChange={(event) => setUseWebSocket(event.target.checked)}
                    className="rounded border-zinc-600"
                  />
                  {channelText.modal.webSocketLabel}
                </label>
                <p className="mt-1 text-xs text-zinc-500">{channelText.modal.webSocketHint}</p>
              </div>
              <div>
                <label className="block text-sm text-zinc-400 mb-1">{channelText.modal.outboundTargetsLabel}</label>
                <input
                  type="text"
                  value={outboundTargets}
                  onChange={(event) => setOutboundTargets(event.target.value)}
                  className="w-full px-3 py-2 bg-zinc-700 border border-zinc-700 rounded-lg text-zinc-200 text-sm focus:outline-hidden focus:border-badge-accent"
                  placeholder={channelText.modal.outboundTargetsPlaceholder}
                />
                <p className="mt-1 text-xs text-badge-warning">{channelText.modal.outboundTargetsHint}</p>
              </div>
              {type === 'feishu' && (
                <section className="space-y-1 rounded-lg border border-zinc-700 p-3" aria-label={channelText.modal.permissionChecklistTitle}>
                  <h4 className="text-sm text-zinc-300">{channelText.modal.permissionChecklistTitle}</h4>
                  <ul className="list-inside list-disc text-xs text-zinc-400">
                    <li>{channelText.modal.groupListenPermission}</li>
                  </ul>
                  <p className="text-xs text-zinc-400">{channelText.modal.groupListenPermissionPath}</p>
                </section>
              )}
              {!useWebSocket && (
                <>
                  <div>
                    <label className="block text-sm text-zinc-400 mb-1">{channelText.modal.encryptKeyLabel}</label>
                    <Input
                      type={showSecrets ? 'text' : 'password'}
                      value={encryptKey}
                      placeholder={larkLikeConfig?.encryptKey === CHANNEL_CREDENTIAL_PLACEHOLDER ? channelText.modal.credentialSet : undefined}
                      onChange={(e) => setEncryptKey(e.target.value)}
                      className="w-full px-3 py-2 bg-zinc-700 border border-zinc-700 rounded-lg text-zinc-200 text-sm focus:outline-hidden focus:border-badge-accent"
                    />
                  </div>
                  <div>
                    <label className="block text-sm text-zinc-400 mb-1">{channelText.modal.verificationTokenLabel}</label>
                    <Input
                      type={showSecrets ? 'text' : 'password'}
                      value={verificationToken}
                      placeholder={larkLikeConfig?.verificationToken === CHANNEL_CREDENTIAL_PLACEHOLDER ? channelText.modal.credentialSet : undefined}
                      onChange={(e) => setVerificationToken(e.target.value)}
                      className="w-full px-3 py-2 bg-zinc-700 border border-zinc-700 rounded-lg text-zinc-200 text-sm focus:outline-hidden focus:border-badge-accent"
                    />
                  </div>
                  <FormField label={channelText.modal.webhookPortLabel} error={errors.port} htmlFor={`${formId}-port`}>
                    <Input ref={portInputRef} type="number" value={webhookPort}
                      onChange={(e) => updateField('port', setWebhookPort)(e.target.value)}
                      placeholder="3200" min={1} max={65535} />
                  </FormField>
                  <div className="p-3 bg-zinc-800 rounded-lg border border-zinc-700">
                    <p className="text-xs text-zinc-400">
                      <strong className="text-zinc-400">{channelText.modal.configTipsTitle}</strong>
                    </p>
                    <ol className="text-xs text-zinc-500 mt-1 space-y-1 list-decimal list-inside">
                      <li>{channelText.modal.larkLocalWebhookPrefix}<code className="text-badge-accent">http://localhost:{webhookPort}/webhook/feishu</code></li>
                      <li>{channelText.modal.ngrokPrefix}<code className="text-badge-accent">ngrok http {webhookPort}</code></li>
                      <li>
                        {channelText.modal.callbackUrlPrefix}
                        {type === 'lark' ? channelText.modal.larkCallbackPlatform : channelText.modal.feishuCallbackPlatform}
                        {channelText.modal.callbackUrlSuffix}
                      </li>
                    </ol>
                  </div>
                </>
              )}
            </>
          )}

          {/* Telegram 配置 */}
          {type === 'telegram' && (
            <>
              <ChannelRequiredField
                label={channelText.modal.botTokenLabel}
                required={!hasBotToken}
                error={errors.botToken}
                id={`${formId}-bot-token`}
                inputRef={botTokenInputRef}
                value={botToken}
                onChange={updateField('botToken', setBotToken)}
                type={showSecrets ? 'text' : 'password'}
                showSensitiveValue={showSecrets}
                onToggleSensitiveValue={() => setShowSecrets(!showSecrets)}
                showSensitiveValueLabel={channelText.modal.showToken}
                hideSensitiveValueLabel={channelText.modal.hideToken}
                placeholder={hasBotToken ? channelText.modal.credentialSet : channelText.modal.botTokenPlaceholder}
              />
              <div>
                <label className="block text-sm text-zinc-400 mb-1">{channelText.modal.proxyUrlLabel}</label>
                <input
                  type="text"
                  value={tgProxyUrl}
                  onChange={(e) => setTgProxyUrl(e.target.value)}
                  className="w-full px-3 py-2 bg-zinc-700 border border-zinc-700 rounded-lg text-zinc-200 text-sm focus:outline-hidden focus:border-badge-accent"
                  placeholder={channelText.modal.proxyUrlPlaceholder}
                />
              </div>
              <div>
                <label className="block text-sm text-zinc-400 mb-1">{channelText.modal.fallbackProxyUrlLabel}</label>
                <input
                  type="text"
                  value={tgFallbackProxy}
                  onChange={(e) => setTgFallbackProxy(e.target.value)}
                  className="w-full px-3 py-2 bg-zinc-700 border border-zinc-700 rounded-lg text-zinc-200 text-sm focus:outline-hidden focus:border-badge-accent"
                  placeholder={channelText.modal.fallbackProxyUrlPlaceholder}
                />
              </div>
              <div>
                <label className="block text-sm text-zinc-400 mb-1">{channelText.modal.allowedUserIdsLabel}</label>
                <input
                  type="text"
                  value={tgAllowedUserIds}
                  onChange={(e) => setTgAllowedUserIds(e.target.value)}
                  className="w-full px-3 py-2 bg-zinc-700 border border-zinc-700 rounded-lg text-zinc-200 text-sm focus:outline-hidden focus:border-badge-accent"
                  aria-describedby="telegram-allowed-users-hint" placeholder={channelText.modal.allowedUserIdsPlaceholder}
                /><p id="telegram-allowed-users-hint" className="mt-1 text-xs text-zinc-500 break-words">{channelText.modal.allowedUserIdsHint}</p>
              </div>
              <label className="block text-sm text-zinc-400">
                {channelText.modal.telegramTargets}
                <input value={outboundTargets} onChange={event => setOutboundTargets(event.target.value)}
                  className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-700 px-3 py-2 text-zinc-200" />
                <span className="text-xs">{channelText.modal.telegramTargetsHint}</span>
              </label>
              <div>
                <label className="block text-sm text-zinc-400 mb-1">
                  {channelText.modal.groupAccessModeLabel}
                  <select
                    value={tgGroupAccessMode}
                    onChange={(e) => setTgGroupAccessMode(e.target.value as 'allowlist' | 'all_members')}
                    className="mt-1 block w-full px-3 py-2 bg-zinc-700 border border-zinc-700 rounded-lg text-zinc-200 text-sm focus:outline-hidden focus:border-badge-accent"
                  >
                    <option value="allowlist">{channelText.modal.groupAccessModeAllowlist}</option>
                    <option value="all_members">{channelText.modal.groupAccessModeAllMembers}</option>
                  </select>
                </label>
                <p className="text-xs text-zinc-500 mt-1">{channelText.modal.groupAccessModeHint}</p>
                <TelegramGroupAccessPrerequisite mode={tgGroupAccessMode} />
              </div>
              <div className="p-3 bg-zinc-800 rounded-lg border border-zinc-700">
                <p className="text-xs text-zinc-400">
                  <strong className="text-zinc-400">{channelText.modal.configTipsTitle}</strong>
                </p>
                <ol className="text-xs text-zinc-500 mt-1 space-y-1 list-decimal list-inside">
                  <li>{channelText.modal.telegramTipSearchPrefix}<code className="text-badge-accent">@BotFather</code>{channelText.modal.telegramTipSearchSuffix}</li>
                  <li>{channelText.modal.telegramTipNewBotPrefix}<code className="text-badge-accent">/newbot</code>{channelText.modal.telegramTipNewBotSuffix}</li>
                  <li>{channelText.modal.telegramTipProxy}</li>
                  <li>{channelText.modal.telegramTipLongPolling}</li>
                </ol>
              </div>
            </>
          )}

        </form>
    </Modal>
  );
};

// ============================================================================
// Main Component
// ============================================================================

export const ChannelsSettings: React.FC = () => {
  const { t } = useI18n();
  const channelText = t.settings.channels;
  const webOnlyNote = isWebMode() ? t.settings.webModeBanner.channelsManageDesktopOnly : undefined;
  const statusFilters = channelText.statusFilters as ChannelStatusFilterOption[];
  const [accounts, setAccounts] = useState<ChannelAccount[]>([]);
  const [channelTypes, setChannelTypes] = useState<ChannelTypeInfo[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [showModal, setShowModal] = useState(false);
  const [editingAccount, setEditingAccount] = useState<ChannelAccount | undefined>();
  const [connectingId, setConnectingId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<ChannelStatusFilter>('all');
  const [query, setQuery] = useState('');
  const getStatusFilterLabel = (value: ChannelStatusFilter): string =>
    statusFilters.find((filter) => filter.value === value)?.label ?? value;

  // 自动清除成功消息
  useEffect(() => {
    if (message?.type === 'success') {
      const timer = setTimeout(() => setMessage(null), 3000);
      return () => clearTimeout(timer);
    }
  }, [message]);

  const loadData = async () => {
    try {
      const [accountsResult, typesResult] = await Promise.all([
        ipcService.invoke(IPC_CHANNELS.CHANNEL_LIST_ACCOUNTS),
        ipcService.invoke(IPC_CHANNELS.CHANNEL_GET_TYPES),
      ]);
      setAccounts(accountsResult || []);
      setChannelTypes(typesResult || []);
    } catch (error) {
      logger.error('Failed to load channel data', error);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadData();

    // 监听账号变化
    const removeAccountsListener = ipcService.on(
      IPC_CHANNELS.CHANNEL_ACCOUNTS_CHANGED,
      // SSE 传输会展开数组参数，统一走 normalize（类型签名是单数组，此处单点 cast）
      ((...args: unknown[]) => setAccounts(normalizeChannelAccountsPayload(...args))) as (accounts: ChannelAccount[]) => void
    );

    // 监听状态变化
    const removeStatusListener = ipcService.on(
      IPC_CHANNELS.CHANNEL_ACCOUNT_STATUS_CHANGED,
      ({ accountId, status, error }) => {
        setAccounts((prev) =>
          prev.map((a) =>
            a.id === accountId ? { ...a, status: status as ChannelAccount['status'], errorMessage: error } : a
          )
        );
        setConnectingId(null);
      }
    );

    return () => {
      removeAccountsListener?.();
      removeStatusListener?.();
    };
  }, []);

  const handleAdd = () => {
    setEditingAccount(undefined);
    setShowModal(true);
  };

  const handleEdit = (account: ChannelAccount) => {
    setEditingAccount(account);
    setShowModal(true);
  };

  const handleSave = async (data: { name: string; type: ChannelType; config: ChannelAccountConfig }) => {
    try {
      if (editingAccount) {
        const account = await ipcService.invoke(IPC_CHANNELS.CHANNEL_UPDATE_ACCOUNT, {
          id: editingAccount.id,
          name: data.name,
          config: data.config,
        });
        if (!account) throw new Error('Channel account update failed');
        setMessage({ type: 'success', text: channelText.toast.updated });
      } else {
        const account = await ipcService.invoke(IPC_CHANNELS.CHANNEL_ADD_ACCOUNT, data);
        if (!account) throw new Error('Channel account creation failed');
        setMessage({ type: 'success', text: channelText.toast.added });
      }
      setShowModal(false);
      await loadData();
    } catch {
      setMessage({ type: 'error', text: channelText.toast.operationFailed });
    }
  };

  const handleDelete = async (accountId: string) => {
    if (!await requestConfirm({ title: t.confirmPrompts.deleteChannel, confirmText: t.common.delete, variant: 'danger',
      message: channelText.toast.deleteConfirm,
    })) return;

    try {
      await ipcService.invoke(IPC_CHANNELS.CHANNEL_DELETE_ACCOUNT, accountId);
      setMessage({ type: 'success', text: channelText.toast.deleted });
      await loadData();
    } catch {
      setMessage({ type: 'error', text: channelText.toast.deleteFailed });
    }
  };

  const handleToggleConnection = async (account: ChannelAccount) => {
    setConnectingId(account.id);
    try {
      if (account.status === 'connected') {
        await ipcService.invoke(IPC_CHANNELS.CHANNEL_DISCONNECT_ACCOUNT, account.id);
      } else {
        await ipcService.invoke(IPC_CHANNELS.CHANNEL_CONNECT_ACCOUNT, account.id);
      }
    } catch {
      setMessage({ type: 'error', text: channelText.toast.operationFailed });
      setConnectingId(null);
    }
  };

  const getStatusColor = (status: ChannelAccount['status']): string => {
    switch (status) {
      case 'connected':
        return 'text-badge-success';
      case 'connecting':
        return 'text-badge-warning';
      case 'error':
        return 'text-badge-danger';
      default:
        return 'text-zinc-400';
    }
  };

  const getStatusText = (status: ChannelAccount['status']): string => {
    switch (status) {
      case 'connected':
        return getStatusFilterLabel('connected');
      case 'connecting':
        return getStatusFilterLabel('connecting');
      case 'error':
        return channelText.status.error;
      default:
        return getStatusFilterLabel('disconnected');
    }
  };

  const getTypeIcon = (type: ChannelType) => {
    switch (type) {
      case 'http-api':
        return <Globe className="w-4 h-4 text-badge-accent" />;
      case 'feishu':
        return <MessageSquare className="w-4 h-4 text-badge-info" />;
      case 'lark':
        return <MessageSquare className="w-4 h-4 text-badge-success" />;
      case 'telegram':
        return <MessageSquare className="w-4 h-4 text-badge-info" />;
      default:
        return <MessageSquare className="w-4 h-4 text-zinc-400" />;
    }
  };

  const statusSummary = getChannelStatusSummary(accounts);
  const filteredAccounts = filterChannelAccounts({
    accounts,
    channelTypes,
    statusFilter,
    query,
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="w-6 h-6 animate-spin text-zinc-400" />
      </div>
    );
  }

  return (
    <SettingsPage
      title={t.settings.tabs.channels}
      description={channelText.description}
    >
      <WebModeBanner />
      <CompanionSection />

      <SettingsSection
        title={channelText.lowDistraction.title}
        description={channelText.lowDistraction.description}
      >
        <div className="rounded-lg border border-zinc-800 bg-zinc-900/45 p-3 text-xs leading-relaxed text-zinc-400">
          {channelText.lowDistraction.body}
        </div>
      </SettingsSection>

      <SettingsSection
        title={channelText.accounts.title}
        description={webOnlyNote}
        actions={(
          <Button
            size="sm"
            disabled={isWebMode()}
            title={webOnlyNote}
            onClick={handleAdd}
            variant="primary"
            leftIcon={<Plus className="w-3 h-3" />}
          >
            {channelText.modal.addTitle}
          </Button>
        )}
      >
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            <ChannelSummaryTile label={channelText.summary.total} value={statusSummary.total} />
            <ChannelSummaryTile label={getStatusFilterLabel('connected')} value={statusSummary.connected} tone="success" />
            <ChannelSummaryTile label={getStatusFilterLabel('connecting')} value={statusSummary.connecting} tone="warning" />
            <ChannelSummaryTile label={getStatusFilterLabel('error')} value={statusSummary.error} tone="danger" />
            <ChannelSummaryTile label={getStatusFilterLabel('disconnected')} value={statusSummary.disconnected} />
          </div>

          <div className="flex flex-col gap-2 rounded-lg border border-zinc-800 bg-zinc-900/50 p-3">
            <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
              <div className="relative w-full lg:max-w-xs">
                <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={channelText.searchPlaceholder}
                  className="h-8 w-full rounded-md border border-zinc-800 bg-zinc-950/70 pl-8 pr-3 text-sm text-zinc-200 outline-hidden transition-colors placeholder:text-zinc-600 focus:border-zinc-600"
                />
              </div>
              <div className="flex flex-wrap gap-1.5">
                {statusFilters.map((filter) => (
                  <ChannelFilterButton
                    key={filter.value}
                    active={statusFilter === filter.value}
                    onClick={() => setStatusFilter(filter.value)}
                  >
                    {filter.label}
                  </ChannelFilterButton>
                ))}
              </div>
            </div>

            <div className="text-xs text-zinc-500">
              {channelText.currentShowingPrefix}{filteredAccounts.length}{channelText.currentShowingMiddle}{accounts.length}{channelText.currentShowingSuffix}
            </div>
          </div>

          {accounts.length === 0 ? (
            <div className="rounded-lg border border-dashed border-zinc-700 bg-zinc-900/60 p-8 text-center">
              <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-lg bg-zinc-800 text-zinc-400">
                <MessageSquare className="h-5 w-5" />
              </div>
              <div className="mt-3 text-sm font-medium text-zinc-200">{channelText.empty.title}</div>
              <div className="mt-1 text-xs text-zinc-500">
                {channelText.empty.description}
              </div>
              <Button
                className="mt-4"
                size="sm"
                disabled={isWebMode()}
                title={webOnlyNote}
                onClick={handleAdd}
                variant="primary"
                leftIcon={<Plus className="w-3 h-3" />}
              >
                {channelText.modal.addTitle}
              </Button>
            </div>
          ) : filteredAccounts.length === 0 ? (
            <div className="rounded-lg bg-zinc-800 p-6 text-center text-sm text-zinc-400">
              {channelText.empty.noMatches}
            </div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-zinc-800">
              <div className="min-w-[842px]">
                <div className="grid grid-cols-[minmax(200px,1.5fr)_120px_150px_minmax(140px,1fr)_232px] items-center border-b border-zinc-800 bg-zinc-900/80 px-3 py-2 text-xs font-medium text-zinc-500">
                  <div>{channelText.table.account}</div>
                  <div>{channelText.table.type}</div>
                  <div>{channelText.table.status}</div>
                  <div>{channelText.table.config}</div>
                  <div className="text-right">{channelText.table.actions}</div>
                </div>

                {filteredAccounts.map((account) => (
                  <div key={account.id} className="border-b border-zinc-800 bg-zinc-900/30 last:border-b-0 hover:bg-zinc-800/50" data-testid="channel-account-row">
                    <div className="grid min-h-[72px] grid-cols-[minmax(200px,1.5fr)_120px_150px_minmax(140px,1fr)_232px] items-center px-3 py-3" data-testid="channel-account-grid-row">
                      <div className="flex min-w-0 items-center gap-3">
                        {getTypeIcon(account.type)}
                        <div className="min-w-0">
                          <div className="truncate text-sm font-medium text-zinc-200">{account.name}</div>
                        </div>
                      </div>

                      <div>
                        <span className="shrink-0 whitespace-nowrap inline-flex h-6 items-center rounded-md bg-zinc-800 px-2 text-xs text-zinc-300">
                          {getChannelTypeLabel(account.type, channelTypes, channelText.typeNames)}
                        </span>
                      </div>

                      <div className="min-w-0" data-testid="channel-account-status">
                        <div className={`text-sm font-medium ${getStatusColor(account.status)}`}>
                          {getStatusText(account.status)}
                        </div>
                        {account.errorMessage && (
                          <div className="mt-1 whitespace-pre-wrap break-words text-xs text-badge-danger" title={account.errorMessage}>
                            {account.errorMessage}
                          </div>
                        )}
                        <TelegramPrivacyModeBadge account={account} />
                        <FeishuLastInboundLine account={account} />
                      </div>

                      <div className="min-w-0 text-xs text-zinc-400">
                        <div className="truncate">{getChannelConfigSummary(account, channelText.configSummary)}</div>
                        {account.config.type === 'http-api' && account.config.apiKey === CHANNEL_CREDENTIAL_PLACEHOLDER && (
                          <ChannelHttpApiKey accountId={account.id} onResult={setMessage} />
                        )}
                      </div>

                      <div className="flex flex-wrap items-center justify-end gap-1.5">
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={isWebMode()}
                          title={webOnlyNote}
                          onClick={() => handleToggleConnection(account)}
                          loading={connectingId === account.id}
                          leftIcon={
                            account.status === 'connected' ? (
                              <PowerOff className="w-3 h-3" />
                            ) : (
                              <Power className="w-3 h-3" />
                            )
                          }
                        >
                          {account.status === 'connected' ? channelText.actions.disconnect : channelText.actions.connect}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={isWebMode()}
                          title={webOnlyNote}
                          onClick={() => handleEdit(account)}
                          leftIcon={<Edit className="w-3 h-3" />}
                        >
                          {channelText.actions.edit}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={isWebMode()}
                          title={webOnlyNote}
                          onClick={() => handleDelete(account.id)}
                          leftIcon={<Trash2 className="w-3 h-3 text-badge-danger" />}
                        >
                          {channelText.actions.delete}
                        </Button>
                      </div>
                    </div>
                    <div className="space-y-2 px-3 pb-3 empty:hidden" data-testid="channel-account-warnings">
                      {needsApprovalCardSecurityConfig(account) && <ChannelAccountWarningStrip body={channelText.modal.approvalCardSecurityWarning} />}
                      <TelegramPrivacyModeHint account={account} />
                      <FeishuSharedAppHint account={account} />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </SettingsSection>

      {/* Message */}
      {message && (
        <div
          className={`flex items-center gap-2 p-3 rounded-lg ${
            message.type === 'success' ? 'bg-green-500/10 text-badge-success' : 'bg-red-500/10 text-badge-danger'
          }`}
        >
          {message.type === 'success' ? (
            <CheckCircle className="w-4 h-4" />
          ) : (
            <AlertCircle className="w-4 h-4" />
          )}
          <span className="text-sm">{message.text}</span>
        </div>
      )}

      <SettingsDetails
        title={channelText.details.title}
        description={channelText.details.description}
      >
        <div className="text-xs text-zinc-400 leading-relaxed space-y-2">
          <p>
            <strong>{channelText.details.httpApiTitle}</strong> {channelText.details.httpApiBody}
            {channelText.details.httpApiAuth}
          </p>
          <p>
            <strong>{channelText.details.feishuTitle}</strong> {channelText.details.feishuBody}
            {channelText.details.feishuAuth}
          </p>
          <p>
            <strong>{channelText.details.larkTitle}</strong> {channelText.details.larkBody}
            {channelText.details.larkAuth}
          </p>
          <p>
            <strong>{channelText.details.telegramTitle}</strong> {channelText.details.telegramBody}
            {channelText.details.telegramAuth}
          </p>
        </div>
      </SettingsDetails>

      {/* Modal */}
      {showModal && (
        <ChannelModal
          account={editingAccount}
          channelTypes={channelTypes}
          onSave={handleSave}
          onClose={() => setShowModal(false)}
        />
      )}
    </SettingsPage>
  );
};
