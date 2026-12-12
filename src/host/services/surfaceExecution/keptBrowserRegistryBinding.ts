import type { KeptBrowserRegistry } from './keptBrowserRegistry';

let configuredRegistry: KeptBrowserRegistry | null = null;

/** Settlement can inspect an existing park without initializing the browser service. */
export function getConfiguredKeptBrowserRegistry(): KeptBrowserRegistry | null {
  return configuredRegistry;
}

export function configureKeptBrowserRegistry(registry: KeptBrowserRegistry): KeptBrowserRegistry {
  configuredRegistry = registry;
  return registry;
}
