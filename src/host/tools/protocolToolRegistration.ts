import type { ProgrammaticDeclaration, ToolHandler, ToolLoader, ToolSchema } from '../protocol/tools';
import type { ToolStepLabelKey } from '@shared/contract';

type ProtocolToolRegistryPort = {
  register(schema: ToolSchema, loader: ToolLoader): void;
  unregister(name: string): boolean;
  has(name: string): boolean;
  getDeclaration?(name: string): ProgrammaticDeclaration | undefined;
  getSchemas(): readonly ToolSchema[];
  resolve(name: string): Promise<ToolHandler>;
};

let registryPort: ProtocolToolRegistryPort | null = null;

export function setProtocolToolRegistryPort(port: ProtocolToolRegistryPort): void {
  registryPort = port;
}

export function registerProtocolTool(schema: ToolSchema, loader: ToolLoader): void {
  if (!registryPort) {
    throw new Error('Protocol tool registry is not initialized');
  }
  registryPort.register(schema, loader);
}

export function unregisterProtocolTool(name: string): boolean {
  return registryPort?.unregister(name) ?? false;
}

export function hasProtocolTool(name: string): boolean {
  return registryPort?.has(name) ?? false;
}

export function getProtocolDeclaration(name: string): ProgrammaticDeclaration | undefined {
  return registryPort?.getDeclaration?.(name);
}

export function getProtocolToolSchemas(): readonly ToolSchema[] {
  return registryPort?.getSchemas() ?? [];
}

export function resolveProtocolToolStepLabel(
  name: string,
  args: Record<string, unknown>,
): ToolStepLabelKey | undefined {
  const declaration = registryPort?.getSchemas().find((schema) => schema.name === name)?.stepLabel;
  if (!declaration) return undefined;
  const variantValue = declaration.variant
    ? args[declaration.variant.argument]
    : undefined;
  if (typeof variantValue === 'string') {
    return declaration.variant?.values[variantValue] ?? declaration.default;
  }
  return declaration.default;
}

// Distinguish withdrawal from a loader or handler throwing an arbitrary error.
export class ProtocolLoadAborted extends Error {
  constructor() {
    super('ABORTED');
  }

  result() {
    return { success: false, error: this.message, metadata: { code: 'ABORTED' } };
  }
}

export function resolveProtocolTool(name: string, signal?: AbortSignal): Promise<ToolHandler> {
  if (!registryPort) {
    return Promise.reject(new Error('Protocol tool registry is not initialized'));
  }
  if (!signal) return registryPort.resolve(name);
  if (signal.aborted) return Promise.reject(new ProtocolLoadAborted());
  // Loading may be shared across calls. Withdraw this waiter only. Never
  // race the handler itself: the executing owner must unwind under its lock.
  const loading = registryPort.resolve(name);
  return new Promise<ToolHandler>((resolve, reject) => {
    const cancel = () => reject(new ProtocolLoadAborted());
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    loading.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
  });
}
