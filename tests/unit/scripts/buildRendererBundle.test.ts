import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import * as crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import {
  DEFAULT_RENDERER_BUNDLE_MANIFEST_TTL_SECONDS,
  buildRendererBundleManifest,
  buildRendererRollbackManifest,
  createDeterministicRendererArchive,
  deriveMinShellVersion,
  resolveRendererBundleSigningOptions,
} from '../../../scripts/build-renderer-bundle.mjs';

function writeStubBaseline(baselineRoot: string, capabilityIds: string[]): void {
  const capabilitiesPath = path.join(baselineRoot, 'src/host/shellCapabilities.ts');
  fs.mkdirSync(path.dirname(capabilitiesPath), { recursive: true });
  fs.writeFileSync(
    capabilitiesPath,
    `export function getShellCapabilityIds(): string[] {\n  return ${JSON.stringify(capabilityIds)};\n}\n`,
    'utf8',
  );
}

async function loadStubBaselineCapabilities(baselineRoot: string): Promise<string[]> {
  const capabilitiesPath = path.join(baselineRoot, 'src/host/shellCapabilities.ts');
  const mod = await import(pathToFileURL(capabilitiesPath).href);
  return mod.getShellCapabilityIds();
}

let tmp: string;
let archivePath: string;
let expectedSha: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-script-'));
  archivePath = path.join(tmp, 'bundle.tar.gz');
  const bytes = Buffer.from('fake-bundle-content-xyz');
  fs.writeFileSync(archivePath, bytes);
  expectedSha = crypto.createHash('sha256').update(bytes).digest('hex');
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('buildRendererBundleManifest', () => {
  it('produces a manifest with the archive sha256 as contentHash', () => {
    const manifest = buildRendererBundleManifest({
      archivePath,
      version: '0.17.0',
      minShellVersion: '0.16.0',
      bundleUrl: 'https://oss.example/renderer-bundle/latest/bundle.tar.gz',
    });

    expect(manifest).toEqual({
      version: '0.17.0',
      contentHash: expectedSha,
      minShellVersion: '0.16.0',
      bundleUrl: 'https://oss.example/renderer-bundle/latest/bundle.tar.gz',
    });
  });

  it('throws without minShellVersion instead of falling back to the bundle version', () => {
    expect(() =>
      buildRendererBundleManifest({
        archivePath,
        version: '0.17.0',
        bundleUrl: 'https://oss.example/bundle.tar.gz',
      }),
    ).toThrow(/minShellVersion is required/);
    expect(() =>
      buildRendererBundleManifest({
        archivePath,
        version: '0.17.0',
        minShellVersion: '   ',
        bundleUrl: 'https://oss.example/bundle.tar.gz',
      }),
    ).toThrow(/minShellVersion is required/);
    expect(() =>
      buildRendererRollbackManifest({
        version: '0.17.0',
      }),
    ).toThrow(/minShellVersion is required/);
  });

  it('includes required shell capabilities when provided', () => {
    const manifest = buildRendererBundleManifest({
      archivePath,
      version: '0.17.0',
      minShellVersion: '0.17.0',
      bundleUrl: 'https://oss.example/bundle.tar.gz',
      requiredShellCapabilities: ['domain:update/check', 'domain:mcp/listTools', 'native:tauri/desktop_get_capabilities'],
      requiredRuntimeAssets: ['playwright-browser-runtime', 'onnxruntime-vad'],
      requiredResources: ['resources/browser-relay-extension'],
    });

    expect(manifest.requiredShellCapabilities).toEqual([
      'domain:update/check',
      'domain:mcp/listTools',
      'native:tauri/desktop_get_capabilities',
    ]);
    expect(manifest.requiredRuntimeAssets).toEqual([
      'playwright-browser-runtime',
      'onnxruntime-vad',
    ]);
    expect(manifest.requiredResources).toEqual(['resources/browser-relay-extension']);
  });

  it('dedupes required shell capabilities', () => {
    const manifest = buildRendererBundleManifest({
      archivePath,
      version: '0.17.0',
      minShellVersion: '0.17.0',
      bundleUrl: 'https://oss.example/bundle.tar.gz',
      requiredShellCapabilities: ['domain:update/check', 'domain:update/check'],
    });

    expect(manifest.requiredShellCapabilities).toEqual(['domain:update/check']);
  });

  it('throws when the archive is missing (fail closed)', () => {
    expect(() =>
      buildRendererBundleManifest({
        archivePath: path.join(tmp, 'nope.tar.gz'),
        version: '0.17.0',
        minShellVersion: '0.17.0',
        bundleUrl: 'https://oss.example/bundle.tar.gz',
      }),
    ).toThrow();
  });

  it('throws when required shell capabilities contain empty values', () => {
    expect(() =>
      buildRendererBundleManifest({
        archivePath,
        version: '0.17.0',
        minShellVersion: '0.17.0',
        bundleUrl: 'https://oss.example/bundle.tar.gz',
        requiredShellCapabilities: ['domain:update/check', ''],
      }),
    ).toThrow(/requiredShellCapabilities/);
  });

  it('throws when required runtime assets or resources contain empty values', () => {
    expect(() =>
      buildRendererBundleManifest({
        archivePath,
        version: '0.17.0',
        minShellVersion: '0.17.0',
        bundleUrl: 'https://oss.example/bundle.tar.gz',
        requiredRuntimeAssets: ['playwright-browser-runtime', ''],
      }),
    ).toThrow(/requiredRuntimeAssets/);
    expect(() =>
      buildRendererBundleManifest({
        archivePath,
        version: '0.17.0',
        minShellVersion: '0.17.0',
        bundleUrl: 'https://oss.example/bundle.tar.gz',
        requiredResources: ['resources/browser-relay-extension', ''],
      }),
    ).toThrow(/requiredResources/);
  });

  it('throws when required shell capabilities target shells before the capability gate exists', () => {
    expect(() =>
      buildRendererBundleManifest({
        archivePath,
        version: '0.16.93',
        minShellVersion: '0.16.92',
        bundleUrl: 'https://oss.example/bundle.tar.gz',
        requiredShellCapabilities: ['domain:update/check'],
      }),
    ).toThrow(/minShellVersion >= 0\.16\.93/);
  });

  it('builds rollback-to-builtin manifests without archive fields', () => {
    const manifest = buildRendererRollbackManifest({
      version: '0.17.0',
      minShellVersion: '0.16.93',
      rollbackReason: 'bad renderer overlay',
    });

    expect(manifest).toEqual({
      version: '0.17.0',
      minShellVersion: '0.16.93',
      rollbackToBuiltin: true,
      rollbackReason: 'bad renderer overlay',
    });
  });

  it('throws when rollback targets shells before rollback support exists', () => {
    expect(() =>
      buildRendererRollbackManifest({
        version: '0.17.0',
        minShellVersion: '0.16.92',
      }),
    ).toThrow(/rollbackToBuiltin needs minShellVersion >= 0\.16\.93/);
  });
});

