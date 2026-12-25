// @vitest-environment jsdom
/**
 * Approval card presentation gate.
 *
 * Every request below comes from a PRODUCTION host entry (ToolExecutor with a capturing
 * requestPermission, the real requestDirectory / setRoleProactivity / browser clipboard modules with a
 * capturing canUseTool/requestPermission), never from a hand-built object, and is rendered through the
 * production PermissionCard in zh and en.
 */
import React from 'react';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, render as mount, screen } from '@testing-library/react';
import { HostReasonCode, type PermissionRequest } from '../../../src/shared/contract';
import { getChatUploadRoots } from '../../../src/host/tools/file/pathUtils';
import { classifyToolPath } from '../../../src/host/tools/utils/toolPathKind';
import { ConfirmationGate } from '../../../src/host/agent/confirmationGate';
import type { ToolSchema } from '../../../src/host/protocol/tools';

const state = vi.hoisted(() => ({
  language: 'zh' as 'zh' | 'en',
  request: null as unknown,
  definitions: new Map<string, Record<string, unknown>>(),
}));

vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const [{ zh }, { en }] = await Promise.all([
    import('../../../src/renderer/i18n/zh'),
    import('../../../src/renderer/i18n/en'),
  ]);
  return { useI18n: () => ({ t: state.language === 'zh' ? zh : en, language: state.language }) };
});
vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: () => ({
    pendingPermissionRequest: state.request,
    pendingPermissionSessionId: 'session-current',
    setPendingPermissionRequest: vi.fn(),
    recordPermissionDecision: vi.fn(),
    developerMode: false,
    workingDirectory: '/project',
  }),
}));
vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (selector: (value: { currentSessionId: string }) => unknown) =>
    selector({ currentSessionId: 'session-current' }),
}));
vi.mock('../../../src/renderer/stores/permissionStore', () => ({
  usePermissionStore: () => ({ checkMemory: () => null, saveMemory: vi.fn() }),
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { isAvailable: () => false, invoke: vi.fn() },
}));
vi.mock('../../../src/renderer/hooks/useToast', () => ({ toast: { error: vi.fn() } }));

// Host side: only the data sources behind the request builders are replaced; the builders are production code.
vi.mock('../../../src/host/tools/dispatch/toolResolver', () => ({
  getToolResolver: () => ({
    getDefinition: (name: string) => state.definitions.get(name),
    execute: vi.fn(async () => ({ success: true, output: 'ok' })),
  }),
}));
vi.mock('../../../src/host/services/infra/toolCache', () => ({
  getToolCache: () => ({ isCacheable: () => false, get: () => null, set: vi.fn() }),
}));
vi.mock('../../../src/host/tools/middleware/fileCheckpointMiddleware', () => ({
  createFileCheckpointIfNeeded: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../../src/host/security/writeIsolation', () => ({
  getWriteIsolationManager: () => ({ acquire: vi.fn(async () => () => {}) }),
  getWriteIsolationScope: () => null,
}));
vi.mock('../../../src/host/services/infra/logger', () => {
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return { logger: log, createLogger: () => log };
});
vi.mock('../../../src/host/services/project/projectService', () => ({
  getProjectService: () => ({
    getProjectDetail: (id: string) => ({ project: { id, name: 'Test', description: null, sourceRevision: 0 }, sources: [] }),
  }),
}));
vi.mock('../../../src/host/security/folderTrustService', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  setFolderTrust: vi.fn(),
}));
vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({ getSession: async () => null }),
}));
vi.mock('../../../src/host/services/roleAssets/roleAssetService', () => ({
  isPersistentRole: async () => true,
  listPersistentRoles: async () => ['mu-zhi'],
}));
vi.mock('../../../src/host/services/roleAssets/roleProactivity', () => ({
  resolveRoleProactivityConfig: async () => ({ level: 'daily', cadence: undefined, quietHours: null, topicsInclude: [], topicsExclude: [] }),
}));
vi.mock('../../../src/host/services/roleAssets/roleProactivityWrite', () => ({ writeRoleProactivityConfig: vi.fn() }));

import { PermissionCard } from '../../../src/renderer/components/PermissionDialog/PermissionCard';
import { describeApproval } from '../../../src/renderer/components/PermissionDialog/describeApproval';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { browserPool } from '../../../src/host/services/infra/browserPool';
import type { BrowserTargetRef } from '../../../src/host/services/infra/browser/types';
import { requestDirectoryModule } from '../../../src/host/tools/modules/file/requestDirectory';
import { executeSetRoleProactivity } from '../../../src/host/tools/modules/roleAuthoring/setRoleProactivity';
import { maybeExecuteBrowserSurfaceInteraction } from '../../../src/host/tools/vision/browserActionSurfaceInteractions';

type Languages = 'zh' | 'en';
const LANGUAGES: Languages[] = ['zh', 'en'];

interface Captured {
  /** how the request was produced */
  origin: string;
  tool: string;
  request: PermissionRequest;
}

const captured: Captured[] = [];
const noApproval: string[] = [];
let sampleDir = '';
let sampleFile = '';
let outsideFile = '';

function toRequest(raw: Record<string, unknown>, id: string): PermissionRequest {
  return { id, sessionId: 'session-current', timestamp: 1, ...raw } as unknown as PermissionRequest;
}

function sampleParams(schema: ToolSchema): Record<string, unknown> {
  const properties = (schema.inputSchema.properties ?? {}) as Record<string, { type?: string }>;
  const required = schema.inputSchema.required as string[] | undefined;
  const names = required?.length ? required : Object.keys(properties).slice(0, 1);
  const params: Record<string, unknown> = {};
  for (const name of names) {
    const type = properties[name]?.type;
    params[name] = type === 'number' || type === 'integer' ? 3
      : type === 'boolean' ? true
      : type === 'array' ? ['example']
      : type === 'object' ? {}
      : /url/iu.test(name) ? 'https://example.com'
      : /path|file|dir/iu.test(name) ? sampleFile
      : 'Weekly notes';
  }
  return params;
}

async function askThroughExecutor(
  tool: string, params: Record<string, unknown>, origin: string, forcePermissionHandler = true,
): Promise<void> {
  const requests: Array<Record<string, unknown>> = [];
  const executor = new ToolExecutor({
    requestPermission: async (req: unknown) => { requests.push(req as Record<string, unknown>); return false; },
    workingDirectory: sampleDir,
    // Ask for every permission-requiring tool so the request SHAPE of each registry tool is observable.
    forcePermissionHandler,
  });
  executor.setAuditEnabled(false);
  await executor.execute(tool, params, { sessionId: 'session-current' });
  if (requests.length === 0) { noApproval.push(tool); return; }
  captured.push({ origin, tool, request: toRequest(requests[0], `approval-${origin}-${tool}`) });
}

const EXECUTOR_OVERRIDES: Array<{ tool: string; params: Record<string, unknown>; origin: string }> = [
  { tool: 'Browser', params: { action: 'navigate', url: 'https://example.com' }, origin: 'executor:Browser navigate' },
  { tool: 'Browser', params: { action: 'click_text', text: 'Finish' }, origin: 'executor:Browser click_text' },
  { tool: 'Browser', params: { action: 'type', text: 'Zhang San', selector: '#name' }, origin: 'executor:Browser type' },
  { tool: 'Browser', params: { action: 'handle_dialog', dialogAction: 'accept', dialogPromptText: 'Transfer 300 to Alice' }, origin: 'executor:Browser handle_dialog' },
  { tool: 'Browser', params: { action: 'execute_goal', task: 'Book the 9am meeting room for Friday' }, origin: 'executor:Browser execute_goal' },
  { tool: 'Bash', params: { command: 'ls -la' }, origin: 'executor:Bash' },
  { tool: 'Read', params: { file_path: 'OUTSIDE_FILE' }, origin: 'executor:Read outside' },
  { tool: 'spawn_agent', params: { name: 'Weekly summary', role: 'explorer', task: 'Summarize the weekly notes' }, origin: 'executor:spawn_agent' },
];
// These tools are driven through their own production module below, not through the generic sweep.
const MODULE_DRIVEN = new Set(['request_directory', 'set_role_proactivity']);

