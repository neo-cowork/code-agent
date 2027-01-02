/* global chrome, document, fetch, navigator, setInterval, setTimeout */
(function initNeoSidePanel(root) {
  const extractor = root.NEO_CLIPPER_EXTRACTOR;
  const i18n = root.NEO_SIDEPANEL_I18N;

  const STORAGE_KEYS = Object.freeze({
    webServerUrl: 'neoWebServerUrl',
    captureApiUrl: 'neoCaptureApiUrl',
    authToken: 'neoWebServerToken',
    lang: 'neoSidePanelLang',
    pendingPrompt: 'pendingSidePanelPromptV1',
  });

  const state = {
    lang: i18n.detectLanguage(root.navigator?.language),
    webServerUrl: extractor.DEFAULT_WEB_SERVER_URL,
    captureApiUrl: extractor.DEFAULT_CAPTURE_API_URL,
    authToken: '',
    serverConnected: false,
    relayConnected: false,
    relayPort: 23001,
    clippedCount: 0,
    sessionId: null,
    activeLease: null,
    currentTabIsLeased: false,
    pendingLease: null,
    attachments: [],
    messages: [],
    sending: false,
    clipping: false,
    settingsOpen: false,
  };

  let statusPollTimer = null;

  function el(id) {
    return root.document.getElementById(id);
  }

  function t(key, vars) {
    return i18n.translate(state.lang, key, vars);
  }

  function setText(id, value) {
    const node = el(id);
    if (node) node.textContent = value;
  }

  function setHidden(id, hidden) {
    const node = el(id);
    if (node) node.hidden = Boolean(hidden);
  }

  function showToast(message, kind = 'info') {
    const toast = el('toast');
    if (!toast) return;
    toast.textContent = message;
    toast.className = `toast ${kind}`;
    toast.hidden = !message;
  }

  function showSettingsNotice(message, kind = 'info') {
    const notice = el('settingsStatus');
    if (!notice) return;
    notice.textContent = message;
    notice.className = `inline-notice ${kind}`;
    notice.hidden = !message;
  }

  function applyLocalization() {
    if (root.document.documentElement) {
      root.document.documentElement.lang = state.lang;
    }
    setText('appTitle', t('appTitle'));
    setText('appSubtitle', t('appSubtitle'));
    setText('langToggle', state.lang === 'zh' ? 'EN' : '中');
    setText('settingsToggle', t(state.settingsOpen ? 'settingsClose' : 'settingsToggle'));
    setText('webServerLabel', t('webServerLabel'));
    setText('webServerHint', t('webServerHint'));
    setText('captureServerLabel', t('captureServerLabel'));
    setText('captureServerHint', t('captureServerHint'));
    setText('authTokenLabel', t('authTokenLabel'));
    const tokenInput = el('authToken');
    if (tokenInput) tokenInput.placeholder = t('authTokenPlaceholder');
    setText('relayPortLabel', t('relayPortLabel'));
    setText('relayOptionsLink', t('relayOptionsLink'));
    setText('saveSettingsBtn', t('saveSettings'));
    setText('testConnectionBtn', t('testConnection'));
    setText('clipCounter', t('clippedCountLabel', { count: state.clippedCount }));
    setText('attachTabBtn', t('attachTab'));
    const attachBtn = el('attachTabBtn');
    if (attachBtn) attachBtn.title = t('attachTabTitle');
    setText('clipPageBtn', t(state.clipping ? 'clipping' : 'clipPage'));
    setText('clearChatBtn', t('clearChat'));
    setText('emptyStateTitle', t('emptyStateTitle'));
    setText('emptyStateBody', t('emptyStateBody'));
    const promptInput = el('promptInput');
    if (promptInput) promptInput.placeholder = t('composerPlaceholder');
    setText('sendBtn', t(state.sending ? 'sending' : 'send'));
    setText('pendingLeaseTitle', t('pendingLeaseTitle'));
    setText('pendingLeaseAllowFocus', t('pendingLeaseAllowFocus'));
    setText('approveLeaseBtn', t('approveLease'));
    setText('denyLeaseBtn', t('denyLease'));
    renderConnectionStatus();
    renderLeaseBanners();
    renderMessages();
  }

  function renderConnectionStatus() {
    const serverDot = el('serverDot');
    if (serverDot) serverDot.className = `dot ${state.serverConnected ? 'online' : 'offline'}`;
    setText('serverStatusText', t(state.serverConnected ? 'statusConnected' : 'statusOffline'));

    const relayDot = el('relayDot');
    if (relayDot) relayDot.className = `dot ${state.relayConnected ? 'online' : 'offline'}`;
    setText('relayStatusText', t(state.relayConnected ? 'statusRelayActive' : 'statusRelayOff'));
    setText('relayPortValue', String(state.relayPort || 23001));
    setText('clipCounter', t('clippedCountLabel', { count: state.clippedCount }));
  }

  function renderLeaseBanners() {
    const lease = state.activeLease;
    setHidden('activeLeaseBanner', !lease);
    if (lease) {
      const stateLabel = lease.state === 'orphaned'
        ? t('leaseStateOrphaned')
        : lease.state === 'recovery_required'
          ? t('leaseStateRecovery')
          : t('leaseStateLeased');
      setText(
        'activeLeaseTitle',
        state.currentTabIsLeased
          ? t('activeLeaseBanner')
          : t('activeLeaseOther', { origin: lease.origin || lease.hostname || lease.leaseId }),
      );
      const expiry = Number.isFinite(lease.expiresAtMs)
        ? ` · ${new Date(lease.expiresAtMs).toLocaleTimeString()}`
        : '';
      setText('activeLeaseMeta', `${stateLabel} · ${lease.origin || lease.leaseId}${expiry}`);
      setText('stopLeaseBtn', t('stopControl'));
    }

    const pending = state.pendingLease;
    setHidden('pendingLeaseBanner', !pending);
    if (pending) {
      setText('pendingLeaseOrigin', t('pendingLeaseOrigin', { origin: pending.origin || '' }));
      const actions = Array.isArray(pending.actions) ? pending.actions : [];
      setHidden('pendingFocusWrap', !actions.includes('focus_tab'));
      const approveBtn = el('approveLeaseBtn');
      if (approveBtn) approveBtn.disabled = !state.relayConnected;
    }
  }

  function renderContextChips() {
    const container = el('contextChips');
    if (!container) return;
    for (const child of Array.from(container.children || [])) {
      if (typeof child.remove === 'function') child.remove();
    }
    if (state.attachments.length === 0) {
      container.hidden = true;
      return;
    }
    container.hidden = false;
    state.attachments.forEach((chip, index) => {
      const chipEl = root.document.createElement('span');
      chipEl.className = 'context-chip';

      const labelEl = root.document.createElement('span');
      labelEl.className = 'context-chip-label';
      labelEl.textContent = chip.label;
      if (chip.url) labelEl.title = chip.url;

      const removeBtn = root.document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'context-chip-remove';
      removeBtn.setAttribute('aria-label', t('removeChip'));
      removeBtn.textContent = '×';
      removeBtn.addEventListener('click', () => {
        state.attachments.splice(index, 1);
        renderContextChips();
      });

      chipEl.appendChild(labelEl);
      chipEl.appendChild(removeBtn);
      container.appendChild(chipEl);
    });
  }

  function renderMessages() {
    const stream = el('chatStream');
    if (!stream) return;
    const emptyState = el('emptyState');
    // Remove previously rendered message bubbles while keeping emptyState node.
    for (const child of Array.from(stream.children || [])) {
      if (child !== emptyState && typeof child.remove === 'function') {
        child.remove();
      }
    }
    if (emptyState) emptyState.hidden = state.messages.length > 0;
    for (const msg of state.messages) {
      const bubble = root.document.createElement('div');
      bubble.className = `msg ${msg.role}`;

      const roleEl = root.document.createElement('div');
      roleEl.className = 'msg-role';
      roleEl.textContent = msg.role === 'user' ? t('roleUser') : t('roleAssistant');

      const bodyEl = root.document.createElement('div');
      bodyEl.textContent = msg.text;

      bubble.appendChild(roleEl);
      bubble.appendChild(bodyEl);
      stream.appendChild(bubble);
    }
    if (typeof stream.scrollHeight === 'number') {
      stream.scrollTop = stream.scrollHeight;
    }
  }

  async function loadSettings() {
    try {
      const stored = await chrome.storage.local.get([
        STORAGE_KEYS.webServerUrl,
        STORAGE_KEYS.captureApiUrl,
        STORAGE_KEYS.authToken,
        STORAGE_KEYS.lang,
      ]);
      if (stored[STORAGE_KEYS.lang] === 'zh' || stored[STORAGE_KEYS.lang] === 'en') {
        state.lang = stored[STORAGE_KEYS.lang];
      }
      const webUrl = extractor.normalizeLoopbackUrl(stored[STORAGE_KEYS.webServerUrl], extractor.DEFAULT_WEB_SERVER_URL);
      const captureUrl = extractor.normalizeLoopbackUrl(stored[STORAGE_KEYS.captureApiUrl], extractor.DEFAULT_CAPTURE_API_URL);
      state.webServerUrl = webUrl || extractor.DEFAULT_WEB_SERVER_URL;
      state.captureApiUrl = captureUrl || extractor.DEFAULT_CAPTURE_API_URL;
      state.authToken = typeof stored[STORAGE_KEYS.authToken] === 'string' ? stored[STORAGE_KEYS.authToken] : '';
    } catch {
      // Keep defaults when storage is unavailable.
    }
    const webInput = el('webServerUrl');
    const captureInput = el('captureApiUrl');
    const tokenInput = el('authToken');
    if (webInput) webInput.value = state.webServerUrl;
    if (captureInput) captureInput.value = state.captureApiUrl;
    if (tokenInput) tokenInput.value = state.authToken;
  }

  async function saveSettings() {
    const rawWeb = el('webServerUrl')?.value || '';
    const rawCapture = el('captureApiUrl')?.value || '';
    const token = (el('authToken')?.value || '').trim();

    const normalizedWeb = extractor.normalizeLoopbackUrl(rawWeb, extractor.DEFAULT_WEB_SERVER_URL);
    if (!normalizedWeb) {
      showSettingsNotice(t('settingsInvalidUrl'), 'error');
      return false;
    }
    const normalizedCapture = rawCapture.trim()
      ? extractor.normalizeLoopbackUrl(rawCapture, extractor.DEFAULT_CAPTURE_API_URL)
      : normalizedWeb;
    if (!normalizedCapture) {
      showSettingsNotice(t('settingsInvalidUrl'), 'error');
      return false;
    }

    state.webServerUrl = normalizedWeb;
    state.captureApiUrl = normalizedCapture;
    state.authToken = token;
    await chrome.storage.local.set({
      [STORAGE_KEYS.webServerUrl]: normalizedWeb,
      [STORAGE_KEYS.captureApiUrl]: normalizedCapture,
      [STORAGE_KEYS.authToken]: token,
    });
    showSettingsNotice(t('settingsSaved'), 'ok');
    await checkWebServerHealth();
    return true;
  }

  async function checkWebServerHealth() {
    try {
      const response = await fetch(`${state.webServerUrl}/api/health`, {
        cache: 'no-store',
        credentials: 'omit',
      });
      state.serverConnected = Boolean(response && response.ok);
    } catch {
      state.serverConnected = false;
    }
    renderConnectionStatus();
    return state.serverConnected;
  }

  async function refreshRelayStatus() {
    try {
      const status = await chrome.runtime.sendMessage({ type: 'getStatus' });
      if (!status || status.error) return;
      state.relayConnected = Boolean(status.handshakeComplete);
      state.relayPort = status.port || state.relayPort;
      state.pendingLease = status.pendingLease || null;
      if (Number.isInteger(status.clippedCount)) {
        state.clippedCount = status.clippedCount;
      }
      const currentLease = status.currentTab?.lease || null;
      const activeLeases = Array.isArray(status.activeLeases) ? status.activeLeases : [];
      if (currentLease) {
        state.activeLease = currentLease;
        state.currentTabIsLeased = true;
      } else if (activeLeases.length > 0) {
        state.activeLease = activeLeases[0];
        state.currentTabIsLeased = false;
      } else {
        state.activeLease = null;
        state.currentTabIsLeased = false;
      }
    } catch {
      state.relayConnected = false;
    }
    renderConnectionStatus();
    renderLeaseBanners();
  }

  async function consumePendingHandoff() {
    try {
      if (!chrome.storage?.session) return false;
      const stored = await chrome.storage.session.get([STORAGE_KEYS.pendingPrompt]);
      const handoff = stored?.[STORAGE_KEYS.pendingPrompt];
      if (!handoff || typeof handoff !== 'object') return false;
      await chrome.storage.session.remove([STORAGE_KEYS.pendingPrompt]);

      const chip = extractor.formatTabContextChip({
        title: handoff.title || t('selectionTag'),
        url: handoff.url || '',
        selection: handoff.text || '',
      });
      if (chip) {
        state.attachments.push(chip);
        renderContextChips();
      }
      const promptInput = el('promptInput');
      if (promptInput && !promptInput.value.trim() && handoff.text) {
        const snippet = String(handoff.text).trim().slice(0, 280);
        promptInput.value = state.lang === 'zh'
          ? `请解释或分析这段内容：\n"${snippet}"`
          : `Please explain or analyze this selection:\n"${snippet}"`;
        promptInput.focus?.();
      }
      return true;
    } catch {
      return false;
    }
  }

  async function attachCurrentTab() {
    showToast('', 'info');
    try {
      const response = await chrome.runtime.sendMessage({ type: 'getActiveTabContext' });
      if (response?.error) {
        showToast(t('tabAttachFailed', { reason: response.error.message || response.error.code }), 'error');
        return null;
      }
      const chip = extractor.formatTabContextChip(response?.context || response);
      if (!chip) {
        showToast(t('tabAttachFailed', { reason: t('clipUnsupported') }), 'error');
        return null;
      }
      const existingIdx = state.attachments.findIndex((item) => item.url && item.url === chip.url);
      if (existingIdx >= 0) {
        state.attachments[existingIdx] = chip;
      } else {
        state.attachments.push(chip);
      }
      renderContextChips();
      return chip;
    } catch (error) {
      showToast(t('tabAttachFailed', { reason: error?.message || String(error) }), 'error');
      return null;
    }
  }

  async function clipCurrentTab() {
    if (state.clipping) return;
    state.clipping = true;
    const clipBtn = el('clipPageBtn');
    if (clipBtn) {
      clipBtn.disabled = true;
      clipBtn.textContent = t('clipping');
    }
    showToast('', 'info');
    try {
      const response = await chrome.runtime.sendMessage({
        type: 'clipCurrentTab',
        captureApiUrl: state.captureApiUrl,
        webServerUrl: state.webServerUrl,
        authToken: state.authToken || undefined,
      });
      if (response?.error) {
        const code = response.error.code;
        if (code === 'CLIP_TOO_SHORT') {
          showToast(t('clipTooShort'), 'error');
        } else if (code === 'CLIP_UNSUPPORTED_URL') {
          showToast(t('clipUnsupported'), 'error');
        } else {
          showToast(t('clipFailed', { reason: response.error.message || code }), 'error');
        }
        return response;
      }
      if (Number.isInteger(response?.clippedCount)) {
        state.clippedCount = response.clippedCount;
      } else {
        state.clippedCount += 1;
      }
      renderConnectionStatus();
      showToast(t('clipSuccess'), 'success');
      return response;
    } catch (error) {
      showToast(t('clipFailed', { reason: error?.message || String(error) }), 'error');
      return null;
    } finally {
      state.clipping = false;
      if (clipBtn) {
        clipBtn.disabled = false;
        clipBtn.textContent = t('clipPage');
      }
    }
  }

  async function stopActiveLease() {
    const lease = state.activeLease;
    if (!lease) return;
    const stopBtn = el('stopLeaseBtn');
    if (stopBtn) {
      stopBtn.disabled = true;
      stopBtn.textContent = t('stoppingControl');
    }
    try {
      const result = await chrome.runtime.sendMessage({
        type: 'returnLeaseById',
        leaseId: lease.leaseId,
      });
      if (result?.error) {
        showToast(`${result.error.code}: ${result.error.message}`, 'error');
      } else {
        showToast(t('controlStopped'), 'success');
      }
    } catch (error) {
      showToast(error?.message || String(error), 'error');
    } finally {
      if (stopBtn) stopBtn.disabled = false;
      await refreshRelayStatus();
    }
  }

  async function approvePendingLease() {
    const allowFocus = Boolean(el('pendingAllowFocus')?.checked);
    const result = await chrome.runtime.sendMessage({ type: 'approvePendingLease', allowFocus });
    if (result?.error) {
      showToast(`${result.error.code}: ${result.error.message}`, 'error');
    } else {
      showToast(t('leaseApproved'), 'success');
    }
    await refreshRelayStatus();
  }

  async function denyPendingLease() {
    const result = await chrome.runtime.sendMessage({ type: 'denyPendingLease' });
    if (result?.error) {
      showToast(`${result.error.code}: ${result.error.message}`, 'error');
    } else {
      showToast(t('leaseDenied'), 'info');
    }
    await refreshRelayStatus();
  }

  function authHeaders() {
    const headers = { 'Content-Type': 'application/json' };
    if (state.authToken) {
      headers.Authorization = `Bearer ${state.authToken}`;
    }
    return headers;
  }

  async function ensureSession() {
    if (state.sessionId) return state.sessionId;
    const response = await fetch(`${state.webServerUrl}/api/sessions`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ title: 'Chrome Side Panel' }),
      credentials: 'omit',
    });
    if (response.status === 401) {
      const err = new Error('UNAUTHORIZED');
      err.status = 401;
      throw err;
    }
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const payload = await response.json();
    const id = payload?.data?.id || payload?.id;
    if (typeof id === 'string' && id) {
      state.sessionId = id;
    }
    return state.sessionId;
  }

  function extractTextFromRunPayload(payload) {
    if (!payload || typeof payload !== 'object') return '';
    if (typeof payload.reply === 'string') return payload.reply;
    if (typeof payload.text === 'string') return payload.text;
    if (typeof payload.content === 'string') return payload.content;
    if (typeof payload.delta === 'string') return payload.delta;
    if (typeof payload.data?.text === 'string') return payload.data.text;
    if (typeof payload.data?.content === 'string') return payload.data.content;
    if (typeof payload.data?.delta === 'string') return payload.data.delta;
    return '';
  }

  function extractAssistantContent(content) {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content
        .map((part) => (part && part.type === 'text' && typeof part.text === 'string' ? part.text : ''))
        .join('');
    }
    return '';
  }

  function parseAgentSseResponse(rawStream) {
    let eventName = '';
    let dataLines = [];
    let messageDeltaText = '';
    let streamChunkText = '';
    let assistantMessageText = '';
    let errorMessage = '';

    const flushEvent = () => {
      if (dataLines.length === 0) {
        eventName = '';
        return;
      }
      const rawData = dataLines.join('\n').trim();
      const activeEvent = eventName;
      eventName = '';
      dataLines = [];
      if (!rawData || rawData === '[DONE]') return;

      let parsed;
      try {
        parsed = JSON.parse(rawData);
      } catch {
        return;
      }
      if (!parsed || typeof parsed !== 'object') return;

      const resolvedEvent = activeEvent || (typeof parsed.type === 'string' ? parsed.type : '');
      const payload = activeEvent
        ? parsed
        : (parsed.data && typeof parsed.data === 'object' ? parsed.data : parsed);

      if (resolvedEvent === 'stream_reasoning') {
        return;
      }
      if (resolvedEvent === 'message_delta') {
        if (payload.path === 'content' && typeof payload.text === 'string') {
          messageDeltaText += payload.text;
        }
        return;
      }
      if (resolvedEvent === 'stream_chunk') {
        if (typeof payload.content === 'string') {
          streamChunkText += payload.content;
        }
        return;
      }
      if (resolvedEvent === 'message') {
        if (payload.role === 'assistant') {
          const text = extractAssistantContent(payload.content);
          if (text) assistantMessageText = text;
        }
        return;
      }
      if (resolvedEvent === 'error') {
        if (typeof payload.message === 'string' && payload.message.trim()) {
          errorMessage = payload.message.trim();
        } else if (typeof payload.code === 'string' && payload.code.trim()) {
          errorMessage = payload.code.trim();
        } else {
          errorMessage = 'Unknown stream error';
        }
      }
    };

    for (const line of String(rawStream || '').split(/\r?\n/)) {
      if (line === '') {
        flushEvent();
      } else if (line.startsWith(':')) {
        // SSE comment / heartbeat
      } else if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    flushEvent();

    return {
      text: (messageDeltaText || streamChunkText || assistantMessageText).trim(),
      errorMessage,
    };
  }

  async function sendChatMessage() {
    if (state.sending) return;
    const input = el('promptInput');
    const rawPrompt = String(input?.value || '').trim();
    if (!rawPrompt && state.attachments.length === 0) return;

    const contextBlocks = state.attachments.map((item) => item.promptBlock).filter(Boolean);
    const fullPrompt = contextBlocks.length > 0
      ? `${contextBlocks.join('\n\n')}\n\n${rawPrompt || (state.lang === 'zh' ? '请总结以上内容。' : 'Please summarize the context above.')}`
      : rawPrompt;

    const displayPrompt = rawPrompt || state.attachments.map((item) => item.label).join(' ');
    state.messages.push({ role: 'user', text: displayPrompt });
    state.attachments = [];
    if (input) input.value = '';
    renderContextChips();
    renderMessages();

    state.sending = true;
    const sendBtn = el('sendBtn');
    if (sendBtn) {
      sendBtn.disabled = true;
      sendBtn.textContent = t('sending');
    }

    try {
      const sessionId = await ensureSession();
      const response = await fetch(`${state.webServerUrl}/api/run`, {
        method: 'POST',
        headers: authHeaders(),
        credentials: 'omit',
        body: JSON.stringify({
          prompt: fullPrompt,
          ...(sessionId ? { sessionId } : {}),
          context: { source: 'chrome_side_panel' },
        }),
      });
      if (response.status === 401) {
        state.messages.push({ role: 'error', text: t('chatUnauthorized') });
        state.serverConnected = true;
        renderConnectionStatus();
        return;
      }
      if (!response.ok) {
        state.messages.push({ role: 'error', text: t('chatError', { reason: `HTTP ${response.status}` }) });
        return;
      }
      state.serverConnected = true;
      renderConnectionStatus();

      const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase();
      if (contentType.includes('text/event-stream') && typeof response.text === 'function') {
        const rawStream = await response.text();
        const parsed = parseAgentSseResponse(rawStream);
        if (parsed.text) {
          state.messages.push({ role: 'assistant', text: parsed.text });
        }
        if (parsed.errorMessage) {
          state.messages.push({ role: 'error', text: t('chatError', { reason: parsed.errorMessage }) });
        } else if (!parsed.text) {
          state.messages.push({ role: 'assistant', text: t('chatEmptyReply') });
        }
      } else {
        const payload = await response.json();
        const reply = extractTextFromRunPayload(payload);
        state.messages.push({ role: 'assistant', text: reply || t('chatEmptyReply') });
      }
    } catch (error) {
      if (error?.status === 401) {
        state.messages.push({ role: 'error', text: t('chatUnauthorized') });
      } else if (/fetch|network|failed/i.test(String(error?.message || error))) {
        state.serverConnected = false;
        renderConnectionStatus();
        state.messages.push({ role: 'error', text: t('chatOffline') });
      } else {
        state.messages.push({ role: 'error', text: t('chatError', { reason: error?.message || String(error) }) });
      }
    } finally {
      state.sending = false;
      if (sendBtn) {
        sendBtn.disabled = false;
        sendBtn.textContent = t('send');
      }
      renderMessages();
    }
  }

  function bindEvents() {
    el('langToggle')?.addEventListener('click', async () => {
      state.lang = state.lang === 'zh' ? 'en' : 'zh';
      await chrome.storage.local.set({ [STORAGE_KEYS.lang]: state.lang });
      applyLocalization();
    });

    el('settingsToggle')?.addEventListener('click', () => {
      state.settingsOpen = !state.settingsOpen;
      setHidden('settingsPanel', !state.settingsOpen);
      el('settingsToggle')?.setAttribute('aria-expanded', String(state.settingsOpen));
      setText('settingsToggle', t(state.settingsOpen ? 'settingsClose' : 'settingsToggle'));
    });

    el('saveSettingsBtn')?.addEventListener('click', () => {
      void saveSettings();
    });

    el('testConnectionBtn')?.addEventListener('click', async () => {
      const ok = await checkWebServerHealth();
      showSettingsNotice(t(ok ? 'statusConnected' : 'chatOffline'), ok ? 'ok' : 'error');
    });

    el('attachTabBtn')?.addEventListener('click', () => {
      void attachCurrentTab();
    });

    el('clipPageBtn')?.addEventListener('click', () => {
      void clipCurrentTab();
    });

    el('clearChatBtn')?.addEventListener('click', () => {
      state.messages = [];
      state.sessionId = null;
      state.attachments = [];
      showToast('', 'info');
      renderContextChips();
      renderMessages();
    });

    el('stopLeaseBtn')?.addEventListener('click', () => {
      void stopActiveLease();
    });

    el('approveLeaseBtn')?.addEventListener('click', () => {
      void approvePendingLease();
    });

    el('denyLeaseBtn')?.addEventListener('click', () => {
      void denyPendingLease();
    });

    el('sendBtn')?.addEventListener('click', () => {
      void sendChatMessage();
    });

    el('promptInput')?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault?.();
        void sendChatMessage();
      }
    });

    if (chrome.runtime?.onMessage?.addListener) {
      chrome.runtime.onMessage.addListener((message) => {
        if (message?.type === 'sidePanelHandoffReady') {
          void consumePendingHandoff();
        }
      });
    }
  }

  async function init() {
    await loadSettings();
    applyLocalization();
    bindEvents();
    await Promise.all([
      checkWebServerHealth(),
      refreshRelayStatus(),
      consumePendingHandoff(),
    ]);
    if (typeof root.setInterval === 'function') {
      statusPollTimer = root.setInterval(() => {
        void refreshRelayStatus();
      }, 2500);
    }
  }

  if (typeof root.addEventListener === 'function') {
    root.addEventListener('unload', () => {
      if (statusPollTimer !== null && typeof root.clearInterval === 'function') {
        root.clearInterval(statusPollTimer);
        statusPollTimer = null;
      }
    });
  }

  void init();
})(globalThis);