describe('createDeterministicRendererArchive', () => {
  it('produces the same bundle hash across build directories and mtimes', () => {
    const rendererA = path.join(tmp, 'renderer-a');
    const rendererB = path.join(tmp, 'renderer-b');
    fs.mkdirSync(path.join(rendererA, 'assets'), { recursive: true });
    fs.mkdirSync(path.join(rendererB, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(rendererA, 'index.html'), '<main>Neo</main>');
    fs.writeFileSync(path.join(rendererA, 'assets', 'app.js'), 'console.log("neo")');
    // Reverse creation order and timestamps to model concurrent main/tag builds.
    fs.writeFileSync(path.join(rendererB, 'assets', 'app.js'), 'console.log("neo")');
    fs.writeFileSync(path.join(rendererB, 'index.html'), '<main>Neo</main>');
    fs.utimesSync(path.join(rendererA, 'index.html'), new Date('2026-01-01'), new Date('2026-01-01'));
    fs.utimesSync(path.join(rendererB, 'index.html'), new Date('2026-07-12'), new Date('2026-07-12'));

    const archiveA = path.join(tmp, 'bundle-a.tar.gz');
    const archiveB = path.join(tmp, 'bundle-b.tar.gz');
    createDeterministicRendererArchive({ rendererDir: rendererA, archivePath: archiveA });
    createDeterministicRendererArchive({ rendererDir: rendererB, archivePath: archiveB });

    const hash = (filePath: string) => crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
    expect(hash(archiveA)).toBe(hash(archiveB));
  });
});

describe('resolveRendererBundleSigningOptions', () => {
  it('defaults renderer bundle manifests to a long-lived static artifact TTL', () => {
    expect(resolveRendererBundleSigningOptions({ argv: ['node', 'script'], env: {} })).toEqual({
      ttlSeconds: DEFAULT_RENDERER_BUNDLE_MANIFEST_TTL_SECONDS,
    });
    expect(DEFAULT_RENDERER_BUNDLE_MANIFEST_TTL_SECONDS).toBe(365 * 24 * 60 * 60);
  });

  it('allows release jobs to override renderer manifest TTL', () => {
    expect(resolveRendererBundleSigningOptions({
      argv: ['node', 'script', '--manifest-ttl-seconds', '86400'],
      env: {},
    })).toEqual({ ttlSeconds: 86400 });
    expect(resolveRendererBundleSigningOptions({
      argv: ['node', 'script'],
      env: { RENDERER_BUNDLE_MANIFEST_TTL_SECONDS: '172800' },
    })).toEqual({ ttlSeconds: 172800 });
  });

  it('allows release jobs to pin an explicit renderer manifest expiry', () => {
    expect(resolveRendererBundleSigningOptions({
      argv: ['node', 'script', '--manifest-expires-at', '2099-12-31T23:59:59.000Z'],
      env: { RENDERER_BUNDLE_MANIFEST_TTL_SECONDS: '86400' },
    })).toEqual({ expiresAt: '2099-12-31T23:59:59.000Z' });
  });

  it('rejects invalid renderer manifest signing TTL inputs', () => {
    expect(() => resolveRendererBundleSigningOptions({
      argv: ['node', 'script', '--manifest-ttl-seconds', '0'],
      env: {},
    })).toThrow(/positive integer/);
    expect(() => resolveRendererBundleSigningOptions({
      argv: ['node', 'script', '--manifest-expires-at', 'not-a-date'],
      env: {},
    })).toThrow(/valid date/);
  });
});

describe('deriveMinShellVersion', () => {
  it('derives the lowest compatible shell version from the newest unbroken run instead of the bundle version', async () => {
    const baseIds = ['domain:mcp/listTools', 'domain:update/check'];
    const allRequired = [...baseIds, 'domain:roles/list'];
    const roots: Record<string, string> = {
      '0.32.0': path.join(tmp, 'tag-0.32.0'),
      '0.33.0': path.join(tmp, 'tag-0.33.0'),
      '0.34.0': path.join(tmp, 'tag-0.34.0'),
    };
    writeStubBaseline(roots['0.32.0'], baseIds);
    writeStubBaseline(roots['0.33.0'], allRequired);
    writeStubBaseline(roots['0.34.0'], [...allRequired, 'native:tauri/desktop_get_capabilities']);

    const result = await deriveMinShellVersion({
      bundleVersion: '0.34.2',
      requiredShellCapabilities: allRequired,
      publishedShellVersions: () => ['v0.32.0', 'v0.34.0', 'v0.33.0', 'v0.35.0', 'v0.16.92', 'v0.16.101-wintest1'],
      loadShellCapabilityIds: (version: string) => loadStubBaselineCapabilities(roots[version]),
    });

    expect(result).toEqual({
      minShellVersion: '0.33.0',
      reason: null,
      checked: [
        { version: '0.34.0', tag: 'v0.34.0', compatible: true, missingCount: 0 },
        { version: '0.33.0', tag: 'v0.33.0', compatible: true, missingCount: 0 },
        { version: '0.32.0', tag: 'v0.32.0', compatible: false, missingCount: 1 },
      ],
    });
  });

  it('stops at the first incompatible shell so intermediate published shells cannot be skipped', async () => {
    const required = ['domain:mcp/listTools', 'domain:roles/list'];
    const roots: Record<string, string> = {
      '0.32.0': path.join(tmp, 'gap-0.32.0'),
      '0.33.0': path.join(tmp, 'gap-0.33.0'),
      '0.34.0': path.join(tmp, 'gap-0.34.0'),
    };
    writeStubBaseline(roots['0.32.0'], required);
    writeStubBaseline(roots['0.33.0'], ['domain:mcp/listTools']);
    writeStubBaseline(roots['0.34.0'], required);

    const result = await deriveMinShellVersion({
      bundleVersion: '0.34.2',
      requiredShellCapabilities: required,
      publishedShellVersions: ['v0.32.0', 'v0.33.0', 'v0.34.0'],
      loadShellCapabilityIds: (version: string) => loadStubBaselineCapabilities(roots[version]),
    });

    expect(result.minShellVersion).toBe('0.34.0');
    expect(result.reason).toBeNull();
    expect(result.checked?.map((entry: { version: string }) => entry.version)).toEqual(['0.34.0', '0.33.0']);
  });

  it('returns published-shell-list-unavailable when listing throws or has zero candidates', async () => {
    const fromThrow = await deriveMinShellVersion({
      bundleVersion: '0.34.2',
      requiredShellCapabilities: ['domain:update/check'],
      publishedShellVersions: () => {
        throw new Error('git ls-remote and local tag listing failed');
      },
      loadShellCapabilityIds: async () => [],
    });
    expect(fromThrow.minShellVersion).toBeNull();
    expect(fromThrow.reason).toBe('published-shell-list-unavailable');
    expect(fromThrow.detail.error).toContain('git ls-remote and local tag listing failed');

    const fromEmpty = await deriveMinShellVersion({
      bundleVersion: '0.34.2',
      requiredShellCapabilities: ['domain:update/check'],
      publishedShellVersions: ['v0.16.92', 'v0.35.0'],
      loadShellCapabilityIds: async () => [],
    });
    expect(fromEmpty.minShellVersion).toBeNull();
    expect(fromEmpty.reason).toBe('published-shell-list-unavailable');
  });

  it('returns no-compatible-published-shell with missing count and first 5 ids when newest tag misses capabilities', async () => {
    const newestRoot = path.join(tmp, 'newest-0.34.2');
    writeStubBaseline(newestRoot, ['domain:update/check']);
    const missingIds = [
      'domain:zeta/act',
      'domain:alpha/act',
      'domain:beta/act',
      'domain:gamma/act',
      'domain:delta/act',
      'domain:epsilon/act',
      'domain:eta/act',
    ];

    const result = await deriveMinShellVersion({
      bundleVersion: '0.34.2',
      requiredShellCapabilities: ['domain:update/check', ...missingIds],
      publishedShellVersions: ['v0.34.2', 'v0.34.1'],
      loadShellCapabilityIds: () => loadStubBaselineCapabilities(newestRoot),
    });

    expect(result.minShellVersion).toBeNull();
    expect(result.reason).toBe('no-compatible-published-shell');
    expect(result.detail.missingCount).toBe(7);
    expect(result.detail.firstMissingIds).toEqual([
      'domain:alpha/act',
      'domain:beta/act',
      'domain:delta/act',
      'domain:epsilon/act',
      'domain:eta/act',
    ]);
  });

  it('returns baseline-load-failed with tag and error message when a tag capability file cannot be loaded', async () => {
    const root0340 = path.join(tmp, 'load-ok-0.34.0');
    writeStubBaseline(root0340, ['domain:update/check']);

    const result = await deriveMinShellVersion({
      bundleVersion: '0.34.2',
      requiredShellCapabilities: ['domain:update/check'],
      publishedShellVersions: ['v0.34.0', 'v0.33.0'],
      loadShellCapabilityIds: async (version: string) => {
        if (version === '0.33.0') {
          throw new Error('worktree checkout failed for v0.33.0');
        }
        return loadStubBaselineCapabilities(root0340);
      },
    });

    expect(result.minShellVersion).toBeNull();
    expect(result.reason).toBe('baseline-load-failed');
    expect(result.detail.tag).toBe('v0.33.0');
    expect(result.detail.error).toContain('worktree checkout failed for v0.33.0');
  });

  it('reproduces the 2026-11-27 v0.33.0 scenario as no-compatible-published-shell instead of returning 0.33.0', async () => {
    const v0330Capabilities = Array.from({ length: 431 }, (_, idx) => `domain:legacy/cap_${String(idx).padStart(3, '0')}`);
    const sharedRequired = v0330Capabilities.slice(0, 296);
    const addedAfter0330 = Array.from({ length: 83 }, (_, idx) => `domain:new034/cap_${String(idx).padStart(3, '0')}`);
    const rendererRequired = [...sharedRequired, ...addedAfter0330];
    expect(rendererRequired).toHaveLength(379);

    const stub0330 = path.join(tmp, 'stub-2026-11-27-v0.33.0');
    writeStubBaseline(stub0330, v0330Capabilities);

    const result = await deriveMinShellVersion({
      bundleVersion: '0.33.0',
      requiredShellCapabilities: rendererRequired,
      publishedShellVersions: ['v0.33.0'],
      loadShellCapabilityIds: () => loadStubBaselineCapabilities(stub0330),
    });

    expect(result.minShellVersion).toBeNull();
    expect(result.reason).toBe('no-compatible-published-shell');
    expect(result.detail.tag).toBe('v0.33.0');
    expect(result.detail.missingCount).toBe(83);
    expect(result.detail.firstMissingIds).toEqual(addedAfter0330.slice(0, 5));
  });
});
