import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const E2E_PORT_BASE = 20_000;
const E2E_PORT_SPAN = 20_000;

const REQUIRED_DIST_ARTIFACTS = [
  'dist/web/webServer.cjs',
  'dist/web/webServer.bundle.cjs',
  'dist/renderer/index.html',
] as const;

const RENDERER_DIST_DIR = 'dist/renderer';
const EXTERNAL_OR_INLINE_URL_RE = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i;

type ResolveE2eWebPortOptions = {
  explicitPort?: string;
  pid?: number;
  isPortInUse?: (port: number) => boolean;
};

type E2eVideoMode = 'off' | 'on' | 'retain-on-failure';
type E2eTraceMode = 'on' | 'retain-on-failure';

interface ResolveE2eWebServerConfigOptions {
  env?: Record<string, string | undefined>;
  repoRoot: string;
  pid?: number;
  isPortInUse?: (port: number) => boolean;
  existsSync?: (targetPath: string) => boolean;
  readFileSync?: (targetPath: string, encoding: BufferEncoding) => string;
}

interface ResolvedE2eWebServerConfig {
  webPort: number;
  callerPinnedPort: boolean;
  reuseExistingServer: boolean;
  video: E2eVideoMode;
  trace: E2eTraceMode;
  skipBuild: boolean;
  skipBuildRequested: boolean;
  missingArtifacts: string[];
  command: string;
}

function portIsInUse(port: number): boolean {
  try {
    return execFileSync('lsof', ['-ti', `:${port}`], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] })
      .trim()
      .length > 0;
  } catch {
    // lsof exits 1 when no process owns the port.
    return false;
  }
}

interface ParsedRendererHtmlAssets {
  scripts: string[];
  assets: string[];
}

