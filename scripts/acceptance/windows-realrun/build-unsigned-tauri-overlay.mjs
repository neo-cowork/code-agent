#!/usr/bin/env node
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..', '..', '..');
const WEBVIEW2_DEBUG_PORT = 9339;
const PLACEHOLDER_PUBKEY = 'DISABLED_LOCAL_BUILD_USE_TAURI_RELEASE_BUNDLE';
const DISABLED_UPDATER_ENDPOINT = 'https://agent-neo-releases.oss-cn-shanghai.aliyuncs.com/dev-disabled/latest.json';

function buildUnsignedTestMinisignPubkey() {
  // Valid minisign public-key payload (algorithm "RW" + 8-byte zero keynum + 32-byte zero pubkey)
  // generated in-memory so test-only builds pass updater pubkey parsing and non-placeholder
  // verification without requiring production signing keys.
  const rawKeyBytes = Buffer.concat([Buffer.from('RW', 'ascii'), Buffer.alloc(40, 0)]);
  const minisignDoc = [
    'untrusted comment: agent-neo windows-realrun unsigned test-only updater key',
    rawKeyBytes.toString('base64'),
    '',
  ].join('\n');
  return Buffer.from(minisignDoc, 'utf8').toString('base64');
}

function requireArgValue(flag, value) {
  if (typeof value !== 'string' || !value.trim() || value.startsWith('--')) {
    throw new Error(`${flag} requires a non-empty file path`);
  }
  return value;
}

function parseArgs(argv) {
  let basePath = null;
  let outPath = null;
  let pubkeyOutPath = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--base') {
      basePath = requireArgValue(arg, argv[i + 1]);
      i += 1;
    } else if (arg === '--out') {
      outPath = requireArgValue(arg, argv[i + 1]);
      i += 1;
    } else if (arg === '--pubkey-out') {
      pubkeyOutPath = requireArgValue(arg, argv[i + 1]);
      i += 1;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return { basePath, outPath, pubkeyOutPath };
}

const { basePath, outPath, pubkeyOutPath } = parseArgs(process.argv.slice(2));
const baseJsonText = basePath
  ? fs.readFileSync(basePath, 'utf8').replace(/^\uFEFF/, '')
  : execFileSync(
      process.execPath,
      [path.join(repoRoot, 'scripts', 'tauri-platform-config.mjs'), 'win32-x64'],
      { cwd: repoRoot, encoding: 'utf8' },
    );

const overlay = JSON.parse(baseJsonText);
const envPubkey = (process.env.TAURI_UPDATER_PUBKEY ?? '').trim();
const resolvedPubkey = envPubkey && envPubkey !== PLACEHOLDER_PUBKEY
  ? envPubkey
  : buildUnsignedTestMinisignPubkey();

// Tauri merge patches replace arrays. Preserve every window and wry's default flags.
const { app: { windows } } = JSON.parse(fs.readFileSync(path.join(repoRoot, 'src-tauri', 'tauri.conf.json'), 'utf8'));
const mainWindow = windows.find((window) => window.label === 'main');
if (!mainWindow) throw new Error('Missing main window in tauri.conf.json');
mainWindow.additionalBrowserArgs = `--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port=${WEBVIEW2_DEBUG_PORT}`;
overlay.app = { ...overlay.app, windows };

overlay.bundle = {
  ...overlay.bundle,
  createUpdaterArtifacts: false,
  windows: {
    ...overlay.bundle?.windows,
    certificateThumbprint: null,
    digestAlgorithm: null,
    timestampUrl: null,
    nsis: {
      ...overlay.bundle?.windows?.nsis,
      installMode: 'currentUser',
    },
  },
};

overlay.plugins = {
  ...overlay.plugins,
  updater: {
    pubkey: resolvedPubkey,
    endpoints: [DISABLED_UPDATER_ENDPOINT],
  },
};

const serialized = `${JSON.stringify(overlay, null, 2)}\n`;
if (pubkeyOutPath) {
  fs.mkdirSync(path.dirname(path.resolve(pubkeyOutPath)), { recursive: true });
  fs.writeFileSync(pubkeyOutPath, `${resolvedPubkey}\n`, 'utf8');
}
if (outPath) {
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, serialized, 'utf8');
  console.error(`wrote unsigned windows-realrun tauri overlay -> ${outPath}`);
} else {
  process.stdout.write(serialized);
}
