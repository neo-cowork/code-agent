import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ExternalLink,
  KeyRound,
  Loader2,
  PlugZap,
  ShieldCheck,
} from 'lucide-react';
import { IPC_DOMAINS } from '@shared/ipc';
import type {
  AgentPointerEvent,
  BrowserCookieImportResult,
  BrowserProfileDescriptor,
  ManagedBrowserAccountStateSummary,
  ManagedBrowserExternalBridgeState,
  ManagedBrowserSessionState,
} from '@shared/contract/desktop';
import { useComposerStore } from '../../../stores/composerStore';
import { useSessionStore } from '../../../stores/sessionStore';
import { useI18n } from '../../../hooks/useI18n';
import type { Language } from '../../../i18n';
import {
  browserSurfaceCopy,
  renderBrowserSurfaceError,
  renderBrowserSurfaceNotice,
  type BrowserSurfaceErrorCode,
  type BrowserSurfaceNoticeCode,
} from '../../../i18n/browserWorkbenchCopy';
import { formatPathForDisplay } from '../../../utils/formatPathForDisplay';
import { useWorkbenchBrowserSession } from '../../../hooks/useWorkbenchBrowserSession';
import { useLiveAgentPointer } from '../../../hooks/useLiveAgentPointer';
import { buildBrowserWorkbenchStatusRows } from '../../../utils/workbenchPresentation';
import ipcService from '../../../services/ipcService';
import { AgentPointerPreviewCard, AgentPointerTimelineList } from '../../workbench/AgentPointerOverlay';
import { requestConfirm } from '../../../services/confirmPrompt';

interface AccountRefreshResult {
  accountState: ManagedBrowserAccountStateSummary;
  session: ManagedBrowserSessionState;
}

type BusyAction =
  | 'open'
  | 'launch'
  | 'refresh'
  | 'close'
  | 'startRelay'
  | 'stopRelay'
  | 'openExtension'
  | 'listProfiles'
  | 'importProfile'
  | 'clearCookies';

interface ProfileImportIpcResult {
  result: BrowserCookieImportResult;
  session: ManagedBrowserSessionState;
}

interface AccountClearResult {
  accountState: ManagedBrowserAccountStateSummary;
  session: ManagedBrowserSessionState;
}

class BrowserSurfaceLocalError extends Error {
  constructor(readonly errorCode: Exclude<BrowserSurfaceErrorCode['code'], 'host_message'>) {
    super(errorCode);
  }
}

function summarizeProfilePath(profileDir: string): string {
  if (!profileDir) return '—';
  const parts = profileDir.split(/[/\\]/).filter(Boolean);
  return parts.slice(-3).join('/') || profileDir;
}

function getBridgeLabel(
  bridge: ManagedBrowserExternalBridgeState | null | undefined,
  language: Language,
): string {
  const labels = browserSurfaceCopy[language].bridgeStatus;
  if (!bridge) return labels.unknown;
  switch (bridge.status) {
    case 'connected':
      return labels.connected;
    case 'listening':
      return labels.listening;
    case 'stopped':
      return labels.stopped;
    case 'error':
      return labels.error;
    case 'unsupported':
    default:
      return labels.unavailable;
  }
}

function getStatusClass(ready: boolean): string {
  return ready ? 'text-badge-success' : 'text-badge-warning';
}

