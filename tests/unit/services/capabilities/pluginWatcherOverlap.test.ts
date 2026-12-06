import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ManualCapabilityPackageService } from '../../../../src/host/services/capabilities/manualCapabilityPackageService';
import { PluginRegistry } from '../../../../src/host/plugins/pluginRegistry';
import {
  hashPluginPackage,
  writePluginApprovalReceipt,
} from '../../../../src/host/plugins/pluginApprovalReceipt';
import type { LoadedPlugin, PluginManifest } from '../../../../src/host/plugins/types';

function createWatcherHarness() {
  type ActiveWatcher = {
    onAdded: (pluginDir: string) => void | Promise<void>;
    onRemoved: (pluginName: string) => void | Promise<void>;
  };
  const activeWatchers = new Set<ActiveWatcher>();
  const stopFns: Array<() => void> = [];
  const watch = vi.fn((
    added: (pluginDir: string) => void,
    removed: (pluginName: string) => void,
  ) => {
    const watcher: ActiveWatcher = {
      onAdded: added as (pluginDir: string) => void | Promise<void>,
      onRemoved: removed as (pluginName: string) => void | Promise<void>,
    };
    activeWatchers.add(watcher);
    const stop = vi.fn(() => {
      activeWatchers.delete(watcher);
    });
    stopFns.push(stop);
    return stop;
  });
  return { watch, stopFns };
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

let tempRoot: string;
let pluginsDir: string;
let harness: ReturnType<typeof createWatcherHarness>;
let registry: PluginRegistry;
let plugins: Map<string, LoadedPlugin>;

async function installFixture(id: string, deactivate?: () => Promise<void>): Promise<void> {
  const root = path.join(pluginsDir, id);
  const manifest: PluginManifest = {
    id,
    name: id,
    version: '1.0.0',
    main: 'index.js',
    permissions: [],
    surfaces: ['tools'],
  };
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(path.join(root, 'plugin.json'), JSON.stringify(manifest), 'utf8');
  await fs.writeFile(path.join(root, 'index.js'), 'module.exports = { async activate() {} };\n', 'utf8');
  await writePluginApprovalReceipt(root, {
    pluginId: id,
    packageHash: await hashPluginPackage(root),
    permissions: [],
    sandboxValidatedAt: 1,
    approvedAt: 2,
  });
  plugins.set(id, {
    manifest,
    rootPath: root,
    state: 'active',
    entry: { activate: async () => undefined, deactivate },
    registeredTools: [],
  });
}

beforeEach(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'neo-watcher-overlap-'));
  pluginsDir = path.join(tempRoot, 'plugins');
  await fs.mkdir(pluginsDir, { recursive: true });
  harness = createWatcherHarness();
  registry = new PluginRegistry(harness.watch, () => undefined);
  plugins = (registry as unknown as { plugins: Map<string, LoadedPlugin> }).plugins;
});

afterEach(async () => {
  await fs.rm(tempRoot, { recursive: true, force: true });
});

describe('watcher pause overlap through production callers', () => {
  it('keeps the watcher off until the second overlapping uninstall finishes', async () => {
    const firstPaused = deferred();
    const firstRelease = deferred();
    const secondPaused = deferred();
    const secondRelease = deferred();
    await installFixture('overlap-first', async () => {
      firstPaused.resolve();
      await firstRelease.promise;
    });
    await installFixture('overlap-second', async () => {
      secondPaused.resolve();
      await secondRelease.promise;
    });
    const service = new ManualCapabilityPackageService({
      pluginsDir: () => pluginsDir,
      registry,
      useOsSandbox: false,
      lifecycle: () => undefined,
      internalFeatureRuntime: {
        isLoaded: () => false,
        load: async () => undefined,
        loadedHash: () => undefined,
        unload: async () => undefined,
      },
      isCurrentUserAdmin: () => true,
    });
    (registry as unknown as { startWatching: () => void }).startWatching();
    expect(harness.watch).toHaveBeenCalledTimes(1);

    const firstDone = service.uninstall('overlap-first');
    await Promise.race([firstPaused.promise, firstDone]);
    const secondDone = service.uninstall('overlap-second');
    await Promise.race([secondPaused.promise, secondDone]);

    firstRelease.resolve();
    await firstDone;
    expect(registry.getPlugin('overlap-first')).toBeUndefined();
    expect(await fs.stat(path.join(pluginsDir, 'overlap-first')).then(() => true, () => false)).toBe(false);
    expect(harness.watch).toHaveBeenCalledTimes(1);
    expect(harness.stopFns[0]).toHaveBeenCalledTimes(1);

    secondRelease.resolve();
    await secondDone;
    expect(registry.getPlugin('overlap-second')).toBeUndefined();
    expect(harness.watch).toHaveBeenCalledTimes(2);
    expect(harness.stopFns[1]).toHaveBeenCalledTimes(0);
  });
});
