import sharp from 'sharp';
import { expectWhiteLogo, expectWhiteRequest, transparentLogo } from '../../../agent/visionLogo';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanUseToolFn, ToolContext } from '../../../../../src/host/protocol/tools';
import { executeImageAnnotate } from '../../../../../src/host/plugins/builtin/imageCreation/imageAnnotate';
import { executeScreenshotPage } from '../../../../../src/host/tools/modules/network/screenshotPage';

const config = vi.hoisted(() => ({ baseUrl: '', key: '' }));
vi.mock('../../../../../src/host/services', () => ({
  getConfigService: () => ({
    getApiKey: (id: string) => id === 'zhipu' ? config.key : undefined,
    getSettings: () => ({ models: { providers: { zhipu: { baseUrl: config.baseUrl } } } }),
  }),
}));

const official = 'https://open.bigmodel.cn/api/coding/paas/v4';
const paas = 'https://api.0ki.cn/api/paas/v4';
const allow: CanUseToolFn = async () => ({ allow: true });
let ctx: ToolContext;

beforeEach(() => {
  vi.stubEnv('BAIDU_OCR_API_KEY', undefined);
  vi.stubEnv('BAIDU_OCR_SECRET_KEY', undefined);
  ctx = {
    workingDir: mkdtempSync(join(tmpdir(), 'vision-post-')),
    sessionId: 'vision-test',
    abortSignal: new AbortController().signal,
    emit: vi.fn(),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  } as unknown as ToolContext;
  writeFileSync(join(ctx.workingDir, 'receipt.png'), 'fixture');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(ctx.workingDir, { recursive: true, force: true });
});

describe.each(['executeImageAnnotate', 'executeScreenshotPage'])('%s', (name) => {
  const run = () => name === 'executeImageAnnotate'
    ? executeImageAnnotate({ image_path: 'receipt.png', query: 'total', draw_annotations: false }, ctx, allow)
    : executeScreenshotPage({ url: 'https://example.invalid', output_path: 'shot.png', analyze: true }, ctx, allow);

  it('sends a white recognition copy and keeps the file intact', async () => {
    config.key = 'dummy';
    const logo = await transparentLogo();
    writeFileSync(join(ctx.workingDir, 'receipt.png'), logo);
    const bodies: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (url.startsWith('https://image.thum.io/')) return new Response(new Uint8Array(logo));
      bodies.push(String(init.body));
      return Response.json({ choices: [{ message: { content: 'total' } }] });
    });
    expect((await run()).ok).toBe(true);
    expect(bodies).toHaveLength(1);
    await expectWhiteRequest(bodies[0]);
    const file = name === 'executeScreenshotPage' ? 'shot.png' : 'receipt.png';
    expect(readFileSync(join(ctx.workingDir, file))).toEqual(logo);
  });

  it.each([
    ['official', '  ' + official + '/// ', official],
    ['explicit PAAS', paas + '/', paas],
    ['empty', '', paas],
    ['whitespace', '  \t ', paas],
    ['custom', 'https://example.invalid/gateway/', 'https://example.invalid/gateway'],
  ])('%s destination and credential', async (label, saved, expected) => {
    config.baseUrl = saved;
    config.key = 'dummy-' + label.replace(/ /g, '-');
    const requests: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (url.startsWith('https://image.thum.io/') && !new Headers(init.headers).has('authorization')) {
        return new Response('capture');
      }
      expect(JSON.parse(String(init.body))).toMatchObject({ model: 'glm-5.3-flash', max_tokens: 8192 });
      requests.push([init.method, url, new Headers(init.headers).get('authorization'), init.redirect].join(' '));
      return Response.json({ choices: [{ message: { content: 'total' } }] });
    });
    const result = await run();
    expect(requests).toEqual([`POST ${expected}/chat/completions Bearer ${config.key} error`]);
    const receipt = JSON.stringify(vi.mocked(ctx.logger.info).mock.calls);
    expect(receipt).toContain('POST ' + new URL(expected).host);
    expect(receipt).not.toContain(config.key);
    expect(receipt).not.toContain('gateway');
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.output).toContain('total');
  });

  it.each([official, paas])('never follows a redirect or retries elsewhere from %s', async (base) => {
    for (const status of [307, 503, 0]) {
      const other = base === official ? paas : official;
      config.baseUrl = base;
      const key = base === official ? 'dummy-official' : 'dummy-paas';
      config.key = key;
      const requests: string[] = [];
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        const auth = new Headers(init.headers).get('authorization');
        if (!auth && url.startsWith('https://image.thum.io/')) return new Response('capture');
        requests.push(`${init.method} ${url} ${auth} ${init.redirect}`);
        config.baseUrl = other;
        config.key = 'dummy-changed';
        if (!status) throw new TypeError('fetch failed');
        return new Response(null, { status, headers: { Location: other + '/chat/completions' } });
      });
      await run();
      expect(requests).toEqual([`POST ${base}/chat/completions Bearer ${key} error`]);
    }
  });
});

it('sends Baidu a white OCR copy but draws annotations on the transparent original', async () => {
  vi.stubEnv('BAIDU_OCR_API_KEY', 'dummy');
  vi.stubEnv('BAIDU_OCR_SECRET_KEY', 'dummy');
  writeFileSync(join(ctx.workingDir, 'receipt.png'), await transparentLogo());
  const request = vi.fn().mockResolvedValueOnce(Response.json({ access_token: 'dummy' }))
    .mockResolvedValueOnce(Response.json({
      words_result: [{ words: 'MAPLE', location: { left: 10, top: 10, width: 90, height: 30 } }],
    }));
  vi.stubGlobal('fetch', request);
  const output = join(ctx.workingDir, 'marked.png');
  const result = await executeImageAnnotate({
    image_path: 'receipt.png', query: 'MAPLE', output_path: output, show_labels: false,
  }, ctx, allow);
  expect(result.ok).toBe(true);
  await expectWhiteLogo(new URLSearchParams(request.mock.calls[1][1].body).get('image')!);
  expect((await sharp(output).metadata()).hasAlpha).toBe(true);
  expect((await sharp(output).raw().toBuffer())[3]).toBe(0);
});