// 浏览器操作内容组件：嵌进「本机操作」合并页（features/localOps/LocalOpsPage）的浏览器 tab，
// 不再自带 FullScreenPage 外壳；页面标题与关闭由外层页头负责。
export const BrowserSurfaceContent: React.FC = () => {
  const setBrowserSessionMode = useComposerStore((state) => state.setBrowserSessionMode);
  const currentSessionId = useSessionStore((state) => state.currentSessionId);
  const { t, language } = useI18n();
  const copy = browserSurfaceCopy[language];
  const cookieCopy = t.workbenchTabs.agentWindow;
  const browserSession = useWorkbenchBrowserSession(true);
  const [url, setUrl] = useState('https://www.google.com/');
  const [busyAction, setBusyAction] = useState<BusyAction | null>(null);
  const [error, setError] = useState<BrowserSurfaceErrorCode | null>(null);
  const [notice, setNotice] = useState<BrowserSurfaceNoticeCode | null>(null);
  const [profiles, setProfiles] = useState<BrowserProfileDescriptor[]>([]);
  const [profilesLoaded, setProfilesLoaded] = useState(false);
  const [selectedProfileKey, setSelectedProfileKey] = useState<string | null>(null);
  const [selectedDomains, setSelectedDomains] = useState<string[]>([]);
  const [lastImport, setLastImport] = useState<BrowserCookieImportResult | null>(null);
  const livePointer = useLiveAgentPointer('browser');

  const managedRows = useMemo(
    () => buildBrowserWorkbenchStatusRows({ mode: 'managed', browserSession }),
    [browserSession],
  );
  const accountState = browserSession.managedSession.accountState || browserSession.preview?.accountState || null;
  const bridge = browserSession.managedSession.externalBridge || browserSession.preview?.externalBridge || null;

  const run = useCallback(async (action: BusyAction, fn: () => Promise<void>) => {
    setBusyAction(action);
    setError(null);
    setNotice(null);
    try {
      await fn();
      await browserSession.refresh();
    } catch (err) {
      if (err instanceof BrowserSurfaceLocalError) {
        setError({ code: err.errorCode });
      } else if (err instanceof Error && err.message) {
        setError({ code: 'host_message', message: err.message });
      } else {
        setError({ code: 'action_failed' });
      }
    } finally {
      setBusyAction(null);
    }
  }, [browserSession]);

  const handleOpen = useCallback(() => run('open', async () => {
    setBrowserSessionMode('managed');
    await ipcService.invokeDomain<ManagedBrowserSessionState>(
      IPC_DOMAINS.DESKTOP,
      'openManagedBrowserUrl',
      {
        url,
        mode: 'visible',
        profileMode: 'isolated',
        ...(currentSessionId ? { conversationId: currentSessionId } : {}),
      },
    );
    setNotice({ code: 'opened_isolated' });
  }), [currentSessionId, run, setBrowserSessionMode, url]);

  const handleLaunch = useCallback(() => run('launch', async () => {
    setBrowserSessionMode('managed');
    await ipcService.invokeDomain<ManagedBrowserSessionState>(
      IPC_DOMAINS.DESKTOP,
      'ensureManagedBrowserSession',
      {
        mode: 'visible',
        profileMode: 'isolated',
        ...(currentSessionId ? { conversationId: currentSessionId } : {}),
      },
    );
    setNotice({ code: 'launched' });
  }), [currentSessionId, run, setBrowserSessionMode]);

  const handleRefreshAccount = useCallback(() => run('refresh', async () => {
    await ipcService.invokeDomain<AccountRefreshResult>(
      IPC_DOMAINS.DESKTOP,
      'refreshManagedBrowserAccountState',
    );
    setNotice({ code: 'account_refreshed' });
  }), [run]);

  const handleCloseBrowser = useCallback(() => run('close', async () => {
    await ipcService.invokeDomain<ManagedBrowserSessionState>(
      IPC_DOMAINS.DESKTOP,
      'closeManagedBrowserSession',
      currentSessionId ? { conversationId: currentSessionId } : undefined,
    );
    setNotice({ code: 'closed' });
  }), [currentSessionId, run]);

  const handleStartRelay = useCallback(() => run('startRelay', async () => {
    await ipcService.invokeDomain<ManagedBrowserExternalBridgeState>(
      IPC_DOMAINS.DESKTOP,
      'startBrowserRelay',
    );
    setNotice({ code: 'relay_started' });
  }), [run]);

  const handleStopRelay = useCallback(() => run('stopRelay', async () => {
    await ipcService.invokeDomain<ManagedBrowserExternalBridgeState>(
      IPC_DOMAINS.DESKTOP,
      'stopBrowserRelay',
    );
    setNotice({ code: 'relay_stopped' });
  }), [run]);

  const handleOpenExtension = useCallback(() => run('openExtension', async () => {
    await ipcService.invokeDomain<ManagedBrowserExternalBridgeState>(
      IPC_DOMAINS.DESKTOP,
      'openBrowserRelayExtensionDirectory',
    );
    setNotice({ code: 'extension_opened' });
  }), [run]);

  const handleOpenFullDiskAccess = useCallback(() => {
    void ipcService.invokeDomain(
      IPC_DOMAINS.DESKTOP,
      'openFullDiskAccessSettings',
    ).catch((err) => {
      setError(
        err instanceof Error && err.message
          ? { code: 'host_message', message: err.message }
          : { code: 'action_failed' },
      );
    });
  }, []);

  const handleListProfiles = useCallback(() => run('listProfiles', async () => {
    const list = await ipcService.invokeDomain<BrowserProfileDescriptor[]>(
      IPC_DOMAINS.DESKTOP,
      'listBrowserProfiles',
    );
    const resolved = Array.isArray(list) ? list : [];
    setProfiles(resolved);
    setProfilesLoaded(true);
    const firstAvailable = resolved.find((item) => item.available);
    if (firstAvailable) {
      setSelectedProfileKey(`${firstAvailable.source}::${firstAvailable.profileId}`);
    }
    setSelectedDomains([]);
    setNotice({ code: 'profiles_scanned', count: resolved.length });
  }), [run]);

  const importProfileWithDomains = useCallback((domainAllowlist: string[]) => run('importProfile', async () => {
    const selected = profiles.find((item) => `${item.source}::${item.profileId}` === selectedProfileKey);
    if (!selected) {
      throw new BrowserSurfaceLocalError('select_profile_required');
    }
    if (!selected.available) {
      if (selected.unavailableMessage) {
        throw new Error(selected.unavailableMessage);
      }
      throw new BrowserSurfaceLocalError('profile_unavailable');
    }
    if (domainAllowlist.length === 0) {
      throw new BrowserSurfaceLocalError('domain_required');
    }
    setBrowserSessionMode('managed');
    const response = await ipcService.invokeDomain<ProfileImportIpcResult>(
      IPC_DOMAINS.DESKTOP,
      'importBrowserProfileCookies',
      {
        source: selected.source,
        profileId: selected.profileId,
        domainAllowlist,
        userConfirmed: true,
      },
    );
    const result = response?.result;
    setLastImport(result || null);
    if (!result?.ok) {
      if (result?.failureMessage) {
        throw new Error(result.failureMessage);
      }
      throw new BrowserSurfaceLocalError('cookie_import_failed');
    }
    setNotice({
      code: 'cookies_imported',
      appName: selected.appName,
      profileName: selected.profileName,
      importedCookieCount: result.importedCookieCount,
      domainCount: result.domainCount,
    });
  }), [profiles, run, selectedProfileKey, setBrowserSessionMode]);

  const handleImportProfile = useCallback(() => {
    if (selectedDomains.length === 0) {
      setError({ code: 'domain_required' });
      return;
    }
    void importProfileWithDomains(selectedDomains);
  }, [importProfileWithDomains, selectedDomains]);

  const handleImportAllProfile = useCallback(async () => {
    const selected = profiles.find((item) => `${item.source}::${item.profileId}` === selectedProfileKey);
    const domains = selected?.cookieDomains?.map((entry) => entry.domain) || [];
    if (domains.length === 0) return;
    if (!await requestConfirm({
      title: t.confirmPrompts.importAllCookies,
      message: cookieCopy.importCookiesImportAllConfirm,
      confirmText: t.confirmPrompts.importAll,
      variant: 'warning',
    })) return;
    void importProfileWithDomains(domains);
  }, [cookieCopy.importCookiesImportAllConfirm, importProfileWithDomains, profiles, selectedProfileKey, t.confirmPrompts]);

  const handleClearCookies = useCallback(() => run('clearCookies', async () => {
    await ipcService.invokeDomain<AccountClearResult>(
      IPC_DOMAINS.DESKTOP,
      'clearManagedBrowserCookies',
    );
    setLastImport(null);
    setNotice({ code: 'cookies_cleared' });
  }), [run]);

  useEffect(() => {
    // Load profile catalog once when surface opens; failures stay quiet until user clicks refresh.
    void ipcService.invokeDomain<BrowserProfileDescriptor[]>(
      IPC_DOMAINS.DESKTOP,
      'listBrowserProfiles',
    ).then((list) => {
      setProfiles(Array.isArray(list) ? list : []);
      setProfilesLoaded(true);
      const firstAvailable = (Array.isArray(list) ? list : []).find((item) => item.available);
      if (firstAvailable) {
        setSelectedProfileKey(`${firstAvailable.source}::${firstAvailable.profileId}`);
      }
      setSelectedDomains([]);
    }).catch(() => {
      setProfilesLoaded(true);
    });
  }, []);

  const availableProfiles = useMemo(
    () => profiles.filter((item) => item.available),
    [profiles],
  );
  const permissionDeniedAppNames = useMemo(() => {
    const names: string[] = [];
    for (const profile of profiles) {
      if (profile.unavailableReason !== 'permission_denied') continue;
      if (!names.includes(profile.appName)) names.push(profile.appName);
    }
    return names;
  }, [profiles]);
  const selectedCookieDomains = availableProfiles.find(
    (item) => `${item.source}::${item.profileId}` === selectedProfileKey,
  )?.cookieDomains ?? [];

  const isBusy = (action: BusyAction) => busyAction === action;
  const bridgeReady = bridge?.status === 'connected';
  const browserReady = browserSession.managedSession.running;
  const lastTracePointer = browserSession.managedSession.lastTrace?.agentPointerEvent || null;
  const pointerPreview = useMemo<AgentPointerEvent>(() => ({
    ...(livePointer.event || livePointer.lastEvent || lastTracePointer || {
    id: 'browser-surface-pointer-preview',
    surface: 'browser',
    tone: browserReady ? 'browser' : 'idle',
    phase: browserReady ? 'click' : 'preview',
    coordSpace: 'surfacePreview',
    point: { x: browserReady ? 38 : 34, y: browserReady ? 42 : 38, unit: 'percent' },
    targetLabel: browserReady
      ? browserSession.managedSession.activeTab?.title || browserSession.managedSession.activeTab?.url || 'active tab'
      : 'launch browser',
    targetSource: 'fallback',
    traceId: browserSession.managedSession.lastTrace?.id || null,
    success: browserReady,
    }),
  }), [browserReady, browserSession.managedSession.activeTab?.title, browserSession.managedSession.activeTab?.url, browserSession.managedSession.lastTrace?.id, lastTracePointer, livePointer.event, livePointer.lastEvent]);

  const noticeText = notice ? renderBrowserSurfaceNotice(notice, language) : null;
  const errorText = error
    ? renderBrowserSurfaceError(error, language, cookieCopy.importCookiesDomainRequired)
    : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="browser-surface-content">
        <div className="flex-1 overflow-y-auto p-5">
          <div className="grid gap-3 lg:grid-cols-[minmax(0,1.2fr)_minmax(280px,0.8fr)]">
            <section className="rounded-lg border border-white/[0.08] bg-white/[0.02] p-3">
              <div className="mb-3 flex items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-medium text-zinc-200">{copy.managedTitle}</div>
                  <div className="text-[11px] text-zinc-500">{copy.managedSubtitle}</div>
                </div>
                <span className={`text-xs ${getStatusClass(browserReady)}`}>
                  {browserReady ? 'Running' : 'Stopped'}
                </span>
              </div>

              <div className="flex gap-2">
                <input
                  type="url"
                  value={url}
                  onChange={(event) => setUrl(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      void handleOpen();
                    }
                  }}
                  className="min-w-0 flex-1 rounded-md border border-white/[0.08] bg-zinc-900 px-3 py-2 text-sm text-zinc-100 outline-hidden transition-colors placeholder:text-zinc-600 focus:border-badge-info/40"
                  placeholder="https://example.com"
                />
                <button
                  type="button"
                  onClick={handleOpen}
                  disabled={Boolean(busyAction)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-badge-info/30 bg-sky-500/15 px-3 py-2 text-sm text-badge-info transition-colors hover:bg-sky-500/20 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {isBusy('open') ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ExternalLink className="h-3.5 w-3.5" />}
                  {copy.openButton}
                </button>
              </div>

              <div className="mt-3 flex flex-wrap gap-1.5">
                <BrowserActionButton busy={isBusy('launch')} disabled={Boolean(busyAction)} onClick={handleLaunch}>
                  {copy.launchVisibleButton}
                </BrowserActionButton>
                <BrowserActionButton busy={isBusy('refresh')} disabled={Boolean(busyAction) || !browserReady} onClick={handleRefreshAccount}>
                  {copy.refreshAccountButton}
                </BrowserActionButton>
                <BrowserActionButton busy={isBusy('close')} disabled={Boolean(busyAction) || !browserReady} onClick={handleCloseBrowser}>
                  {copy.closeBrowserButton}
                </BrowserActionButton>
              </div>

              <div className="mt-3 grid gap-x-4 gap-y-1.5 sm:grid-cols-2">
                {managedRows.length > 0 ? managedRows.map((row) => (
                  <div key={row.label} className="grid min-w-0 grid-cols-[72px,minmax(0,1fr)] gap-2 text-[11px]">
                    <span className="text-zinc-500">{row.label}</span>
                    <span className={`truncate ${row.tone === 'ready' ? 'text-badge-success' : row.tone === 'blocked' ? 'text-badge-warning' : 'text-zinc-300'}`} title={row.title || row.value}>
                      {row.value}
                    </span>
                  </div>
                )) : (
                  <div className="text-[11px] text-zinc-500">{copy.noSession}</div>
                )}
              </div>
            </section>

            <section className="rounded-lg border border-white/[0.08] bg-white/[0.02] p-3">
              <div className="mb-3 flex items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2 text-sm font-medium text-zinc-200">
                    <PlugZap className="h-3.5 w-3.5 text-badge-accent" />
                    Chrome Relay
                  </div>
                  <div className="text-[11px] text-zinc-500">{copy.relaySubtitle}</div>
                </div>
                <span className={`text-xs ${getStatusClass(bridgeReady)}`}>{getBridgeLabel(bridge, language)}</span>
              </div>

              <div className="space-y-1.5 text-[11px]">
                <InfoRow label={copy.portLabel} value={bridge?.port ? String(bridge.port) : copy.notStarted} />
                <InfoRow label={copy.tokenLabel} value={bridge?.tokenHint || copy.notGenerated} />
                <InfoRow label={copy.extensionLabel} value={bridge?.extensionPath ? copy.bundled : copy.notFound} title={bridge?.extensionPath ? formatPathForDisplay(bridge.extensionPath) : undefined} />
                <InfoRow label={copy.leasedLabel} value={String(bridge?.attachedTabCount || 0)} />
              </div>

              {bridge?.reason && (
                <div className="mt-2 rounded-md border border-white/[0.06] bg-black/10 px-2 py-1.5 text-[11px] leading-relaxed text-zinc-500">
                  {bridge.reason}
                </div>
              )}

              <div className="mt-3 flex flex-wrap gap-1.5">
                <BrowserActionButton busy={isBusy('startRelay')} disabled={Boolean(busyAction)} onClick={handleStartRelay}>
                  {copy.startRelayButton}
                </BrowserActionButton>
                <BrowserActionButton busy={isBusy('openExtension')} disabled={Boolean(busyAction) || !bridge?.extensionPath} onClick={handleOpenExtension}>
                  {copy.openExtensionButton}
                </BrowserActionButton>
                <BrowserActionButton busy={isBusy('stopRelay')} disabled={Boolean(busyAction) || bridge?.status === 'stopped'} onClick={handleStopRelay}>
                  {copy.stopButton}
                </BrowserActionButton>
              </div>

              <div className="mt-3 rounded-md border border-white/[0.06] bg-black/10 px-2 py-2 text-[11px] leading-relaxed text-zinc-500">
                {copy.relayWizard}
              </div>
            </section>

            <section className="lg:col-span-2 rounded-lg border border-white/[0.08] bg-white/[0.02] p-3">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2 text-sm font-medium text-zinc-200">
                    <KeyRound className="h-3.5 w-3.5 text-badge-warning" />
                    {copy.reuseLoginTitle}
                  </div>
                  <div className="text-[11px] text-zinc-500">
                    {copy.reuseLoginSubtitle}
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <BrowserActionButton busy={isBusy('listProfiles')} disabled={Boolean(busyAction)} onClick={handleListProfiles}>
                    {copy.refreshProfilesButton}
                  </BrowserActionButton>
                  <BrowserActionButton
                    busy={isBusy('importProfile')}
                    disabled={Boolean(busyAction) || !selectedProfileKey || selectedDomains.length === 0}
                    onClick={handleImportProfile}
                  >
                    {copy.importSelectedButton}
                  </BrowserActionButton>
                  <BrowserActionButton
                    busy={isBusy('importProfile')}
                    disabled={Boolean(busyAction) || !selectedProfileKey || selectedCookieDomains.length === 0}
                    onClick={handleImportAllProfile}
                  >
                    {cookieCopy.importCookiesImportAll}
                  </BrowserActionButton>
                  <BrowserActionButton
                    busy={isBusy('clearCookies')}
                    disabled={Boolean(busyAction)}
                    onClick={handleClearCookies}
                  >
                    {copy.clearCookiesButton}
                  </BrowserActionButton>
                </div>
              </div>

              {permissionDeniedAppNames.length > 0 && (
                <div className="mb-2 rounded-md border border-badge-warning/30 bg-amber-500/10 px-2 py-2 text-[11px] leading-relaxed text-zinc-300" data-testid="browser-profile-permission-denied">
                  {permissionDeniedAppNames.map((appName) => (
                    <div key={appName}>
                      {cookieCopy.importCookiesPermissionDenied.replace('{app}', appName)}
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={handleOpenFullDiskAccess}
                    className="mt-1 inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-zinc-900/70 px-2 py-1 text-[11px] text-zinc-100 transition-colors hover:border-white/[0.16]"
                  >
                    {cookieCopy.importCookiesOpenFullDiskAccess}
                  </button>
                  <div className="mt-1 text-zinc-500">{cookieCopy.importCookiesUseRelayHint}</div>
                </div>
              )}

              {!profilesLoaded ? (
                <div className="text-[11px] text-zinc-500">{copy.scanningProfiles}</div>
              ) : availableProfiles.length === 0 && permissionDeniedAppNames.length === 0 ? (
                <div className="text-[11px] text-zinc-500">
                  {copy.noProfilesFound}
                </div>
              ) : availableProfiles.length === 0 ? null : (
                <div className="max-h-48 space-y-1 overflow-y-auto pr-1">
                  {availableProfiles.map((profile) => {
                    const key = `${profile.source}::${profile.profileId}`;
                    const selected = key === selectedProfileKey;
                    return (
                      <label
                        key={key}
                        className={`flex cursor-pointer items-start gap-2 rounded-md border px-2 py-1.5 text-[11px] transition-colors ${
                          selected
                            ? 'border-badge-warning/40 bg-amber-500/10 text-zinc-100'
                            : 'border-white/[0.06] bg-black/10 text-zinc-300 hover:border-white/[0.12]'
                        }`}
                      >
                        <input
                          type="radio"
                          name="browser-profile"
                          className="mt-0.5"
                          checked={selected}
                          onChange={() => {
                            setSelectedProfileKey(key);
                            setSelectedDomains([]);
                          }}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="font-medium text-zinc-100">
                            {profile.appName}
                            {' · '}
                            {profile.profileName}
                          </span>
                          <span className="mt-0.5 block truncate text-zinc-500" title={formatPathForDisplay(profile.profileDir)}>
                            {summarizeProfilePath(profile.profileDir)}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}

              {selectedProfileKey && (() => {
                const selectedProfile = availableProfiles.find((item) => `${item.source}::${item.profileId}` === selectedProfileKey);
                const domains = selectedProfile?.cookieDomains || [];
                return (
                  <div className="mt-3 space-y-1.5" data-testid="browser-surface-cookie-domain-list">
                    <div className="text-[11px] text-zinc-400">{cookieCopy.importCookiesDomainSelectLabel}</div>
                    {domains.length === 0 ? (
                      <div className="text-[11px] text-zinc-500">{cookieCopy.importCookiesDomainRequired}</div>
                    ) : (
                      <div className="max-h-36 space-y-1 overflow-y-auto rounded-md border border-white/[0.06] bg-black/10 p-2">
                        {domains.map((entry) => {
                          const checked = selectedDomains.includes(entry.domain);
                          return (
                            <label key={entry.domain} className="flex items-center gap-2 text-[11px] text-zinc-300">
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={Boolean(busyAction)}
                                onChange={() => setSelectedDomains((current) => checked
                                  ? current.filter((domain) => domain !== entry.domain)
                                  : [...current, entry.domain])}
                                data-testid={`browser-surface-cookie-domain-${entry.domain}`}
                              />
                              <span className="min-w-0 flex-1 truncate">{entry.domain}</span>
                              <span className="text-zinc-500">{entry.cookieCount}</span>
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })()}

              {lastImport && (
                <div className="mt-2 rounded-md border border-white/[0.06] bg-black/10 px-2 py-1.5 text-[11px] text-zinc-400">
                  {copy.lastImportLabel}
                  {t.punctuation.colon}
                  {lastImport.ok
                    ? copy.lastImportSummary(lastImport.importedCookieCount, lastImport.domainCount)
                    : (lastImport.failureMessage || lastImport.failureCode || 'failed')}
                  {lastImport.ok && lastImport.domains.length > 0 && (
                    <span className="mt-1 flex flex-wrap gap-1">
                      {lastImport.domains.slice(0, 10).map((domain) => (
                        <span key={domain} className="rounded border border-white/[0.06] px-1.5 py-0.5 text-zinc-300">
                          {domain}
                        </span>
                      ))}
                    </span>
                  )}
                </div>
              )}
            </section>

            <section className="lg:col-span-2">
              <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_320px]">
                <AgentPointerPreviewCard
                  event={pointerPreview}
                  detail={t.localOps.pointer.browserDetail}
                  live={livePointer.isLive || !livePointer.lastEvent}
                />
                <AgentPointerTimelineList entries={livePointer.timeline} />
              </div>
            </section>
          </div>

          <section className="mt-3 rounded-lg border border-white/[0.08] bg-white/[0.02] p-3">
            <div className="mb-2 flex items-center gap-2 text-sm font-medium text-zinc-200">
              <ShieldCheck className="h-4 w-4 text-badge-success" />
              {copy.loginSummaryTitle}
            </div>
            {accountState ? (
              <div className="grid gap-2 md:grid-cols-[220px_minmax(0,1fr)]">
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <InfoMetric label="Cookies" value={String(accountState.cookieCount)} />
                  <InfoMetric label="Origins" value={String(accountState.originCount)} />
                  <InfoMetric label="LocalStorage" value={String(accountState.localStorageEntryCount)} />
                  <InfoMetric label="Expired" value={String(accountState.expiredCookieCount)} />
                </div>
                <div className="min-w-0 rounded-md border border-white/[0.06] bg-black/10 px-2 py-2 text-[11px] text-zinc-400">
                  {accountState.cookieDomains.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {accountState.cookieDomains.slice(0, 12).map((domain) => (
                        <span key={domain} className="rounded-md border border-white/[0.06] bg-white/[0.03] px-1.5 py-0.5">
                          {domain}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <span className="text-zinc-500">{copy.noCookieDomains}</span>
                  )}
                </div>
              </div>
            ) : (
              <div className="text-[11px] text-zinc-500">{copy.accountNotRefreshed}</div>
            )}
          </section>

          {noticeText && (
            <div className="mt-3 rounded-md border border-badge-success/20 bg-emerald-500/10 px-3 py-2 text-xs text-badge-success">
              {noticeText}
            </div>
          )}
          {errorText && (
            <div className="mt-3 rounded-md border border-red-500/20 bg-red-500/10 px-3 py-2 text-xs text-badge-danger">
              {errorText}
            </div>
          )}
        </div>
    </div>
  );
};

const BrowserActionButton = ({
  busy,
  disabled,
  onClick,
  children,
  icon,
}: {
  busy: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
  icon?: React.ReactNode;
}) => (
  <button
    type="button"
    onClick={onClick}
    disabled={disabled}
    className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-zinc-900/70 px-2 py-1 text-[11px] text-zinc-300 transition-colors hover:border-white/[0.16] hover:text-zinc-100 disabled:cursor-not-allowed disabled:opacity-60"
  >
    {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : icon}
    {children}
  </button>
);

const InfoRow = ({ label, value, title }: { label: string; value: string; title?: string }) => (
  <div className="grid grid-cols-[72px,minmax(0,1fr)] gap-2">
    <span className="text-zinc-500">{label}</span>
    <span className="truncate text-zinc-300" title={title || value}>{value}</span>
  </div>
);

const InfoMetric = ({ label, value }: { label: string; value: string }) => (
  <div className="rounded-md border border-white/[0.06] bg-black/10 px-2 py-1.5">
    <div className="text-[10px] text-zinc-500">{label}</div>
    <div className="mt-0.5 text-sm font-medium tabular-nums text-zinc-200">{value}</div>
  </div>
);
