function createRendererInstanceId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `renderer-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

const rendererInstanceId = createRendererInstanceId();

export function getRendererInstanceId(): string {
  return rendererInstanceId;
}
