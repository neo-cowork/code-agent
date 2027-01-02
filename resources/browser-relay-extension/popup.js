/* global chrome, document, setTimeout */

function setText(id, value) {
  const element = document.getElementById(id);
  if (element) element.textContent = value;
}

function setHidden(id, hidden) {
  const element = document.getElementById(id);
  if (element) element.hidden = hidden;
}

function showResult(result) {
  if (result?.error) {
    setText('message', `${result.error.code}: ${result.error.message}`);
    return false;
  }
  setText('message', '');
  return true;
}

async function refresh() {
  const status = await chrome.runtime.sendMessage({ type: 'getStatus' });
  if (!showResult(status)) return;

  setText('status', status.handshakeComplete ? 'connected · protocol v2' : (status.connectionState || 'unknown'));
  setText('port', String(status.port || ''));
  setText('leased', String(status.activeLeaseCount || 0));

  const current = status.currentTab || null;
  const currentLease = current?.lease || null;
  setText('tabTitle', current?.title || '—');
  setText('tabUrl', current?.url || '—');
  setText('tabLease', currentLease ? `${currentLease.state} · ${currentLease.leaseId}` : 'not leased');
  const returnButton = document.getElementById('returnLease');
  if (returnButton) returnButton.disabled = !currentLease;

  const pending = status.pendingLease || null;
  setHidden('pendingCard', !pending);
  setHidden('noPending', Boolean(pending));
  if (pending) {
    setText('pendingOrigin', pending.origin);
    document.getElementById('focusOption').hidden = !pending.actions.includes('focus_tab');
    setText('pendingActions', pending.actions.filter(action => action !== 'focus_tab').join(', '));
    setText('pendingAgent', pending.agentId);
    setText('pendingConversation', pending.conversationId);
    setText('pendingSession', pending.surfaceSessionId);
    setText('pendingExpiry', new Date(pending.expiresAtMs).toLocaleString());
  }

  const approveButton = document.getElementById('approve');
  const denyButton = document.getElementById('deny');
  if (approveButton) approveButton.disabled = !pending || !current || !status.handshakeComplete;
  if (denyButton) denyButton.disabled = !pending;
}

document.getElementById('reconnect').addEventListener('click', async () => {
  const result = await chrome.runtime.sendMessage({ type: 'reconnect' });
  showResult(result);
  setTimeout(refresh, 300);
});

document.getElementById('approve').addEventListener('click', async () => {
  const result = await chrome.runtime.sendMessage({ type: 'approvePendingLease', allowFocus: document.getElementById('allowFocus').checked });
  if (showResult(result)) setText('message', 'Lease approved for the current tab.');
  setTimeout(refresh, 200);
});

document.getElementById('deny').addEventListener('click', async () => {
  const result = await chrome.runtime.sendMessage({ type: 'denyPendingLease' });
  if (showResult(result)) setText('message', 'Lease request denied.');
  setTimeout(refresh, 200);
});

document.getElementById('returnLease').addEventListener('click', async () => {
  const result = await chrome.runtime.sendMessage({ type: 'returnCurrentLease' });
  if (showResult(result)) setText('message', 'Tab returned to its original window.');
  setTimeout(refresh, 200);
});

document.getElementById('openSidePanel')?.addEventListener('click', async () => {
  try {
    if (chrome.sidePanel?.open && chrome.windows?.getCurrent) {
      const currentWindow = await chrome.windows.getCurrent();
      await chrome.sidePanel.open({ windowId: currentWindow.id });
    } else if (chrome.sidePanel?.open) {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab?.id) await chrome.sidePanel.open({ tabId: tab.id });
    }
  } catch (error) {
    setText('message', error?.message || 'Side Panel is not available.');
  }
});

document.getElementById('clipPage')?.addEventListener('click', async () => {
  const button = document.getElementById('clipPage');
  if (button) button.disabled = true;
  try {
    const result = await chrome.runtime.sendMessage({ type: 'clipCurrentTab' });
    if (showResult(result)) setText('message', 'Saved to Agent Neo Knowledge Base.');
  } catch (error) {
    setText('message', error?.message || 'Clip failed.');
  } finally {
    if (button) button.disabled = false;
  }
});

refresh();