function parseRendererHtmlAssets(html: string): ParsedRendererHtmlAssets {
  const withoutComments = html.replace(/<!--[\s\S]*?-->/g, '');
  const scripts = new Set<string>();
  const assets = new Set<string>();
  const tagRe = /<(script|link)\b([^>]*)>/gi;
  let match: RegExpExecArray | null = tagRe.exec(withoutComments);
  while (match !== null) {
    const tag = match[1].toLowerCase();
    const attrs = match[2] ?? '';
    const attrName = tag === 'script' ? 'src' : 'href';
    const attrRe = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]+)"|'([^']+)'|([^\\s"'=<>` + '`' + `]+))`, 'i');
    const attrMatch = attrRe.exec(attrs);
    const rawRef = (attrMatch?.[1] ?? attrMatch?.[2] ?? attrMatch?.[3] ?? '').trim();
    if (rawRef && !EXTERNAL_OR_INLINE_URL_RE.test(rawRef)) {
      const withoutQueryOrHash = rawRef.split(/[?#]/, 1)[0]?.trim() ?? '';
      const strippedLeading = withoutQueryOrHash.replace(/^(?:\.\/|\/)+/, '');
      if (strippedLeading) {
        const normalized = path.posix.normalize(strippedLeading);
        if (normalized && !normalized.startsWith('..') && normalized !== '.') {
          const relPath = `${RENDERER_DIST_DIR}/${normalized}`;
          assets.add(relPath);
          if (tag === 'script') {
            scripts.add(relPath);
          }
        }
      }
    }
    match = tagRe.exec(withoutComments);
  }
  return { scripts: [...scripts], assets: [...assets] };
}

/**
 * Extract local static asset paths referenced by dist/renderer/index.html (<script src> & <link href>).
 * Returns repo-relative paths under dist/renderer/ (e.g. "dist/renderer/assets/index-xxx.js").
 */
export function extractRendererHtmlAssetPaths(html: string): string[] {
  return parseRendererHtmlAssets(html).assets;
}

/** Keep concurrent E2E invocations off each other's web-server port. */
export function resolveE2eWebPort({
  explicitPort,
  pid = process.pid,
  isPortInUse = portIsInUse,
}: ResolveE2eWebPortOptions = {}): number {
  const trimmed = explicitPort?.trim();
  if (trimmed) {
    const parsed = Number(trimmed);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65_535) {
      throw new Error(`Invalid E2E_WEB_PORT "${trimmed}": expected an integer between 1 and 65535`);
    }
    return parsed;
  }

  let port = E2E_PORT_BASE + (Math.abs(Math.trunc(pid)) % E2E_PORT_SPAN);
  for (let attempts = 0; attempts < E2E_PORT_SPAN; attempts += 1) {
    if (!isPortInUse(port)) return port;
    port = port === E2E_PORT_BASE + E2E_PORT_SPAN - 1 ? E2E_PORT_BASE : port + 1;
  }

  throw new Error('No free E2E web port available');
}

export function resolveE2eVideoMode(env: Record<string, string | undefined>): E2eVideoMode {
  if (env.E2E_DISABLE_VIDEO === '1') return 'off';
  if (env.E2E_RECORD_VIDEO === '1') return 'on';
  return 'retain-on-failure';
}

export function resolveE2eTraceMode(env: Record<string, string | undefined>): E2eTraceMode {
  if (env.E2E_RECORD_TRACE === '1') return 'on';
  return 'retain-on-failure';
}

/** Ensure a single sticky runId across all worker spawns and retries in one Playwright run. */
export function ensureE2eSensorRunId(
  env: Record<string, string | undefined> = process.env,
  pid = process.pid,
): string {
  const existing = env.E2E_SENSOR_RUN_ID?.trim();
  if (existing) return existing;
  const generated = `e2e-${Date.now()}-${pid}`;
  env.E2E_SENSOR_RUN_ID = generated;
  return generated;
}

ensureE2eSensorRunId();

/**
 * Resolve worktree-isolated webServer settings before sticky-writing E2E_WEB_PORT into process.env.
 * Fixes the bug where overwriting process.env.E2E_WEB_PORT forced `!process.env.E2E_WEB_PORT`
 * (reuseExistingServer) to always evaluate false and mislabeled derived ports as "(explicit)".
 */
export function resolveE2eWebServerConfig({
  env = process.env,
  repoRoot,
  pid = process.pid,
  isPortInUse = portIsInUse,
  existsSync = fs.existsSync,
  readFileSync = fs.readFileSync,
}: ResolveE2eWebServerConfigOptions): ResolvedE2eWebServerConfig {
  const rawExplicitPort = env.E2E_WEB_PORT?.trim() || undefined;
  const derivedByParent = env.E2E_WEB_PORT_DERIVED === '1';
  const callerPinnedPort = Boolean(rawExplicitPort) && !derivedByParent;
  const useLocalAgentModel = env.CODE_AGENT_E2E_LOCAL_AGENT_MODEL === '1';

  const webPort = resolveE2eWebPort({
    explicitPort: rawExplicitPort,
    pid,
    isPortInUse,
  });

  const reuseExistingServer = env.E2E_REUSE_EXISTING_SERVER === '1' && !env.CI && !useLocalAgentModel;
  const video = resolveE2eVideoMode(env);
  const trace = resolveE2eTraceMode(env);

  const skipBuildRequested = env.E2E_SKIP_BUILD === '1';
  const missingArtifacts: string[] = REQUIRED_DIST_ARTIFACTS.filter(
    (relPath) => !existsSync(path.join(repoRoot, relPath)),
  );

  // Verify local assets referenced by dist/renderer/index.html also exist so half-built,
  // 0-byte, or scriptless dist/ cannot skip build and serve a blank page / 404.
  if (skipBuildRequested && !missingArtifacts.includes('dist/renderer/index.html')) {
    const indexPath = path.join(repoRoot, 'dist/renderer/index.html');
    let html: string | null = null;
    try {
      html = readFileSync(indexPath, 'utf8');
    } catch {
      missingArtifacts.push('dist/renderer/index.html (unreadable)');
    }
    if (html !== null && html !== undefined) {
      const { scripts, assets } = parseRendererHtmlAssets(html);
      if (scripts.length === 0) {
        missingArtifacts.push('dist/renderer/assets/* (no local <script src> entry in index.html)');
      }
      for (const relAsset of assets) {
        if (!existsSync(path.join(repoRoot, relAsset))) {
          missingArtifacts.push(relAsset);
        }
      }
    }
  }

  const skipBuild = skipBuildRequested && missingArtifacts.length === 0;
  const startServerCmd = `WEB_HOST=127.0.0.1 WEB_PORT=${webPort} node dist/web/webServer.cjs`;
  const command = skipBuild
    ? `cd ../.. && ${startServerCmd}`
    : `cd ../.. && npm run build:web && npm run build:renderer && ${startServerCmd}`;

  return {
    webPort,
    callerPinnedPort,
    reuseExistingServer,
    video,
    trace,
    skipBuild,
    skipBuildRequested,
    missingArtifacts,
    command,
  };
}
