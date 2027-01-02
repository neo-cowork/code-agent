/* Agent Neo Active Tab Takeover Glowing Border Overlay.
 * Injected on demand ONLY into explicitly approved, actively leased tabs.
 *
 * Security & UX invariants:
 * - Lives in an isolated Shadow DOM root with aria-hidden="true" and
 *   data-neo-internal-overlay="takeover" so DOM/AX/Clipper snapshots strip it.
 * - Full-viewport perimeter glow border is strictly click-through
 *   (pointer-events: none); only the compact top-right control pill accepts clicks.
 * - Clicking Stop sends { type: 'stopTakeoverFromOverlay', leaseId } to the
 *   service worker, which verifies sender.tab.id === lease.nativeTabId before
 *   revoking the lease and returning the tab.
 * - Automatically removes itself on lease expiry, hide message, or pagehide.
 */
(function installNeoTakeoverOverlay(root) {
  if (root.__NEO_TAKEOVER_OVERLAY_INSTALLED__) return;
  root.__NEO_TAKEOVER_OVERLAY_INSTALLED__ = true;

  const OVERLAY_ID = 'neo-takeover-overlay-root';
  const OVERLAY_ATTR = 'data-neo-internal-overlay';
  const OVERLAY_Z_INDEX = '2147483647';

  const COPY = {
    zh: {
      active: 'Agent Neo 正在操作此标签页',
      stop: '停止控制',
      stopping: '正在停止…',
      error: '停止失败，请重试',
    },
    en: {
      active: 'Agent Neo is controlling this tab',
      stop: 'Stop control',
      stopping: 'Stopping…',
      error: 'Stop failed — retry',
    },
  };

  let state = {
    host: null,
    shadow: null,
    leaseId: null,
    origin: '',
    expiresAtMs: null,
    lang: 'zh',
    stopping: false,
    expiryTimer: null,
    tickTimer: null,
  };

  function resolveLang(preferred) {
    if (preferred === 'zh' || preferred === 'en') return preferred;
    const navLang = String(root.navigator?.language || '').toLowerCase();
    return navLang.startsWith('en') ? 'en' : 'zh';
  }

  function formatRemaining(expiresAtMs) {
    if (!Number.isFinite(expiresAtMs)) return '';
    const remainingSec = Math.max(0, Math.ceil((expiresAtMs - Date.now()) / 1000));
    const min = Math.floor(remainingSec / 60);
    const sec = remainingSec % 60;
    return `${min}:${String(sec).padStart(2, '0')}`;
  }

  function clearTimers() {
    if (state.expiryTimer !== null) {
      root.clearTimeout(state.expiryTimer);
      state.expiryTimer = null;
    }
    if (state.tickTimer !== null) {
      root.clearInterval(state.tickTimer);
      state.tickTimer = null;
    }
  }

  function removeOverlay() {
    clearTimers();
    if (state.host && typeof state.host.remove === 'function') {
      state.host.remove();
    } else if (root.document?.getElementById) {
      const existing = root.document.getElementById(OVERLAY_ID);
      if (existing && typeof existing.remove === 'function') existing.remove();
    }
    state.host = null;
    state.shadow = null;
    state.leaseId = null;
    state.origin = '';
    state.expiresAtMs = null;
    state.stopping = false;
  }

  function scheduleExpiry(expiresAtMs) {
    clearTimers();
    if (!Number.isFinite(expiresAtMs)) return;
    const delayMs = expiresAtMs - Date.now();
    if (delayMs <= 0) {
      removeOverlay();
      return;
    }
    state.expiryTimer = root.setTimeout(() => {
      removeOverlay();
    }, delayMs);
    if (typeof root.setInterval === 'function') {
      state.tickTimer = root.setInterval(() => {
        if (!state.host || !state.shadow) {
          clearTimers();
          return;
        }
        if (Date.now() >= state.expiresAtMs) {
          removeOverlay();
          return;
        }
        updatePillCountdown();
      }, 1000);
    }
  }

  function updatePillCountdown() {
    const countdownEl = state.shadow?.getElementById?.('neo-takeover-timer');
    if (!countdownEl) return;
    const label = formatRemaining(state.expiresAtMs);
    countdownEl.textContent = label;
    countdownEl.hidden = !label;
  }

  function buildStyles() {
    return `
      :host {
        all: initial;
        position: fixed;
        inset: 0;
        z-index: ${OVERLAY_Z_INDEX};
        pointer-events: none;
        display: block;
      }
      .neo-frame {
        position: fixed;
        inset: 0;
        pointer-events: none;
        box-sizing: border-box;
        border: 3px solid rgba(56, 189, 248, 0.92);
        box-shadow:
          inset 0 0 0 1px rgba(14, 165, 233, 0.65),
          inset 0 0 22px 2px rgba(56, 189, 248, 0.45),
          inset 0 0 56px 4px rgba(37, 99, 235, 0.22);
        animation: neoTakeoverGlow 2.4s ease-in-out infinite;
      }
      @keyframes neoTakeoverGlow {
        0%, 100% {
          border-color: rgba(56, 189, 248, 0.85);
          box-shadow:
            inset 0 0 0 1px rgba(14, 165, 233, 0.55),
            inset 0 0 18px 2px rgba(56, 189, 248, 0.36),
            inset 0 0 44px 2px rgba(37, 99, 235, 0.16);
        }
        50% {
          border-color: rgba(103, 232, 249, 1);
          box-shadow:
            inset 0 0 0 1px rgba(56, 189, 248, 0.85),
            inset 0 0 28px 4px rgba(56, 189, 248, 0.56),
            inset 0 0 64px 6px rgba(37, 99, 235, 0.28);
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .neo-frame { animation: none; }
        .neo-dot { animation: none; }
      }
      .neo-pill {
        position: fixed;
        top: 12px;
        right: 12px;
        display: inline-flex;
        align-items: center;
        gap: 8px;
        padding: 6px 8px 6px 12px;
        border-radius: 9999px;
        background: rgba(9, 9, 11, 0.92);
        color: #f4f4f5;
        border: 1px solid rgba(56, 189, 248, 0.65);
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.38), 0 0 16px rgba(56, 189, 248, 0.28);
        font: 500 12px/1.2 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        pointer-events: auto;
        user-select: none;
        backdrop-filter: blur(8px);
      }
      .neo-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: #38bdf8;
        box-shadow: 0 0 8px #38bdf8;
        flex-shrink: 0;
        animation: neoDotPulse 1.6s ease-in-out infinite;
      }
      @keyframes neoDotPulse {
        0%, 100% { opacity: 0.7; transform: scale(0.92); }
        50% { opacity: 1; transform: scale(1.12); }
      }
      .neo-label {
        white-space: nowrap;
      }
      .neo-sep {
        color: #71717a;
      }
      .neo-timer {
        font-variant-numeric: tabular-nums;
        color: #a1a1aa;
        font-size: 11px;
      }
      .neo-stop {
        appearance: none;
        border: 1px solid rgba(248, 113, 113, 0.55);
        background: rgba(127, 29, 29, 0.65);
        color: #fee2e2;
        border-radius: 9999px;
        padding: 4px 10px;
        font: 600 11px/1.2 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        cursor: pointer;
        transition: background 120ms ease, border-color 120ms ease;
      }
      .neo-stop:hover:not(:disabled) {
        background: rgba(185, 28, 28, 0.9);
        border-color: rgba(252, 165, 165, 0.9);
      }
      .neo-stop:disabled {
        opacity: 0.65;
        cursor: wait;
      }
    `;
  }

  function handleStopClick() {
    if (state.stopping) return;
    const activeLeaseId = state.leaseId;
    const copy = COPY[state.lang] || COPY.zh;
    const button = state.shadow?.getElementById?.('neo-takeover-stop');
    const labelEl = state.shadow?.getElementById?.('neo-takeover-label');
    state.stopping = true;
    if (button) {
      button.disabled = true;
      button.textContent = copy.stopping;
    }

    const runtime = root.chrome?.runtime;
    if (!runtime?.sendMessage || !activeLeaseId) {
      removeOverlay();
      return;
    }

    Promise.resolve(runtime.sendMessage({
      type: 'stopTakeoverFromOverlay',
      leaseId: activeLeaseId,
    }))
      .then((response) => {
        if (response?.error) {
          state.stopping = false;
          if (button) {
            button.disabled = false;
            button.textContent = copy.stop;
          }
          if (labelEl) labelEl.textContent = copy.error;
          return;
        }
        removeOverlay();
      })
      .catch(() => {
        // Service worker disconnected — fail safe by clearing the visual overlay.
        removeOverlay();
      });
  }

  function renderOverlay(payload) {
    const doc = root.document;
    if (!doc || !doc.createElement) return false;
    const leaseId = typeof payload?.leaseId === 'string' && payload.leaseId.trim()
      ? payload.leaseId.trim()
      : null;
    if (!leaseId) return false;

    const expiresAtMs = Number(payload.expiresAtMs);
    if (Number.isFinite(expiresAtMs) && expiresAtMs <= Date.now()) {
      removeOverlay();
      return false;
    }

    state.leaseId = leaseId;
    state.origin = typeof payload.origin === 'string' ? payload.origin : '';
    state.expiresAtMs = Number.isFinite(expiresAtMs) ? expiresAtMs : null;
    state.lang = resolveLang(payload.lang);
    state.stopping = false;

    let host = doc.getElementById ? doc.getElementById(OVERLAY_ID) : null;
    if (!host) {
      host = doc.createElement('div');
      host.id = OVERLAY_ID;
      if (typeof host.setAttribute === 'function') {
        host.setAttribute(OVERLAY_ATTR, 'takeover');
        host.setAttribute('aria-hidden', 'true');
        host.setAttribute('data-neo-lease-id', leaseId);
      }
      if (host.style) {
        host.style.position = 'fixed';
        host.style.inset = '0';
        host.style.zIndex = OVERLAY_Z_INDEX;
        host.style.pointerEvents = 'none';
      }
      const mountParent = doc.documentElement || doc.body;
      if (mountParent && typeof mountParent.appendChild === 'function') {
        mountParent.appendChild(host);
      }
    } else if (typeof host.setAttribute === 'function') {
      host.setAttribute('data-neo-lease-id', leaseId);
    }

    const shadow = state.shadow && state.host === host
      ? state.shadow
      : (typeof host.attachShadow === 'function' ? host.attachShadow({ mode: 'open' }) : host);
    state.host = host;
    state.shadow = shadow;

    const copy = COPY[state.lang] || COPY.zh;
    const remaining = formatRemaining(state.expiresAtMs);

    for (const child of Array.from(shadow.children || [])) {
      if (typeof child.remove === 'function') child.remove();
    }
    const styleEl = doc.createElement('style');
    styleEl.textContent = buildStyles();

    const frameEl = doc.createElement('div');
    frameEl.className = 'neo-frame';

    const pillEl = doc.createElement('div');
    pillEl.className = 'neo-pill';
    pillEl.setAttribute('role', 'status');

    const dotEl = doc.createElement('span');
    dotEl.className = 'neo-dot';

    const labelEl = doc.createElement('span');
    labelEl.id = 'neo-takeover-label';
    labelEl.className = 'neo-label';
    labelEl.textContent = copy.active;

    const timerEl = doc.createElement('span');
    timerEl.id = 'neo-takeover-timer';
    timerEl.className = 'neo-timer';
    timerEl.textContent = remaining;
    timerEl.hidden = !remaining;

    const sepEl = doc.createElement('span');
    sepEl.className = 'neo-sep';
    sepEl.textContent = '·';

    const stopBtn = doc.createElement('button');
    stopBtn.id = 'neo-takeover-stop';
    stopBtn.type = 'button';
    stopBtn.className = 'neo-stop';
    stopBtn.textContent = copy.stop;
    stopBtn.addEventListener('click', handleStopClick);

    pillEl.appendChild(dotEl);
    pillEl.appendChild(labelEl);
    pillEl.appendChild(timerEl);
    pillEl.appendChild(sepEl);
    pillEl.appendChild(stopBtn);

    shadow.appendChild(styleEl);
    shadow.appendChild(frameEl);
    shadow.appendChild(pillEl);

    scheduleExpiry(state.expiresAtMs);
    return true;
  }

  function handleMessage(message, _sender, sendResponse) {
    if (!message || message.type !== 'neoTakeoverOverlay') return false;
    if (message.action === 'hide') {
      if (!message.leaseId || !state.leaseId || message.leaseId === state.leaseId) {
        removeOverlay();
      }
      if (typeof sendResponse === 'function') sendResponse({ ok: true });
      return false;
    }
    if (message.action === 'show' || message.action === 'update') {
      const shown = renderOverlay(message);
      if (typeof sendResponse === 'function') sendResponse({ ok: shown });
      return false;
    }
    return false;
  }

  if (root.chrome?.runtime?.onMessage?.addListener) {
    root.chrome.runtime.onMessage.addListener(handleMessage);
  }
  if (typeof root.addEventListener === 'function') {
    root.addEventListener('pagehide', removeOverlay);
    root.addEventListener('beforeunload', removeOverlay);
  }

  root.__NEO_TAKEOVER_OVERLAY_API__ = Object.freeze({
    OVERLAY_ID,
    OVERLAY_ATTR,
    show: renderOverlay,
    hide: removeOverlay,
    triggerStop: handleStopClick,
    getState: () => ({
      active: Boolean(state.host),
      leaseId: state.leaseId,
      origin: state.origin,
      expiresAtMs: state.expiresAtMs,
      lang: state.lang,
      stopping: state.stopping,
    }),
  });
})(globalThis);
