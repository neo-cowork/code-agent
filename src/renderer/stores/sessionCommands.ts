import { IPC_DOMAINS } from '@shared/ipc';

export async function invokeSession<T>(action: string, payload?: unknown): Promise<T> {
  const response = await window.domainAPI?.invoke<T>(IPC_DOMAINS.SESSION, action, payload);
  if (!response?.success) {
    throw Object.assign(new Error(response?.error?.message || `Session action failed: ${action}`), { code: response?.error?.code });
  }
  return response.data as T;
}

export async function invokeAgentEngine<T>(action: string, payload?: unknown): Promise<T> {
  const response = await window.domainAPI?.invoke<T>(IPC_DOMAINS.AGENT_ENGINE, action, payload);
  if (!response?.success) {
    throw new Error(response?.error?.message || `Agent Engine action failed: ${action}`);
  }
  return response.data as T;
}