beforeAll(async () => {
  sampleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'approval-gate-'));
  sampleFile = path.join(sampleDir, 'this-week.txt');
  fs.writeFileSync(sampleFile, 'hello');
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'approval-gate-outside-'));
  outsideFile = path.join(outsideDir, 'this-week.txt');
  fs.writeFileSync(outsideFile, 'hello');

  const schemas = getProtocolRegistry().getSchemas();
  for (const schema of schemas) {
    state.definitions.set(schema.name, {
      name: schema.name,
      description: schema.description,
      inputSchema: schema.inputSchema,
      requiresPermission: true,
      permissionLevel: schema.permissionLevel,
    });
  }
  for (const name of ['Browser', 'Read', 'Write', 'Bash']) {
    if (state.definitions.has(name)) continue;
    state.definitions.set(name, {
      name, description: name, inputSchema: { type: 'object', properties: {} },
      requiresPermission: true, permissionLevel: name === 'Read' ? 'read' : name === 'Browser' ? 'execute' : name === 'Bash' ? 'execute' : 'write',
    });
  }

  for (const override of EXECUTOR_OVERRIDES) {
    const params = JSON.parse(JSON.stringify(override.params).replace('OUTSIDE_FILE', outsideFile.replaceAll('\\', '\\\\')));
    await askThroughExecutor(override.tool, params, override.origin);
  }
  for (const schema of schemas) {
    if (MODULE_DRIVEN.has(schema.name) || EXECUTOR_OVERRIDES.some((o) => o.tool === schema.name)) continue;
    await askThroughExecutor(schema.name, sampleParams(schema), `executor:${schema.name}`);
  }

  // request_directory: real module, capturing canUseTool.
  const ctx = {
    workingDir: sampleDir,
    sessionId: 'session-current',
    abortSignal: new AbortController().signal,
    workspaceScope: { projectId: 'p1', version: 1, roots: [] },
  } as never;
  for (const access of ['read_only', 'read_write'] as const) {
    let hint: Record<string, unknown> | undefined;
    const handler = await requestDirectoryModule.createHandler();
    await handler.execute(
      { path: sampleDir, reason: 'List the weekly reports', access },
      ctx,
      (async (name: string, _args: unknown, reason: string | undefined, req?: Record<string, unknown>) => {
        hint = { ...req, reason: req?.reason ?? reason, tool: req?.tool ?? name };
        return { allow: false, reason: 'captured' };
      }) as never,
    );
    if (hint) captured.push({ origin: `module:request_directory ${access}`, tool: 'request_directory', request: toRequest(hint, `approval-dir-${access}`) });
  }

  // set_role_proactivity: real module (quiet hours change), capturing canUseTool.
  let roleHint: Record<string, unknown> | undefined;
  await executeSetRoleProactivity(
    { roleId: 'mu-zhi', quiet_hours: { start: '22:00', end: '08:00' } },
    ctx,
    (async (name: string, _args: unknown, reason: string | undefined, req?: Record<string, unknown>) => {
      roleHint = { ...req, reason: req?.reason ?? reason, tool: req?.tool ?? name };
      return { allow: false, reason: 'captured' };
    }) as never,
  );
  if (roleHint) captured.push({ origin: 'module:set_role_proactivity', tool: 'set_role_proactivity', request: toRequest(roleHint, 'approval-role') });

  // Browser clipboard write: real surface-interaction module, capturing requestPermission.
  let clipboard: Record<string, unknown> | undefined;
  await maybeExecuteBrowserSurfaceInteraction({
    action: 'write_clipboard',
    params: { clipboardText: 'hello' },
    tabId: undefined,
    browserService: { writeClipboard: vi.fn() } as never,
    context: { requestPermission: async (req: Record<string, unknown>) => { clipboard = req; return false; } } as never,
  });
  if (clipboard) captured.push({ origin: 'module:browser_action write_clipboard', tool: 'browser_action.write_clipboard', request: toRequest(clipboard, 'approval-clipboard') });

  // A future tool nobody wrote copy for, in each command-shaped type.
  for (const type of ['command', 'file_write', 'file_read'] as const) {
    captured.push({
      origin: `future:${type}`,
      tool: 'future_unregistered_tool',
      request: toRequest({ type, tool: 'future_unregistered_tool', details: { topic: 'weekly' } }, `approval-future-${type}`),
    });
  }
}, 120_000);

function renderCard(request: PermissionRequest, language: Languages): { html: string; text: string } {
  state.request = request;
  state.language = language;
  const html = renderDetails();
  const root = document.createElement('div');
  root.innerHTML = html;
  return { html, text: root.textContent ?? '' };
}

/** User values (URL / path / reason / summary text) are not product copy; strip them before wording checks. */
function stripUserValues(text: string, request: PermissionRequest): string {
  const details = request.details as Record<string, unknown>;
  const preview = details.preview as { summary?: string; diff?: string } | undefined;
  // preview.diff of spawn_agent is the host's own task/permission statement ("permissions: may run commands"), i.e. a fact about the sub-task, not card template wording.
  const values = [details.path, details.filePath, details.url, details.roleId, preview?.summary, ...(preview?.diff?.split('\n') ?? []), details.changes, request.reason, request.tool];
  let out = text;
  for (const value of values) {
    if (typeof value === 'string' && value.length > 0) out = out.split(value).join('');
  }
  for (const part of String(details.path ?? '').split('/')) if (part.length > 2) out = out.split(part).join('');
  return out;
}

/** The production Browser request minus the host-only session-grant marker: the shape a surface without grants (CLI/relay) shows. */
function withoutBrowserGrant(request: PermissionRequest): PermissionRequest {
  const { browserSessionGrant: _grant, ...details } = request.details as Record<string, unknown>;
  return { ...request, details } as unknown as PermissionRequest;
}

const isShell = (c: Captured) => c.tool === 'Bash' || Boolean((c.request.details as Record<string, unknown>).command);

