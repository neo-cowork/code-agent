// ============================================================================
// 人格页默认起改基线 × 提示词管理里的身份改写（PR #4646 I1 回归）
// ============================================================================
// 已在提示词管理改写「身份与角色」、还没有 SOUL.md 的用户，打开中文人格页时预填的必须是
// 改写后的身份，而不是内置默认身份的中文译文：在预填内容后追加偏好并保存，SOUL.md 会整块
// 顶替 IDENTITY，预填若是译文，改写里的身份要求就从此不再下发。
// 这里只 mock IPC 宿主，registry / identity / soulLoader 都是真模块，数据目录是临时目录。
// ============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { IPC_DOMAINS, type IPCRequest, type IPCResponse } from '../../../src/shared/ipc';
import { DEFAULT_ZH_SOUL_IDENTITY } from '../../../src/shared/i18n/soulDefaultCopy';

const h = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, request: IPCRequest) => Promise<IPCResponse>>(),
}));

vi.mock('../../../src/host/platform', () => ({
  ipcHost: {
    handle: (channel: string, fn: (event: unknown, request: IPCRequest) => Promise<IPCResponse>) =>
      h.handlers.set(channel, fn),
  },
}));

const REWRITTEN_IDENTITY =
  '你是财务部的报销审核助手，只依据公司报销制度回答；制度没写到的情况要明确说明，并建议找财务负责人确认。';
const APPENDED_PREFERENCE = '回答先给结论，控制在三句话以内。';

async function loadSoulDomain() {
  const { registerSoulHandlers } = await import('../../../src/host/ipc/soul.ipc');
  registerSoulHandlers();
  const handler = h.handlers.get(IPC_DOMAINS.SOUL);
  if (!handler) throw new Error('domain:soul handler not registered');
  return async (action: string, payload?: unknown): Promise<IPCResponse> =>
    handler(null, { action, payload } as IPCRequest);
}

function contentOf(response: IPCResponse): string {
  expect(response.success).toBe(true);
  return (response as { success: true; data: { content: string } }).data.content;
}

describe('人格页默认起改基线尊重提示词管理里的身份改写', () => {
  const originalDataDir = process.env.CODE_AGENT_DATA_DIR;
  let dataDir: string;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-soul-identity-override-'));
    process.env.CODE_AGENT_DATA_DIR = dataDir;
    h.handlers.clear();
    vi.resetModules();
  });

  afterEach(() => {
    if (originalDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = originalDataDir;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('身份已改写且无 SOUL.md：中文界面预填改写后的身份，追加偏好保存后改写的身份要求仍下发', async () => {
    const call = await loadSoulDomain();
    // 提示词管理「保存」走的就是 setPromptOverride（prompt.ipc 的 set 动作）
    const { setPromptOverride } = await import('../../../src/host/prompts/registry');
    setPromptOverride('identity', REWRITTEN_IDENTITY);

    // 人格页：getDefault 的结果就是编辑器预填内容，用户在其后追加一句偏好再保存
    const prefilled = contentOf(await call('getDefault', { locale: 'zh' }));
    expect(await call('saveProfile', { scope: 'user', content: `${prefilled}\n${APPENDED_PREFERENCE}` }))
      .toMatchObject({ success: true });

    const { getSoul } = await import('../../../src/host/prompts/soulLoader');
    const savedSoulFile = fs.readFileSync(path.join(dataDir, 'SOUL.md'), 'utf-8');
    expect(savedSoulFile).toContain(REWRITTEN_IDENTITY);
    expect(getSoul()).toContain(REWRITTEN_IDENTITY);
    expect(getSoul()).toContain(APPENDED_PREFERENCE);
    expect(prefilled).toBe(REWRITTEN_IDENTITY);
  });

  it('未改写时中文界面仍预填中文起改基线；改写后英文界面与未传 locale 同样预填改写后的身份', async () => {
    const call = await loadSoulDomain();
    const { IDENTITY } = await import('../../../src/host/prompts/identity');
    expect(contentOf(await call('getDefault', { locale: 'zh' }))).toBe(DEFAULT_ZH_SOUL_IDENTITY);
    expect(contentOf(await call('getDefault', { locale: 'en' }))).toBe(String(IDENTITY));
    expect(String(IDENTITY)).toMatch(/^You are Agent Neo/);

    const { setPromptOverride, resetPromptOverride } = await import('../../../src/host/prompts/registry');
    setPromptOverride('identity', REWRITTEN_IDENTITY);
    expect(contentOf(await call('getDefault', { locale: 'en' }))).toBe(REWRITTEN_IDENTITY);
    expect(contentOf(await call('getDefault'))).toBe(REWRITTEN_IDENTITY);

    // 在提示词管理里恢复默认后，中文界面回到中文起改基线（实时生效，无需重启）
    resetPromptOverride('identity');
    expect(contentOf(await call('getDefault', { locale: 'zh' }))).toBe(DEFAULT_ZH_SOUL_IDENTITY);
  });
});
