// Serialized into the opaque iframe. Keep all dependencies in the arguments or browser globals.
export function runPreviewFrameUserState(
  nonce: string, limits: { key: number; note: number },
) {
  type Control = HTMLInputElement | HTMLTextAreaElement;
  const selector = 'input[type="checkbox"], textarea, input[type="text"][data-user-state], input:not([type])[data-user-state]';
  const touched = new Set<string>();
  let saved: Record<string, boolean | string> = {};
  let started = false;

  function controls() {
    const occurrences = new Map<string, number>();
    return Array.from(document.querySelectorAll<Control>(selector), (element) => {
      const kind = element.type === 'checkbox' ? 'checkbox' : 'note';
      const identity = element.getAttribute('data-user-state') || element.id ||
        (element.name ? JSON.stringify([element.name, kind === 'checkbox' ? element.value : '']) : '');
      const group = JSON.stringify([kind, identity]);
      const occurrence = occurrences.get(group) ?? 0;
      occurrences.set(group, occurrence + 1);
      return { element, key: JSON.stringify([kind, identity, occurrence]) };
    });
  }

  function hydrate() {
    for (const { element, key } of controls()) {
      if (!Object.hasOwn(saved, key) || touched.has(key)) continue;
      const value = saved[key];
      if (typeof value === 'boolean' && element instanceof HTMLInputElement && element.type === 'checkbox') {
        element.checked = value;
      } else if (typeof value === 'string' && element.type !== 'checkbox') {
        element.value = value;
      }
    }
  }

  function connect() {
    if (started || !document.querySelector(selector)) return;
    started = true;
    const channel = new MessageChannel();
    channel.port1.onmessage = ({ data }: MessageEvent<{
      nonce: string; state: Record<string, boolean | string>;
    } | null>) => {
      channel.port1.close();
      if (data?.nonce !== nonce) return;
      saved = data.state;
      hydrate();
    };
    parent.postMessage({ type: 'neo-artifact-state-ready', nonce }, '*', [channel.port2]);
  }

  document.addEventListener('DOMContentLoaded', connect, { once: true });
  window.addEventListener('focusin', (event) => {
    if (!(event.target instanceof Element) || !event.target.matches(selector)) return;
    connect();
    hydrate();
  }, true);
  window.addEventListener('input', (event) => {
    if (!event.isTrusted || !(event.target instanceof Element) || !event.target.matches(selector)) return;
    const field = controls().find(({ element }) => element === event.target);
    if (!field || field.key.length > limits.key) return;
    connect();
    const { element, key } = field;
    touched.add(key);
    const value = element instanceof HTMLInputElement && element.type === 'checkbox' ? element.checked : element.value;
    if (typeof value === 'string' && value.length > limits.note) return;
    parent.postMessage({ type: 'neo-artifact-state-edit', nonce, edits: { [key]: value } }, '*');
  }, true);
}