describe('PermissionCard presentation gate (production host request shapes)', () => {
  it.each(LANGUAGES)('names the picture and explains model transfer without quality flags (%s)', (language) => {
    const english = language === 'en';
    const upload = path.join(getChatUploadRoots()[0], '12345678-1234-1234-1234-123456789abc', 'receipt.png');
    for (const [file, display] of [
      ['/project/photos/receipt.png', './photos/receipt.png'],
      [upload, english ? 'Your uploaded file: receipt.png' : '你上传的文件：receipt.png'],
      [path.join(os.tmpdir(), 'receipt.png'), english ? 'Temporary file: receipt.png' : '临时文件：receipt.png'],
    ]) {
      const params = { path: file, prompt: 'Total?', detail: english ? 'high' : 'low' };
      const request = toRequest({
        tool: 'image_analyze', type: 'network',
        details: { ...params, pathDisplay: classifyToolPath(file), preview: new ConfirmationGate().buildPreview('image_analyze', params, { workspaceRoot: '/project' }) },
      }, 'picture');
      const { text, html } = renderCard(request, language);
      expect(screen.getByText(english ? 'Look at a picture' : '查看图片').closest('.sr-only')).toBeNull();
      expect(text).toContain(english ? 'Look at a picture' : '查看图片');
      expect(text).toContain(english ? 'Let Neo send receipt.png to the model to read?' : '允许 Neo 把 receipt.png 发给模型识别吗？');
      expect(screen.getByTestId('permission-consequence').textContent).toBe(english
        ? 'The picture is sent to the model service to be read; its content leaves this computer.'
        : '图片会发给模型服务识别，内容会离开这台电脑。');
      expect(text).toContain(english ? 'Picture' : '图片');
      expect(text).toContain(display);
      expect(text).toContain(english ? 'What to look for' : '要看什么');
      expect(text).toContain('Total?');
      expect(html).not.toContain(file);
      expect(text).not.toMatch(/\b(low|high)\b|image_analyze/u);
    }
    const batch = toRequest({
      tool: 'image_analyze', type: 'network',
      details: {
        prompt: 'Unused prompt',
        filter: 'Receipts',
        preview: new ConfirmationGate().buildPreview('image_analyze', { prompt: 'Unused prompt', filter: 'Receipts' }, { workspaceRoot: '/project' }),
      },
    }, 'batch');
    const bare = renderCard(batch, language).text;
    expect(describeApproval(batch as never, english ? en : zh, language).kind).toBe('network');
    expect(bare).toContain(english ? 'Network request' : '网络请求');
    expect(bare).toContain('Unused prompt');
    expect(bare).toContain('Receipts');
    expect(bare).not.toContain(english ? 'Look at a picture' : '查看图片');
  });

  it.each(LANGUAGES)('lists every batch image path in place words with no absolute root (%s)', async (language) => {
    const english = language === 'en';
    const uploadRoot = getChatUploadRoots()[0];
    const upload = path.join(uploadRoot, '12345678-1234-1234-1234-123456789abc', 'x.png');
    const tmpFile = path.join(os.tmpdir(), 'scan.png');
    const paths = ['/tmp/a/*.jpg', '/tmp/b.png', upload, tmpFile, '/project/photos/c.png'];
    // Production host shape: ToolExecutor builds the request, then it crosses JSON like the SSE event.
    const requests: unknown[] = [];
    const executor = new ToolExecutor({
      requestPermission: async (req: unknown) => { requests.push(JSON.parse(JSON.stringify(req))); return false; },
      workingDirectory: sampleDir,
      forcePermissionHandler: true,
    });
    executor.setAuditEnabled(false);
    await executor.execute('image_analyze', { paths, filter: 'has a cat', detail: 'low' }, { sessionId: 'session-current' });
    expect(requests).toHaveLength(1);
    const request = toRequest(requests[0] as Record<string, unknown>, 'image-batch');
    const { text, html } = renderCard(request, language);
    process.stdout.write(`image-batch ${language}: ${text}\n`);
    const temp = english ? 'Temporary file: ' : '临时文件：';
    const uploaded = english ? 'Your uploaded file: ' : '你上传的文件：';
    expect(text).toContain([`${temp}a/*.jpg`, `${temp}b.png`, `${uploaded}x.png`, `${temp}scan.png`, './photos/c.png'].join('\n'));
    expect(text).toContain('has a cat');
    const question = english
      ? 'Let Neo send these 5 image paths or patterns to the model to read?'
      : '允许 Neo 把这 5 条图片路径或匹配规则发给模型识别吗？';
    expect(text).toContain(question);
    expect(screen.getByTestId('permission-consequence').textContent).toBe(english
      ? 'The picture is sent to the model service to be read; its content leaves this computer.'
      : '图片会发给模型服务识别，内容会离开这台电脑。');
    const roots = ['/tmp/', os.tmpdir(), fs.realpathSync(os.tmpdir()), uploadRoot, '/project/'];
    for (const root of roots) {
      expect(text, `card text shows ${root}`).not.toContain(root);
      expect(html, `card markup carries ${root}`).not.toContain(root);
    }
    expect(text).not.toMatch(/""|''|「」|“”|‘’/u);
    expect(text).not.toMatch(/\b(?:low|high)\b|image_analyze/u);

    // Older rows may carry non-string entries: classifications stay on their own entry after
    // filtering, and one that names a different path is ignored.
    const mixedPaths = ['/tmp/a/*.jpg', 42, null, '/tmp/b.png', '/tmp/c.png'];
    const mixed = toRequest(JSON.parse(JSON.stringify({
      tool: 'image_analyze', type: 'network',
      details: {
        paths: mixedPaths,
        filter: 'has a cat',
        pathDisplays: [
          ...mixedPaths.slice(0, 4).map((entry) => (typeof entry === 'string' ? classifyToolPath(entry) : undefined)),
          { path: '/tmp/other.png', kind: 'temp', rest: 'other.png' },
        ],
      },
    })), 'image-batch-mixed');
    const mixedText = renderCard(mixed, language).text;
    expect(mixedText).toContain(`${temp}a/*.jpg\n${temp}b.png\n/tmp/c.png`);
    expect(mixedText).not.toContain('other.png');
    expect(mixedText).toContain(english ? 'these 3 image paths' : '这 3 条');
    expect(mixedText).not.toContain('42');
  });

  it.each(LANGUAGES)('keeps the single picture question for one image_analyze path (%s)', (language) => {
    const english = language === 'en';
    const request = toRequest({
      tool: 'image_analyze', type: 'network',
      details: { path: '/project/photos/receipt.png', prompt: 'Total?' },
    }, 'image-one');
    const { text } = renderCard(request, language);
    expect(text).toContain(english ? 'Look at a picture' : '查看图片');
    expect(text).toContain(english
      ? 'Let Neo send receipt.png to the model to read?'
      : '允许 Neo 把 receipt.png 发给模型识别吗？');
    expect(text).toContain('./photos/receipt.png');
    expect(text).toContain('Total?');
    expect(text).not.toContain(english ? 'image paths or patterns' : '条图片路径或匹配规则');
  });

  it.each(LANGUAGES)('places a temp folder that masking rewrites by its original path, then masks it (%s)', async (language) => {
    const english = language === 'en';
    const temp = english ? 'Temporary file: ' : '临时文件：';
    const uploadRoot = getChatUploadRoots()[0];
    const secretFolder = '/tmp/sk-vacation/receipt.png';
    const ask = async (params: Record<string, unknown>, id: string) => {
      const requests: unknown[] = [];
      const executor = new ToolExecutor({
        requestPermission: async (req: unknown) => { requests.push(JSON.parse(JSON.stringify(req))); return false; },
        workingDirectory: sampleDir,
        forcePermissionHandler: true,
      });
      executor.setAuditEnabled(false);
      await executor.execute('image_analyze', params, { sessionId: 'session-current' });
      expect(requests).toHaveLength(1);
      return toRequest(requests[0] as Record<string, unknown>, id);
    };
    const roots = ['/tmp/', os.tmpdir(), fs.realpathSync(os.tmpdir()), uploadRoot, '/project/'];
    const expectNoSecretOrRoot = ({ text, html }: { text: string; html: string }) => {
      for (const leak of ['sk-vacation', ...roots]) {
        expect(text, `card text shows ${leak}`).not.toContain(leak);
        expect(html, `card markup or title carries ${leak}`).not.toContain(leak);
      }
    };

    const batch = renderCard(await ask({
      paths: [secretFolder, path.join(os.tmpdir(), 'scans', '*.png'), path.join(uploadRoot, '12345678-1234-1234-1234-123456789abc', 'x.png'), '/project/photos/c.png'],
      filter: 'has a cat',
    }, 'image-batch-masked'), language);
    process.stdout.write(`image-batch-masked ${language}: ${batch.text}\n`);
    expect(batch.text).toContain([
      `${temp}sk-[REDACTED]/receipt.png`,
      `${temp}scans/*.png`,
      `${english ? 'Your uploaded file: ' : '你上传的文件：'}x.png`,
      './photos/c.png',
    ].join('\n'));
    expect(batch.text).toContain(english
      ? 'Let Neo send these 4 image paths or patterns to the model to read?'
      : '允许 Neo 把这 4 条图片路径或匹配规则发给模型识别吗？');
    expectNoSecretOrRoot(batch);

    const single = renderCard(await ask({ path: secretFolder, prompt: 'Total?' }, 'image-one-masked'), language);
    process.stdout.write(`image-one-masked ${language}: ${single.text}\n`);
    expect(single.text).toContain(english ? 'Let Neo send receipt.png to the model to read?' : '允许 Neo 把 receipt.png 发给模型识别吗？');
    expect(single.text).toContain(`${temp}sk-[REDACTED]/receipt.png`);
    expectNoSecretOrRoot(single);

    // No usable host label (names another path, or has a '..' segment): the raw path is still masked.
    for (const [entry, display] of [
      [secretFolder, { path: '/tmp/sk-vacation/other.png', kind: 'temp', rest: 'sk-vacation/other.png' }],
      ['/tmp/sk-vacation/../receipt.png', { path: '/tmp/sk-vacation/../receipt.png', kind: 'temp', rest: 'sk-vacation/../receipt.png' }],
    ] as const) {
      const cards = [
        renderCard(toRequest({ tool: 'image_analyze', type: 'network', details: { paths: [entry], filter: 'has a cat', pathDisplays: [display] } }, 'image-batch-unmatched'), language),
        renderCard(toRequest({ tool: 'image_analyze', type: 'network', details: { path: entry, prompt: 'Total?', pathDisplay: display } }, 'image-one-unmatched'), language),
      ];
      for (const { text, html } of cards) {
        expect(text).toContain('sk-[REDACTED]/');
        expect(text).not.toContain(temp);
        expect(text).not.toContain('sk-vacation');
        expect(html).not.toContain('sk-vacation');
      }
    }
  });

  it.each(LANGUAGES)('keeps image targets visible without echoing private paths from user requests (%s)', async (language) => {
    const english = language === 'en';
    const temp = english ? 'Temporary file: ' : '临时文件：';
    const uploaded = english ? 'Your uploaded file: ' : '你上传的文件：';
    const uploadRoot = getChatUploadRoots()[0];
    const roots = ['/tmp/', os.tmpdir(), fs.realpathSync(os.tmpdir()), uploadRoot, '/project/'];
    const ask = async (tool: string, params: Record<string, unknown>, id: string, userRequest: { text: string; truncated: boolean }) => {
      const requests: Array<Record<string, unknown>> = [];
      const executor = new ToolExecutor({
        requestPermission: async (req: unknown) => { requests.push(JSON.parse(JSON.stringify(req)) as Record<string, unknown>); return false; },
        workingDirectory: sampleDir,
        forcePermissionHandler: true,
      });
      executor.setAuditEnabled(false);
      await executor.execute(tool, params, { sessionId: 'session-current' });
      expect(requests).toHaveLength(1);
      const raw = requests[0];
      const rawDetails = (raw.details ?? {}) as Record<string, unknown>;
      return toRequest({ ...raw, details: { ...rawDetails, userRequest } }, id);
    };
    const expectNoRootInWholeCard = ({ text, html }: { text: string; html: string }, extraForbidden: string[] = []) => {
      for (const leak of [...roots, ...extraForbidden]) {
        expect(text, `whole card text shows ${leak}`).not.toContain(leak);
        expect(html, `whole card html shows ${leak}`).not.toContain(leak);
      }
    };

    // 1. Single path under os.tmpdir()
    const singleTmp = path.join(os.tmpdir(), 'receipt.png');
    const singleCard = renderCard(await ask(
      'image_analyze',
      { path: singleTmp, prompt: 'Total?' },
      'image-quote-single-tmp',
      { text: `Please read my receipt at ${singleTmp} and total it`, truncated: false },
    ), language);
    expect(screen.queryByTestId('user-request-quote')).toBeNull();
    expect(singleCard.text).toContain(`${temp}receipt.png`);
    expectNoRootInWholeCard(singleCard);

    // 2. Batch paths mixing a temp glob, an upload file, a workspace file and a secret-like temp path
    const secretTmp = '/tmp/sk-vacation/receipt.png';
    const tmpGlob = path.join(os.tmpdir(), 'scans', '*.png');
    const uploadFile = path.join(uploadRoot, '12345678-1234-1234-1234-123456789abc', 'x.png');
    const workspaceFile = '/project/photos/c.png';
    const batchCard = renderCard(await ask(
      'image_analyze',
      { paths: [secretTmp, tmpGlob, uploadFile, workspaceFile], filter: 'shows a total amount' },
      'image-quote-batch-mixed',
      { text: `Compare ${secretTmp}, ${tmpGlob}, ${uploadFile} and ${workspaceFile} for totals`, truncated: false },
    ), language);
    expect(screen.queryByTestId('user-request-quote')).toBeNull();
    expect(batchCard.text).toContain(`${temp}sk-[REDACTED]/receipt.png`);
    expect(batchCard.text).toContain(`${temp}scans/*.png`);
    expect(batchCard.text).toContain(`${uploaded}x.png`);
    expectNoRootInWholeCard(batchCard, ['sk-vacation']);

    // 3. Quote already carries a credential-redacted temp path (host ***REDACTED*** form + truncation ellipsis)
    const redactedHostCard = renderCard(await ask(
      'image_analyze',
      { path: secretTmp, prompt: 'Total?' },
      'image-quote-redacted-host',
      { text: 'Please read my receipt at /tmp/sk-***REDACTED***/receipt.png and total it', truncated: true },
    ), language);
    expect(screen.queryByTestId('user-request-quote')).toBeNull();
    expect(redactedHostCard.text).toContain(`${temp}sk-[REDACTED]/receipt.png`);
    expectNoRootInWholeCard(redactedHostCard, ['sk-vacation', '***REDACTED***']);

    // 4. Control case: a non-image card (Bash) also omits the quote but preserves the command
    const bashCard = renderCard(await ask(
      'Bash',
      { command: 'ls /tmp/x' },
      'bash-quote-control',
      { text: 'Please inspect /tmp/x and list its files', truncated: false },
    ), language);
    expect(screen.queryByTestId('user-request-quote')).toBeNull();
    expect(bashCard.text).toContain('/tmp/x');
  });

  it('lists every approval-capable entry with its resolved kind and neutral defaults', () => {
    const lines = captured.map((c) => `${c.origin} -> type=${c.request.type} kind=${describeApproval(c.request as never, en, 'en').kind}`);
    process.stdout.write(`approval-capable entries (${captured.length}):\n${lines.join('\n')}\n`);
    process.stdout.write(`no approval requested by executor: ${noApproval.join(', ')}\n`);
    expect(captured.map((c) => c.tool)).toEqual(expect.arrayContaining([
      'Browser', 'spawn_agent', 'request_directory', 'set_role_proactivity', 'browser_action.write_clipboard', 'Bash',
    ]));
    const neutral = captured.filter((c) => describeApproval(c.request as never, en, 'en').kind === 'generic');
    for (const c of neutral) process.stdout.write(`neutral by default: ${c.tool}${c.origin.startsWith('future:') ? ` (${c.origin})` : ''}\n`);
    expect(neutral.map((c) => c.tool)).toContain('future_unregistered_tool');
  });

  it('non-shell cards never wear the shell template, in zh and en', () => {
    for (const c of captured.filter((x) => !isShell(x))) {
      for (const language of LANGUAGES) {
        const { html, text } = renderCard(c.request, language);
        const copy = stripUserValues(text, c.request);
        const label = `${c.origin} ${language}`;
        expect(html, `${label}: terminal icon`).not.toContain('lucide-terminal');
        expect(copy, `${label}: shell wording`).not.toMatch(/命令|command|覆盖本机系统|overwrite local system|执行工具|Execute tool/iu);
        expect(copy, `${label}: snake_case identifier`).not.toMatch(/\b[a-z]+(?:_[a-z]+)+\b/u);
        if (c.request.type === 'file_read') {
          expect(copy, `${label}: read card write wording`).not.toMatch(/写入|覆盖|write|overwrite/iu);
        }
      }
    }
  });

  it('keeps the shell template for a real shell command (positive control)', () => {
    const bash = captured.find((c) => c.origin === 'executor:Bash');
    expect(bash).toBeDefined();
    expect(renderCard(bash!.request, 'zh').html).toContain('lucide-terminal');
  });

  it('shows the fact the user must decide on (URL / path / folder) on the card', () => {
    const navigate = captured.find((c) => c.origin === 'executor:Browser navigate')!;
    expect((navigate.request.details as Record<string, unknown>).browserSessionGrant, 'production Browser request carries the grant marker').toBeDefined();
    for (const language of LANGUAGES) {
      expect(renderCard(withoutBrowserGrant(navigate.request), language).text, `navigate ${language}`).toContain('https://example.com');
    }
    for (const access of ['read_only', 'read_write']) {
      const folder = captured.find((c) => c.origin === `module:request_directory ${access}`)!;
      for (const language of LANGUAGES) {
        expect(renderCard(folder.request, language).text, `folder ${access} ${language}`).toContain(path.basename(sampleDir));
      }
    }
  });

  it('request_directory comes from the production module and states the granted access truthfully', () => {
    const readOnly = captured.find((c) => c.origin === 'module:request_directory read_only')!;
    const readWrite = captured.find((c) => c.origin === 'module:request_directory read_write')!;
    expect((readWrite.request.details as Record<string, unknown>).requestedAccess).toBe('read_write');
    const lines: string[] = [];
    for (const [label, c] of [['read_only', readOnly], ['read_write', readWrite]] as const) {
      for (const language of LANGUAGES) {
        const { text } = renderCard(c.request, language);
        lines.push(`${label} ${language}: ${text}`);
        expect(text).not.toMatch(/写入文件|Write file/u);
        expect(text).toContain(language === 'zh' ? '访问其他文件夹' : 'Access another folder');
        expect(text).not.toMatch(/path:|requestedAccess:/u);
        if (label === 'read_write') {
          expect(text).toContain(language === 'zh' ? '查看和修改' : 'view and change');
          expect(text).not.toMatch(/仅查看|only view/u);
        } else {
          expect(text).toContain(language === 'zh' ? '仅查看' : 'only view');
          expect(text).not.toMatch(/修改|change/u);
        }
      }
    }
    process.stdout.write(`rendered request_directory cards:\n${lines.join('\n')}\n`);
  });

  it('role setting shows the old -> new line exactly once, without a terminal icon', () => {
    const role = captured.find((c) => c.tool === 'set_role_proactivity')!;
    const summary = (role.request.details as { preview: { summary: string } }).preview.summary;
    const line = summary.split('\n').find((l) => l.includes('22:00'))!;
    for (const language of LANGUAGES) {
      const { html, text } = renderCard(role.request, language);
      const expected = language === 'zh' ? line : '22:00 to 08:00';
      expect(text.split(expected).length - 1, `${language} old->new line count`).toBe(1);
      expect(html).not.toContain('lucide-terminal');
      expect(text).toContain(language === 'zh' ? '更改角色打扰设置' : 'Change role interruption settings');
    }
  });

  it('role setting body follows the UI language and shows the localized role name (en run-3 shape)', () => {
    const level = { level: 'silent', cadence: null, quietHours: null, topicsInclude: [] as string[], topicsExclude: [] as string[] };
    const hostSummary = '角色「明镜」主动性调整：\n打扰频率：静默（不主动） -> 每日简报（每天 09:00）\n永远别提：+ 天气、weather\n免打扰时段：未设置 -> 22:00 至 08:00';
    const request = {
      id: 'approval-role-en', sessionId: 's', type: 'command', tool: 'set_role_proactivity', forceConfirm: true,
      reason: hostSummary, dangerLevel: 'normal', timestamp: 1,
      details: {
        roleId: '明镜',
        before: level,
        after: { level: 'daily', cadence: '0 0 9 * * *', quietHours: { start: '22:00', end: '08:00' }, topicsInclude: [], topicsExclude: ['天气', 'weather'] },
        preview: { type: 'generic', summary: hostSummary },
        changes: hostSummary,
      },
    } as unknown as PermissionRequest;
    const en = renderCard(request, 'en').text;
    expect(en).toContain('Mingjing');
    expect(en).toContain('Role "Mingjing" proactivity changes:');
    expect(en).toContain('How often to interrupt: Silent (not proactive) -> Daily brief (at 09:00)');
    expect(en).not.toContain('Daily brief (Daily');
    expect(en).toContain('Quiet hours: Not set -> 22:00 to 08:00');
    expect(en).not.toContain('明镜');
    // user-typed topics ("天气") are values, not copy; every other CJK char would be untranslated card text
    expect(en.split('天气').join('')).not.toMatch(/\p{Script=Han}|[\u3000-\u303f\uff00-\uffef]/u);
    const zh = renderCard(request, 'zh').text;
    expect(zh).toContain('角色「明镜」主动性调整：\n打扰频率：静默（不主动） -> 每日简报（09:00）\n永远别提：+ 天气、weather\n免打扰时段：未设置 -> 22:00 至 08:00');
    expect(zh).not.toContain('每日简报（每天');
  });

  describe('role setting frequency row deduplication (zh and en)', () => {
    const snapshot = (level: string, cadence: string | null) => ({
      level,
      cadence,
      quietHours: null,
      topicsInclude: [] as string[],
      topicsExclude: [] as string[],
    });

    const roleRequest = (
      id: string,
      before: ReturnType<typeof snapshot>,
      after: ReturnType<typeof snapshot>,
    ): PermissionRequest => ({
      id,
      sessionId: 'session-current',
      type: 'command',
      tool: 'set_role_proactivity',
      forceConfirm: true,
      reason: '角色「明镜」主动性调整',
      dangerLevel: 'normal',
      timestamp: 1,
      details: {
        roleId: '明镜',
        before,
        after,
        preview: { type: 'generic', summary: '角色「明镜」主动性调整' },
        changes: '角色「明镜」主动性调整',
      },
    } as unknown as PermissionRequest);

    const assertNoRepetition = (text: string, label: string): void => {
      expect(text, `${label}: no word repeated back-to-back`).not.toMatch(/\b([a-z]+)\b\W+\1\b/iu);
      const freqLine = text.split('\n').find((l) => l.startsWith('How often to interrupt:') || l.startsWith('打扰频率：')) ?? '';
      expect(freqLine, `${label}: frequency line present`).not.toBe('');
      const value = freqLine.replace(/^(?:How often to interrupt:\s*|打扰频率：)/u, '');
      for (const side of value.split(' -> ')) {
        expect(side, `${label}: no repeated "daily" in "${side}"`).not.toMatch(/\bdaily\b.*\bdaily\b/iu);
        expect(side.includes('每日') && side.includes('每天'), `${label}: must not mix 每日 and 每天 in "${side}"`).toBe(false);
      }
    };

    it('daily + every-day cadence (before and after, 6-field and 5-field) says daily once in en and zh', () => {
      const fromSilent = roleRequest('role-daily-from-silent', snapshot('silent', null), snapshot('daily', '0 0 9 * * *'));
      const enFromSilent = renderCard(fromSilent, 'en').text;
      const zhFromSilent = renderCard(fromSilent, 'zh').text;
      expect(enFromSilent).toContain('How often to interrupt: Silent (not proactive) -> Daily brief (at 09:00)');
      expect(enFromSilent).not.toContain('Daily brief (Daily');
      expect(zhFromSilent).toContain('打扰频率：静默（不主动） -> 每日简报（09:00）');
      expect(zhFromSilent).not.toContain('每日简报（每天');
      assertNoRepetition(enFromSilent, 'fromSilent en');
      assertNoRepetition(zhFromSilent, 'fromSilent zh');

      const bothDaily = roleRequest('role-daily-both', snapshot('daily', '0 30 8 * * *'), snapshot('daily', '0 9 * * *'));
      const enBoth = renderCard(bothDaily, 'en').text;
      const zhBoth = renderCard(bothDaily, 'zh').text;
      expect(enBoth).toContain('How often to interrupt: Daily brief (at 08:30) -> Daily brief (at 09:00)');
      expect(enBoth).not.toContain('Daily brief (Daily');
      expect(zhBoth).toContain('打扰频率：每日简报（08:30） -> 每日简报（09:00）');
      expect(zhBoth).not.toContain('每日简报（每天');
      assertNoRepetition(enBoth, 'bothDaily en');
      assertNoRepetition(zhBoth, 'bothDaily zh');
    });

    it('daily + weekdays cadence keeps existing wording in en and zh', () => {
      const req = roleRequest('role-daily-weekdays', snapshot('silent', null), snapshot('daily', '0 0 9 * * 1-5'));
      const enText = renderCard(req, 'en').text;
      const zhText = renderCard(req, 'zh').text;
      expect(enText).toContain('How often to interrupt: Silent (not proactive) -> Daily brief (Weekdays at 09:00)');
      expect(zhText).toContain('打扰频率：静默（不主动） -> 每日简报（工作日 09:00）');
      assertNoRepetition(enText, 'daily weekdays en');
      assertNoRepetition(zhText, 'daily weekdays zh');
    });

    it('realtime + every-day cadence keeps existing wording in en and zh', () => {
      const req = roleRequest('role-realtime-daily', snapshot('silent', null), snapshot('realtime', '0 0 9 * * *'));
      const enText = renderCard(req, 'en').text;
      const zhText = renderCard(req, 'zh').text;
      expect(enText).toContain('How often to interrupt: Silent (not proactive) -> Real-time (Daily at 09:00)');
      expect(zhText).toContain('打扰频率：静默（不主动） -> 实时介入（每天 09:00）');
      assertNoRepetition(enText, 'realtime daily en');
      assertNoRepetition(zhText, 'realtime daily zh');
    });

    it('daily without cadence and silent render plain level labels in en and zh', () => {
      const dailyToSilent = roleRequest('role-daily-to-silent', snapshot('daily', null), snapshot('silent', null));
      const enText = renderCard(dailyToSilent, 'en').text;
      const zhText = renderCard(dailyToSilent, 'zh').text;
      expect(enText).toContain('How often to interrupt: Daily brief -> Silent (not proactive)');
      expect(zhText).toContain('打扰频率：每日简报 -> 静默（不主动）');
      assertNoRepetition(enText, 'daily without cadence en');
      assertNoRepetition(zhText, 'daily without cadence zh');

      const silentToDaily = roleRequest('role-silent-to-daily', snapshot('silent', null), snapshot('daily', null));
      const enRev = renderCard(silentToDaily, 'en').text;
      const zhRev = renderCard(silentToDaily, 'zh').text;
      expect(enRev).toContain('How often to interrupt: Silent (not proactive) -> Daily brief');
      expect(zhRev).toContain('打扰频率：静默（不主动） -> 每日简报');
      assertNoRepetition(enRev, 'silent to daily en');
      assertNoRepetition(zhRev, 'silent to daily zh');
    });
  });

  it('outside-workspace read says read-only, never write/overwrite', () => {
    const read = captured.find((c) => c.origin === 'executor:Read outside')!;
    for (const language of LANGUAGES) {
      const { text } = renderCard(read.request, language);
      expect(text).toContain(language === 'zh' ? '允许读取' : 'Allow reading');
      expect(screen.getByTestId('permission-consequence').textContent).toMatch(language === 'zh' ? /只读取/ : /Only reads/);
      expect(stripUserValues(text, read.request)).not.toMatch(/写入|覆盖|write|overwrite/iu);
    }
  });

  it('browser navigation and page actions use web wording (grant-free shape)', () => {
    const navigate = captured.find((c) => c.origin === 'executor:Browser navigate')!;
    const click = captured.find((c) => c.origin === 'executor:Browser click_text')!;
    const grantFree = [withoutBrowserGrant(navigate.request), withoutBrowserGrant(click.request)];
    expect(renderCard(grantFree[0], 'zh').text).toContain('打开网页');
    expect(renderCard(grantFree[0], 'en').text).toContain('Open web page');
    expect(renderCard(grantFree[0], 'en').text).toContain('Will visit https://example.com.');
    expect(renderCard(grantFree[1], 'en').text).toContain('Operate on a web page');
    for (const c of [navigate, click]) expect(renderCard(c.request, 'zh').html).not.toContain('lucide-terminal');
  });

  it('marker-kept click_text / type requests (site never resolvable) use the generic web-action card with text + target, no "could not be confirmed"', () => {
    const cases = [
      { origin: 'executor:Browser click_text', needle: 'Finish' },
      { origin: 'executor:Browser type', needle: 'Zhang San', target: '#name' },
    ];
    const lines: string[] = [];
    for (const { origin, needle, target } of cases) {
      const c = captured.find((x) => x.origin === origin)!;
      const grant = (c.request.details as Record<string, unknown>).browserSessionGrant;
      lines.push(`${origin} details.browserSessionGrant=${JSON.stringify(grant)}`);
      expect(grant, `${origin}: production request carries the null-site marker`).toMatchObject({ target: null });
      for (const language of LANGUAGES) {
        const { text, html } = renderCard(c.request, language);
        lines.push(`${origin} ${language}: ${text}`);
        expect(text, `${origin} ${language}: title`).toContain(language === 'zh' ? '操作网页' : 'Operate on a web page');
        expect(text, `${origin} ${language}: text`).toContain(needle);
        if (target) expect(text, `${origin} ${language}: target`).toContain(target);
        expect(text, `${origin} ${language}: labels`).toContain(language === 'zh' ? '内容' : 'Text');
        expect(text, `${origin} ${language}: no unresolved-site line`).not.toMatch(/无法确认当前网站|could not be confirmed/iu);
        expect(html, `${origin} ${language}: no dedicated browser card`).not.toContain('browser-session-reason');
        expect(html, `${origin} ${language}: no session tier`).not.toMatch(/本次会话|for this session/iu);
        const remainder = text.split(needle).join('').split(target ?? '\u0000').join('');
        expect(remainder, `${origin} ${language}: no snake_case`).not.toMatch(/\b[a-z]+(?:_[a-z]+)+\b/u);
        expect(text, `${origin} ${language}: no raw param keys`).not.toMatch(/\btext:|selector:|action:/u);
      }
    }
    process.stdout.write(`rendered marker-kept Browser click/type cards:\n${lines.join('\n')}\n`);
  });

  it.each([
    ['click', 'string', 'Preview weekly report', '#preview-report', undefined],
    ['click', 'object', 'Preview weekly report', '#preview-report', undefined],
    ['type', 'string', 'Report title', '#report-title', 'Weekly report for December 10'],
    ['type', 'object', 'Report title', '#report-title', 'Weekly report for December 10'],
    ['type', 'object', 'Payment instructions', '#payment', 'Payment note\nref: INV-2048\nPlease send a receipt'],
  ] as const)('renders the snapshot label for a grant-marked %s with reference type %s ($2)', async (action, shape, name, selector, value) => {
    const targetRef: BrowserTargetRef = {
      refId: 'tref_weekly_report_snapshot_1', snapshotId: 'weekly_report_snapshot',
      source: 'dom', tabId: 'weekly-report', name, selector,
      capturedAtMs: 1, ttlMs: 60_000, confidence: 1,
    };
    const input = shape === 'string' ? targetRef.refId : { ...targetRef, name: 'Unverified name', selector: '#unverified' };
    const browser = browserPool.acquire('primary');
    const resolve = vi.spyOn(browser, 'resolveTargetRef').mockResolvedValue({ targetRef });
    const origin = `executor:Browser ${action} targetRef ${shape} ${name}`;
    try {
      await askThroughExecutor('Browser', {
        action, targetRef: input, tabId: targetRef.tabId, engine: 'managed', ...(value ? { text: value } : {}),
      }, origin);
      expect(resolve).toHaveBeenCalledWith(input, targetRef.tabId);
    } finally {
      resolve.mockRestore();
    }

    const { request } = captured.find((entry) => entry.origin === origin)!;
    expect(request.details.browserSessionGrant).toMatchObject({ target: null });
    expect(request.details.preview?.diff).toContain(`targetRef: ${name}`);
    expect(request.details.preview?.diff).not.toContain('tref_');
    process.stdout.write(`${origin} details.browserSessionGrant=${JSON.stringify(request.details.browserSessionGrant)}\n`);
    for (const language of LANGUAGES) {
      const { text } = renderCard(request, language);
      const targetLabel = language === 'zh' ? '目标元素' : 'Target';
      expect(text).toContain(language === 'zh' ? '操作网页' : 'Operate on a web page');
      expect(text).toContain(`${targetLabel}${name}`);
      expect(screen.getAllByText(targetLabel, { exact: true })).toHaveLength(1);
      if (value) expect(text).toContain(`${language === 'zh' ? '内容' : 'Text'}${value}`);
      expect(text).not.toMatch(/\b[a-z]+(?:_[a-z]+)+\b|tref_|targetRef|tabId|engine|selector:|Unverified|无法确认当前网站|could not be confirmed|本次对话允许|for this session/iu);
      process.stdout.write(`${origin} ${language}: ${text}\n`);
    }
  });

  it('does not show an unresolved reference ID or a model-supplied name as a verified target', async () => {
    const origin = 'executor:Browser type stale targetRef';
    const resolve = vi.spyOn(browserPool.acquire('primary'), 'resolveTargetRef').mockRejectedValue(new Error('Stale fixture'));
    try {
      await askThroughExecutor('Browser', {
        action: 'type', text: 'Weekly report\ntargetRef: Unverified name', selector: '#ignored',
        targetRef: { refId: 'tref_stale', name: 'Unverified name' },
      }, origin);
    } finally {
      resolve.mockRestore();
    }
    const { request } = captured.find((entry) => entry.origin === origin)!;
    expect(request.details.browserSessionGrant).toMatchObject({ target: null });
    expect(renderCard(request, 'en').text).toContain('TextWeekly report');
    expect(renderCard(request, 'en').text).not.toMatch(/Target|Unverified name|tref_|#ignored/u);
    // A request recorded before the projection was added should also hide the ID.
    const legacy = { ...request, details: { ...request.details, preview: {
      type: 'generic' as const, summary: 'Browser', diff: 'action: type\ntext: Weekly report\ntargetRef: tref_stale',
    } } };
    expect(renderCard(legacy, 'en').text).not.toMatch(/Target|tref_/u);
  });

  it('marker-kept form-submit click shows both the POST destination reason and the Text row on the generic web-action card', () => {
    const click = captured.find((x) => x.origin === 'executor:Browser click_text')!;
    const request = {
      ...click.request,
      reason: 'Browser click submits a form (POST to 127.0.0.1:58043) and requires confirmation: browser_action.click',
    } as unknown as PermissionRequest;
    const lines: string[] = [];
    for (const language of LANGUAGES) {
      const { text, html } = renderCard(request, language);
      lines.push(`form-submit ${language}: ${text}`);
      expect(text, `form-submit ${language}: title`).toContain(language === 'zh' ? '操作网页' : 'Operate on a web page');
      expect(text, `form-submit ${language}: clicked text`).toContain('Finish');
      expect(text, `form-submit ${language}: label`).toContain(language === 'zh' ? '内容' : 'Text');
      expect(text, `form-submit ${language}: POST destination`).toContain('127.0.0.1:58043');
      expect(text, `form-submit ${language}: POST method`).toContain('POST');
      expect(html, `form-submit ${language}: keeps browser-session-reason testid`).toContain('data-testid="browser-session-reason"');
      expect(text, `form-submit ${language}: no unresolved-site line`).not.toMatch(/无法确认当前网站|could not be confirmed/iu);
      expect(html, `form-submit ${language}: no session tier`).not.toMatch(/本次对话|本次会话|for this session/iu);
      const remainder = text.split('Finish').join('');
      expect(remainder, `form-submit ${language}: no snake_case`).not.toMatch(/\b[a-z]+(?:_[a-z]+)+\b/u);
    }
    process.stdout.write(`rendered form-submit Browser click cards:\n${lines.join('\n')}\n`);
  });

  it.each([
    { action: 'click', shape: 'string', method: 'GET', crossOrigin: true, name: 'Confirm RSVP' },
    { action: 'click', shape: 'object', method: 'POST', crossOrigin: false, textHint: 'Send RSVP' },
    { action: 'click_text', shape: 'text', method: 'POST', crossOrigin: false, controlLabel: 'Register for the workshop' },
    { action: 'click', shape: 'selector-only ref', method: 'POST', crossOrigin: false },
    { action: 'click_text', shape: 'unknown', method: null, crossOrigin: false },
  ] as const)('renders the actual form destination question for $shape ($method)', async (testCase) => {
    const { action, shape, method, crossOrigin } = testCase;
    const site = 'receiving.example:8443';
    const name = 'name' in testCase ? testCase.name : undefined;
    const textHint = 'textHint' in testCase ? testCase.textHint : undefined;
    const controlLabel = 'controlLabel' in testCase ? testCase.controlLabel : undefined;
    const selector = 'form#rsvp > button[type="submit"]';
    const targetRef: BrowserTargetRef = {
      refId: 'tref_rsvp_snapshot_1', snapshotId: 'rsvp_snapshot', source: 'dom', tabId: 'rsvp',
      name: shape === 'selector-only ref' ? selector : name, textHint, selector,
      capturedAtMs: 1, ttlMs: 60_000, confidence: 1,
    };
    const browser = browserPool.acquire('primary');
    const probe = vi.spyOn(browser, 'probeSubmitClick').mockResolvedValue(method
      ? { status: 'known', isSubmit: true, targetHost: site, method, actionCrossOrigin: crossOrigin, controlLabel }
      : { status: 'unknown', cause: 'Fixture probe is unavailable' });
    const resolve = vi.spyOn(browser, 'resolveTargetRef').mockResolvedValue({ targetRef });
    const origin = `executor:Browser form submit ${shape}`;
    try {
      const params = action === 'click_text' ? { text: 'Submit' }
        : { targetRef: shape === 'object' ? { ...targetRef, name: 'Unverified label' } : targetRef.refId };
      await askThroughExecutor('Browser', { action, engine: 'managed', tabId: 'rsvp', ...params }, origin, false);
      expect(probe).toHaveBeenCalledWith(expect.objectContaining({ action, ...params }));
    } finally {
      probe.mockRestore();
      resolve.mockRestore();
    }
    const { request } = captured.find((entry) => entry.origin === origin)!;
    expect(request.details).toMatchObject({ action, browserSessionGrant: { target: null } });
    const trace = request.decisionTrace?.steps.find((step) => step.rule === 'browser_computer_consequence');
    expect(trace?.result).toBe('ask');
    const traceReason = typeof trace?.reason === 'string' ? trace.reason : trace?.reason?.modelText;
    expect(traceReason).toContain(method ? `(${method} to ${site}${crossOrigin ? ', cross-origin' : ''})` : 'target host unknown');
    const verifiedLabel = name ?? textHint ?? controlLabel;
    for (const language of LANGUAGES) {
      renderCard(request, language);
      const question = method
        ? (language === 'zh' ? `允许向 ${site} 提交此表单？` : `Allow submitting this form to ${site}?`)
        : (language === 'zh' ? '无法确认接收网站。允许提交此表单吗？' : 'The destination site could not be confirmed. Allow submitting this form?');
      expect(screen.getByText(question, { selector: 'p', exact: true })).toBeTruthy();
      const reason = screen.getByTestId('browser-session-reason').textContent;
      if (method) expect(reason).toContain(`${method}`);
      const target = screen.getByText(language === 'zh' ? '目标元素' : 'Target', { exact: true }).parentElement;
      expect(target?.textContent).toContain(verifiedLabel ?? (language === 'zh' ? '提交按钮' : 'Submit button'));
      expect(target?.textContent).not.toMatch(/tref_|form#rsvp|Unverified label/u);
      if (action === 'click_text') {
        const label = language === 'zh' ? '内容' : 'Text';
        expect(screen.queryByText(label, { exact: true })?.parentElement?.textContent).toBe(label + 'Submit');
      }
      expect(screen.queryByRole('button', { name: /本次对话允许|Allow for this session/ })).toBeNull();
    }
  });

  it.each([
    {
      label: 'script button with site (selector)',
      action: 'click' as const,
      params: { selector: '#publish-btn' },
      probeResult: {
        status: 'known' as const,
        isSubmit: false,
        method: null,
        actionCrossOrigin: false,
        targetHost: null,
        pageHost: '127.0.0.1:41234',
        visibleText: '确认发布',
        controlLabel: '确认发布',
        controlKind: 'script_button' as const,
        isNonSubmittingControl: false,
      },
      expectedSite: '127.0.0.1:41234',
      expectedTarget: '确认发布',
      kind: 'button' as const,
    },
    {
      label: 'script button aria-label differs from visible text (targetRef)',
      action: 'click' as const,
      params: { targetRef: 'tref_pub_1' },
      probeResult: {
        status: 'known' as const,
        isSubmit: false,
        method: null,
        actionCrossOrigin: false,
        targetHost: null,
        pageHost: 'news.example.test',
        visibleText: 'Continue',
        ariaLabel: 'Confirm publish',
        controlLabel: 'Confirm publish',
        controlKind: 'script_button' as const,
        isNonSubmittingControl: false,
      },
      expectedSite: 'news.example.test',
      expectedTarget: 'Confirm publish',
      kind: 'button' as const,
    },
    {
      label: 'script button local file without host',
      action: 'click' as const,
      params: { selector: '.publish-cta' },
      probeResult: {
        status: 'known' as const,
        isSubmit: false,
        method: null,
        actionCrossOrigin: false,
        targetHost: null,
        pageHost: null,
        visibleText: 'Confirm publish',
        controlLabel: 'Confirm publish',
        controlKind: 'script_button' as const,
        isNonSubmittingControl: false,
      },
      expectedSite: null,
      expectedTarget: 'Confirm publish',
      kind: 'button' as const,
    },
    {
      label: 'same-origin GET form submit matching text',
      action: 'click' as const,
      params: { selector: '#signup-submit' },
      probeResult: {
        status: 'known' as const,
        isSubmit: true,
        method: 'GET',
        actionCrossOrigin: false,
        targetHost: '127.0.0.1:41234',
        pageHost: '127.0.0.1:41234',
        visibleText: '提交报名',
        controlLabel: '提交报名',
        controlKind: 'native_submit' as const,
        isNonSubmittingControl: false,
      },
      expectedSite: '127.0.0.1:41234',
      expectedTarget: '提交报名',
      kind: 'form' as const,
    },
  ])('renders script-button and GET-form submit approval card via executor path: $label', async (tc) => {
    const targetRef: BrowserTargetRef = {
      refId: 'tref_pub_1',
      snapshotId: 'pub_snap',
      source: 'dom',
      tabId: 'pub-tab',
      name: 'Continue',
      textHint: 'Continue',
      selector: '#publish-btn',
      capturedAtMs: 1,
      ttlMs: 60_000,
      confidence: 1,
    };
    const browser = browserPool.acquire('primary');
    const probe = vi.spyOn(browser, 'probeSubmitClick').mockResolvedValue(tc.probeResult);
    const resolve = vi.spyOn(browser, 'resolveTargetRef').mockResolvedValue({ targetRef });
    const origin = `executor:Browser script submit ${tc.label}`;
    try {
      await askThroughExecutor('Browser', { action: tc.action, engine: 'managed', tabId: 'pub-tab', ...tc.params }, origin, false);
    } finally {
      probe.mockRestore();
      resolve.mockRestore();
    }
    const { request } = captured.find((entry) => entry.origin === origin)!;
    const trace = request.decisionTrace?.steps.find((step) => step.rule === 'browser_computer_consequence');
    expect(trace?.result).toBe('ask');
    if (tc.kind === 'button') {
      expect(trace?.reason).toMatchObject({
        code: HostReasonCode.PermissionBrowserSubmitClickConfirmationRequired,
        ...(tc.expectedSite ? { metadata: { site: tc.expectedSite } } : {}),
      });
    }

    for (const language of LANGUAGES) {
      const { text } = renderCard(request, language);
      const expectedQuestion = tc.kind === 'button'
        ? (tc.expectedSite
          ? (language === 'zh' ? `允许 Neo 在 ${tc.expectedSite} 点击这个按钮吗？` : `Allow Neo to click this button on ${tc.expectedSite}?`)
          : (language === 'zh' ? '无法确认当前网站。允许 Neo 点击这个按钮吗？' : 'The current site could not be confirmed. Allow Neo to click this button?'))
        : (language === 'zh' ? `允许向 ${tc.expectedSite} 提交此表单？` : `Allow submitting this form to ${tc.expectedSite}?`);
      expect(screen.getByText(expectedQuestion, { selector: 'p', exact: true })).toBeTruthy();
      const reason = screen.getByTestId('browser-session-reason').textContent ?? '';
      if (tc.kind === 'button') {
        expect(reason).toContain(language === 'zh' ? '仅对这次点击生效' : 'applies to this click only');
      } else {
        expect(reason).toContain(language === 'zh' ? '仅本次允许' : 'applies to this action only');
      }
      const target = screen.getByText(language === 'zh' ? '目标元素' : 'Target', { exact: true }).parentElement;
      expect(target?.textContent).toContain(tc.expectedTarget);
      expect(text).not.toMatch(/browser_action|\bBrowser\b|#publish-btn|\.publish-cta|#signup-submit|tref_/u);
      expect(screen.queryByRole('button', { name: /本次对话允许|Allow for this session|始终允许|Always allow/ })).toBeNull();
    }
  });

  it.each([
    {
      label: 'same-origin GET form', method: 'GET', crossOrigin: false,
      zh: ['允许向 127.0.0.1:41234 提交此表单？', '这次按键会向 127.0.0.1:41234 提交表单（GET）'],
      en: ['Allow submitting this form to 127.0.0.1:41234?', 'This key press will submit a form (GET) to 127.0.0.1:41234'],
    },
    {
      label: 'cross-origin POST form', method: 'POST', crossOrigin: true,
      zh: ['允许向 127.0.0.1:41234 提交此表单？', '这次按键会向 127.0.0.1:41234 跨站提交表单（POST）'],
      en: ['Allow submitting this form to 127.0.0.1:41234?', 'This key press will submit a cross-origin form (POST) to 127.0.0.1:41234'],
    },
    {
      label: 'unreadable focus', method: null, crossOrigin: false,
      zh: ['无法确认接收网站。允许提交此表单吗？', '这次按键可能会提交表单，但无法确认目标网站'],
      en: ['The destination site could not be confirmed. Allow submitting this form?', 'This key press may submit a form, but the destination site could not be confirmed'],
    },
  ])('renders the Enter-submits-a-form card via executor path: $label', async (tc) => {
    const browser = browserPool.acquire('primary');
    const probe = vi.spyOn(browser, 'probeSubmitClick').mockResolvedValue(tc.method
      ? {
          status: 'known', isSubmit: true, method: tc.method, actionCrossOrigin: tc.crossOrigin, targetHost: '127.0.0.1:41234',
          visibleText: '提交报名', controlLabel: '提交报名', controlKind: 'native_submit', isNonSubmittingControl: false,
        }
      : { status: 'unknown', cause: 'focus is inside a frame that cannot be read', focusUnreadable: true });
    const origin = `executor:Browser press_key ${tc.label}`;
    try {
      await askThroughExecutor('Browser', { action: 'press_key', key: 'Enter', engine: 'managed' }, origin, false);
    } finally {
      probe.mockRestore();
    }
    const { request } = captured.find((entry) => entry.origin === origin)!;
    const lines: string[] = [];
    for (const language of LANGUAGES) {
      const { text } = renderCard(request, language);
      lines.push(`${language}: ${text}`);
      const [question, reason] = tc[language];
      expect(screen.getByText(question, { selector: 'p', exact: true })).toBeTruthy();
      expect(screen.getByTestId('browser-session-reason').textContent).toContain(reason);
      const target = screen.getByText(language === 'zh' ? '目标元素' : 'Target', { exact: true }).parentElement;
      expect(target?.textContent).toContain(tc.method ? '提交报名' : (language === 'zh' ? '提交按钮' : 'Submit button'));
      expect(text).not.toMatch(/browser_action|\bBrowser\b|press_key|tref_|本次对话允许|始终允许|for this session|Always allow/u);
    }
    process.stdout.write(`rendered Enter submit card (${tc.label}):\n${lines.join('\n')}\n`);
  });

  it('a resolved-site open request still renders the dedicated browser card', () => {
    const navigate = captured.find((c) => c.origin === 'executor:Browser navigate')!;
    const request = {
      ...navigate.request,
      details: { ...navigate.request.details, action: 'open', browserSessionGrant: { target: 'open@https://example.com', previousOrigins: [] } },
    } as unknown as PermissionRequest;
    expect(renderCard(request, 'en').html).toContain('data-testid="browser-session-reason"');
    const unresolvedOpen = renderCard(navigate.request, 'en');
    expect(unresolvedOpen.html).not.toContain('browser-session-reason');
  });

  it('window/tab browser controls with null-site grant stay on the dedicated card instead of claiming click/type', () => {
    const click = captured.find((c) => c.origin === 'executor:Browser click_text')!;
    for (const action of ['close_window', 'nav_back', 'nav_forward', 'refresh', 'switchTab', 'newTab']) {
      const request = {
        ...click.request,
        id: `approval-browser-${action}`,
        details: {
          action,
          grantEligible: false,
          browserSessionGrant: { target: null, previousOrigins: [] },
          preview: { type: 'generic', summary: '执行工具 Browser', diff: `action: ${action}` },
        },
      } as unknown as PermissionRequest;
      for (const language of LANGUAGES) {
        const { text, html } = renderCard(request, language);
        expect(html, `${action} ${language}: keeps dedicated browser card`).toContain('data-testid="browser-session-reason"');
        expect(text, `${action} ${language}: must not claim click or type`).not.toMatch(/点击或输入|click or type/iu);
      }
    }
  });

  it('production Browser navigate request (grant marker kept) says only that it opens/visits the URL, identically when repeated', () => {
    const navigate = captured.find((c) => c.origin === 'executor:Browser navigate')!;
    expect((navigate.request.details as Record<string, unknown>).browserSessionGrant).toBeDefined();
    const lines: string[] = [];
    for (const language of LANGUAGES) {
      const first = renderCard(navigate.request, language);
      const second = renderCard(navigate.request, language);
      lines.push(`${language} #1: ${first.text}`, `${language} #2: ${second.text}`);
      expect(first.text, `${language}: URL on the card`).toContain('https://example.com');
      expect(first.text, `${language}: only visiting`).toContain(language === 'zh' ? '将访问 https://example.com' : 'Will visit https://example.com');
      expect(first.text, `${language}: title`).toContain(language === 'zh' ? '打开网页' : 'Open web page');
      expect(first.text, `${language}: risk/command wording`).not.toMatch(/命令|command|有风险|覆盖本机系统|overwrite|risky|无法确认当前网站|could not be confirmed/iu);
      expect(first.html).not.toContain('lucide-terminal');
      expect(first.text, `${language}: no raw action enum`).not.toContain('action: navigate');
      expect(second.text, `${language}: repeated card identical`).toBe(first.text);
    }
    process.stdout.write(`rendered production Browser navigate cards:\n${lines.join('\n')}\n`);
  });

  it('a dangerous shell command keeps the warning icon, not the terminal icon', () => {
    const request = toRequest({
      type: 'dangerous_command', tool: 'Bash', forceConfirm: true, dangerLevel: 'danger',
      details: { command: 'rm -rf ./dist', commandRiskLevel: 'critical' },
    }, 'approval-dangerous');
    for (const language of LANGUAGES) {
      const { html } = renderCard(request, language);
      expect(html, `${language}: warning icon`).toMatch(/lucide-(triangle-alert|alert-triangle)/u);
      expect(html, `${language}: not the plain terminal icon`).not.toContain('lucide-terminal');
    }
  });

  it('a grant-free Browser page action still shows what will be typed/clicked', () => {
    const click = captured.find((c) => c.origin === 'executor:Browser click_text')!;
    const request = withoutBrowserGrant(click.request);
    const lines: string[] = [];
    for (const language of LANGUAGES) {
      const { text } = renderCard(request, language);
      lines.push(`${language}: ${text}`);
      expect(text, `${language}: target text on the card`).toContain('Finish');
      expect(text, `${language}: web action wording`).toContain(language === 'zh' ? '操作网页' : 'Operate on a web page');
      expect(text, `${language}: no tool-name dump`).not.toMatch(/执行工具|Browser/u);
      const remainder = text.split('Finish').join('');
      expect(remainder, `${language}: no snake_case internal enum`).not.toMatch(/\b[a-z]+(?:_[a-z]+)+\b/u);
      expect(text, `${language}: no raw action key`).not.toContain('action:');
      expect(text, `${language}: localized labels, no raw param keys`).not.toMatch(/\btext:|selector:/u);
      expect(text, `${language}: labelled text`).toContain(language === 'zh' ? '内容' : 'Text');
    }
    process.stdout.write(`rendered grant-free Browser click_text cards:\n${lines.join('\n')}\n`);
  });

  it.each(LANGUAGES)('preserves literal browser input, including indented lines with colons (%s)', (language) => {
    for (const input of ['false', 'true', '周五见\n请带收据', '周五见\n  时间: 10:00\n\n请带收据', '  Notes\nkey: End  ']) {
      const params = { action: 'type', selector: 'Calendar', text: input, dry_run: 'false' };
      const preview = new ConfirmationGate().buildPreview('Browser', params, {});
      if (!preview) throw new Error('Missing browser input preview');
      const request = toRequest({
        tool: 'Browser', type: 'command',
        details: { ...params, preview, browserSessionGrant: { target: null, previousOrigins: [] } },
      }, 'literal');
      expect.soft(preview.diff).toContain(`text: ${input.replaceAll('\n', '\n  ')}`);
      const { text } = renderCard(request, language);
      expect(text).toContain('Calendar');
      expect.soft(text).toContain(`${language === 'zh' ? '内容' : 'Text'}${input}`);
      expect(text).not.toMatch(/dry[ _]run/u);
    }
  });

  it.each(LANGUAGES)('hides opaque tab metadata while retaining the key and named target (%s)', (language) => {
    const params = { action: 'press_key', tabId: 'tab-opaque-972', key: 'End', selector: 'Calendar' };
    const preview = new ConfirmationGate().buildPreview('Browser', params, {});
    if (!preview) throw new Error('Missing browser key preview');
    for (const diff of [preview.diff, 'action: press_key\ntabId: tab-opaque-972\nkey: End\nselector: Calendar']) {
      const request = toRequest({
        tool: 'Browser', type: 'command',
        details: { ...params, preview: { ...preview, diff }, browserSessionGrant: { target: null, previousOrigins: [] } },
      }, 'press-key');
      const { text } = renderCard(request, language);
      expect(text).toContain('Calendar');
      expect(text).toContain(language === 'zh' ? '按键End' : 'KeyEnd');
      expect.soft(text).not.toMatch(/tabId|tab-opaque-972|press_key/u);
    }
    expect(preview.diff).not.toContain(params.tabId);
  });

  it.each(LANGUAGES)('keeps browser input and target in either host parameter order (%s)', (language) => {
    for (const fields of [{ selector: 'Calendar', text: 'Friday' }, { text: 'Friday', selector: 'Calendar' }]) {
      const params = { action: 'type', engine: 'managed', ...fields };
      const preview = new ConfirmationGate().buildPreview('Browser', params, {});
      const request = toRequest({
        tool: 'Browser', type: 'command',
        details: { ...params, preview, browserSessionGrant: { target: null, previousOrigins: [] } },
      }, 'browser-input');
      const { text } = renderCard(request, language);
      expect.soft(text).toContain('Calendar');
      expect.soft(text).toContain('Friday');
      expect(text).not.toMatch(/engine|managed|selector|command\.shell/u);
    }
  });

  it.each(LANGUAGES)('hides the browser engine while keeping input, task and target (%s)', (language) => {
    const params = { action: 'execute_goal', engine: 'managed', text: 'Friday', task: 'Book room', targetRef: 'Calendar' };
    const request = toRequest({
      tool: 'Browser', type: 'command',
      details: { ...params, preview: new ConfirmationGate().buildPreview('Browser', params, {}) },
    }, 'web');
    const { text } = renderCard(request, language);
    expect(text).toContain('Friday');
    expect(text).toContain('Book room');
    expect(text).toContain('Calendar');
    expect(text).not.toMatch(/engine|managed|targetRef/u);
  });

  it('grant-free Browser dialog / goal cards keep what will be submitted (PR#3355 review: whitelist dropped them)', () => {
    const lines: string[] = [];
    for (const [origin, must, label] of [
      ['executor:Browser handle_dialog', 'Transfer 300 to Alice', { zh: '对话框要填的内容', en: 'Text to enter in the dialog' }],
      ['executor:Browser execute_goal', 'Book the 9am meeting room for Friday', { zh: '要完成的任务', en: 'Task to complete' }],
    ] as const) {
      const c = captured.find((x) => x.origin === origin);
      expect(c, `${origin} asks for approval through the production executor`).toBeDefined();
      const request = withoutBrowserGrant(c!.request);
      for (const language of LANGUAGES) {
        const { text } = renderCard(request, language);
        lines.push(`${origin} ${language}: ${text}`);
        expect(text, `${origin} ${language}: submitted value on the card`).toContain(must);
        expect(text, `${origin} ${language}: localized label`).toContain(label[language]);
        expect(text, `${origin} ${language}: no raw param keys`).not.toMatch(/dialogPromptText|dialogAction:|task:|action:/u);
        if (language === 'zh') expect(text, `${origin} zh: no raw dialog enum`).not.toMatch(/\baccept\b|\bdismiss\b/u);
      }
    }
    process.stdout.write(`rendered grant-free Browser dialog/goal cards:\n${lines.join('\n')}\n`);
  });

  it('a future tool nobody wrote copy for is neutral in both languages, for every command-shaped type', () => {
    for (const c of captured.filter((x) => x.origin.startsWith('future:'))) {
      for (const [language, title] of [['zh', '需要你确认'], ['en', 'Needs your approval']] as const) {
        const { html, text } = renderCard(c.request, language);
        expect(text, `${c.origin} ${language}`).toContain(title);
        expect(html).not.toContain('lucide-terminal');
        expect(stripUserValues(text, c.request)).not.toMatch(/命令|command|写入文件|Write file|Read file|读取文件|写入|write/iu);
      }
    }
  });

  describe('English UI: every card type title is English (no CJK), zh titles unchanged', () => {
    const CJK = /[㐀-鿿]/u;
    // Source of truth: the PermissionType union in types.ts (a new type shows up here automatically).
    const typesSource = fs.readFileSync(path.resolve(__dirname, '../../../src/renderer/components/PermissionDialog/types.ts'), 'utf8');
    const unionBody = /export type PermissionType\s*=([^;]+);/u.exec(typesSource)?.[1] ?? '';
    const TYPES = [...unionBody.replace(/\/\*[\s\S]*?\*\//gu, '').matchAll(/'([a-z_]+)'/gu)].map((m) => m[1]);

    const detailsFor = (type: string): Record<string, unknown> => {
      if (type.startsWith('file_')) return { filePath: '/tmp/notes/a.txt' };
      if (type === 'network') return { url: 'https://example.com/' };
      if (type === 'directory_access') return { path: '/tmp/notes', requestedAccess: 'read' };
      return { command: 'ls /tmp/notes' };
    };
    const toolFor = (type: string): string => (type === 'mcp' ? 'mcp__demo__lookup' : type === 'network' ? 'WebFetch' : type.startsWith('file_') ? 'Read' : 'Bash');
    const build = (type: string): PermissionRequest => toRequest({ type, tool: toolFor(type), details: detailsFor(type) }, `gate-${type}`);

    it('derives the type list from the union', () => {
      expect(TYPES).toEqual(expect.arrayContaining(['command', 'dangerous_command', 'network', 'mcp', 'directory_access', 'file_read']));
      expect(TYPES.length).toBeGreaterThanOrEqual(9);
    });

    it('renders every PermissionType plus an unregistered one with no CJK in English', () => {
      const lines: string[] = [];
      for (const type of [...TYPES, 'future_type']) {
        const request = build(type);
        const described = describeApproval(request as never, en, 'en');
        const { text } = renderCard(request, 'en');
        lines.push(`${type}: title="${described.title}" question="${described.question}" | card: ${text}`);
        expect(described.title, `${type}: header title`).not.toMatch(CJK);
        expect(described.question, `${type}: question/fallback summary`).not.toMatch(CJK);
        expect(text, `${type}: whole card`).not.toMatch(CJK);
      }
      process.stdout.write(`English cards per PermissionType:\n${lines.join('\n')}\n`);
    });

    it('zh cards keep the expected localized titles', () => {
      for (const [type, title] of [['command', '运行命令'], ['dangerous_command', '危险命令'], ['network', '网络请求'], ['mcp', 'Demo · 外部工具'], ['future_type', '需要你确认']] as const) {
        const request = build(type);
        expect(describeApproval(request as never, zh, 'zh').title, `${type} zh title`).toBe(title);
        if (type !== 'dangerous_command') expect(renderCard(request, 'zh').text, `${type} zh card`).toContain(title);
      }
    });
  });
});

function renderDetails(): string {
  cleanup();
  const { container } = mount(React.createElement(PermissionCard));
  return container.innerHTML;
}
