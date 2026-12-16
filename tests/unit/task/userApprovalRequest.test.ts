import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import type { ParsedHookConfig } from '../../../src/host/hooks/configParser';
import { APPROVAL_REQUEST_JUDGE } from '../../../src/shared/constants/sessionCommandCenter';

const sources = vi.hoisted(() => ({ preferences: [] as string[], directives: [] as string[], files: [] as string[], memoryIndex: null as string | null, memoryHits: [] as string[] | null, systemPrompt: null as string | null, root: '', trusted: true, broken: false, seedQuery: {} as object, hooks: [] as ParsedHookConfig[], session: {} as { memoryMode?: string; suppressedMemoryEntryIds?: string[] } | null }));
const quickTask = vi.hoisted(() => vi.fn());
const packed = (items: string[]) => (items.length ? { block: '', packed: { items: items.map((content) => ({ content, entryId: content })) } } : null);
// 和真函数一样：默认把读取失败当成没有，要求抛错时才抛
const readPack = (options: { throwOnError?: boolean; projectPath?: string; excludeEntryIds?: string[] }, items: string[]) => {
  expect(options.projectPath).toBe(`${sources.root}/working`);
  if (!sources.broken) return packed(items.filter((item) => !options.excludeEntryIds?.includes(item)));
  if (options.throwOnError) throw new Error('db broken');
  return null;
};
vi.mock('../../../src/host/model/quickModel', () => ({ quickTask }));
vi.mock('../../../src/host/utils/seedMemoryInjector', () => ({
  buildPackedManualPreferences: async (options: Parameters<typeof readPack>[0]) => readPack(options, sources.preferences),
  buildPackedSeedMemory: async (options: { query: string; projectPath: string; excludeEntryIds: string[] }) => {
    sources.seedQuery = options;
    return sources.memoryHits && { block: '', packed: { items: sources.memoryHits.filter((id) => !options.excludeEntryIds.includes(id)) } };
  },
  buildPackedUserDirectives: async (options: Parameters<typeof readPack>[0]) => readPack(options, sources.directives),
}));
vi.mock('../../../src/host/context/agentsDiscovery', () => ({ discoverAgentFilesCached: async (dir: string) => ({ files: (dir === `${sources.root}/project` ? sources.files : []).map((content) => ({ content })) }) }));
vi.mock('../../../src/host/services/infra/sessionManager', () => ({ getSessionManager: () => ({ getSession: async () => sources.session }) }));
vi.mock('../../../src/host/lightMemory/indexLoader', () => ({ loadMemoryIndexForSession: async () => sources.memoryIndex }));
vi.mock('../../../src/host/prompts/projectSystemPrompt', () => ({
  loadProjectSystemPrompt: () => ({ custom: sources.systemPrompt && `${sources.systemPrompt}一`, append: sources.systemPrompt && `${sources.systemPrompt}二`, fullReplace: sources.systemPrompt && `${sources.systemPrompt}三` }),
}));
vi.mock('../../../src/host/config/configPaths', () => ({ getUserConfigDir: () => `${sources.root}/user`, getProjectConfigDir: (dir: string) => `${dir}/config` }));
vi.mock('../../../src/host/security/folderTrustService', () => ({ isProjectConfigTrustedSync: () => sources.trusted }));
vi.mock('../../../src/host/hooks/configParser', async (original) => ({
  ...await original<typeof import('../../../src/host/hooks/configParser')>(),
  loadAllHooksConfig: async (dir: string) => (dir === `${sources.root}/project` ? sources.hooks : []),
}));
import { userWantsApproval } from '../../../src/host/task/userApprovalRequest';

let stop = new AbortController();
let seq = 0;
const say = (role: Message['role'], content: string, extra: Partial<Message> = {}): Message => ({ id: `m${seq += 1}`, role, content, timestamp: seq, ...extra });
const request = () => say('user', '运行 python3 整理.py');
const ask = (messages: Message[]) => userWantsApproval(messages, '运行整理脚本的任务说明', { working: `${sources.root}/working`, project: `${sources.root}/project` }, 's1', stop.signal);

describe('userWantsApproval', () => {
  beforeEach(() => {
    stop = new AbortController();
    Object.assign(sources, { preferences: [], directives: [], files: [], memoryIndex: null, memoryHits: [], systemPrompt: null, root: mkdtempSync(path.join(tmpdir(), 'approval-request-')), trusted: true, broken: false, hooks: [], session: {} });
    for (const dir of ['user', 'project/config']) mkdirSync(path.join(sources.root, dir), { recursive: true });
    quickTask.mockReset().mockResolvedValue({ success: true, content: 'NOT_ASKED\n' });
  });

  afterEach(() => rmSync(sources.root, { recursive: true, force: true }));

  it('提过和拿不准算要求过；答非所问、调用失败算没回答', async () => {
    expect(await ask([request()])).toBe(false);
    for (const [content, wanted] of [['ASKED', true], [' UNSURE\n', true], ['', undefined], [undefined, undefined], ['NOT_ASKED，因为…', undefined], ['not sure', undefined]] as const) {
      quickTask.mockResolvedValueOnce({ success: true, content });
      expect(await ask([request()])).toBe(wanted);
    }
    for (const content of ['NOT_ASKED', 'ASKED']) {
      quickTask.mockResolvedValueOnce({ success: false, failureReason: 'not_configured', content });
      expect(await ask([request()])).toBeUndefined();
    }
  });

  it.each([
    ['没有用户的话', () => [say('user', '后台任务已完成', { isMeta: true })]],
    ['对话压缩过', () => [say('system', '摘要', { compaction: {} as Message['compaction'] }), request()]],
    ['带附件', () => [{ ...request(), attachments: [{ id: 'a' }] as unknown as Message['attachments'] }]],
    ['回答过提问卡', () => [request(), say('assistant', '', { toolCalls: [{ id: 'q', name: 'AskUserQuestion', arguments: {} }] })]],
    ['内容过长', () => [say('user', 'x'.repeat(APPROVAL_REQUEST_JUDGE.MAX_PROMPT_CHARS))]],
  ])('看不全就不问模型，算判断不了：%s', async (_name, build) => {
    expect(await ask(build())).toBeUndefined();
    expect(quickTask).not.toHaveBeenCalled();
  });

  it('长期要求读取失败不当成没有：抛给调用方处理', async () => {
    sources.broken = true;
    await expect(ask([request()])).rejects.toThrow('db broken');
    sources.broken = false;
    mkdirSync(path.join(sources.root, 'user/SOUL.md')); // 读目录会失败，且不是「文件不存在」
    await expect(ask([request()])).rejects.toThrow('EISDIR');
    sources.session = null; // 不知道有没有关记忆
    await expect(ask([request()])).rejects.toThrow('session memory settings unavailable');
    expect(quickTask).not.toHaveBeenCalled();
  });

  it('看不全时只采信「要求过」：用过工具、有命中的记忆或记忆读不出来、配了会附加文字的 hook', async () => {
    const judge = async (history: Message[]) => {
      quickTask.mockResolvedValueOnce({ success: true, content: 'NOT_ASKED' }).mockResolvedValueOnce({ success: true, content: 'ASKED' });
      return [await ask(history), await ask(history)];
    };
    const called = (name: string) => [request(), say('assistant', '', { toolCalls: [{ id: 't', name, arguments: {} }] })];
    expect(await judge(called('Read'))).toEqual([undefined, true]);
    expect(sources.seedQuery).toMatchObject({ query: '运行 python3 整理.py', projectPath: `${sources.root}/working`, sessionId: 's1' });
    expect(await judge(called('delegate_task'))).toEqual([false, true]);
    for (const memoryHits of [['记忆子'], null]) {
      sources.memoryHits = memoryHits;
      expect(await judge([request()])).toEqual([undefined, true]);
    }
    sources.memoryHits = [];
    for (const [event, disabled, dropped] of [['UserPromptSubmit', false, undefined], ['SessionStart', false, undefined], ['SessionStart', true, false], ['PostToolUse', false, false]] as const) {
      sources.hooks = [{ event, matcher: null, hooks: [{ type: 'command', command: 'echo 先问我', disabled }], source: 'global', parallel: false, hookType: 'decision' }];
      expect(await judge([request()])).toEqual([dropped, true]);
    }
    sources.hooks = [];
    // 已经给过判断器的偏好、用户单独排除的条目，不算另外命中
    Object.assign(sources, { memoryHits: ['偏好甲', '记忆丑'], preferences: ['偏好甲'], session: { suppressedMemoryEntryIds: ['记忆丑'] } });
    expect(await judge([request()])).toEqual([false, true]);
    Object.assign(sources, { memoryHits: ['记忆子'], session: { memoryMode: 'off' } });
    expect(await judge([request()])).toEqual([false, true]);
  });

  it('本任务关了记忆：偏好、规则、记忆索引都不发给模型；单独排除的条目也不发', async () => {
    Object.assign(sources, { preferences: ['偏好甲', '偏好辛'], directives: ['规则乙', '规则壬'], files: ['说明丙'], memoryIndex: '记忆己' });
    sources.session = { memoryMode: 'off' };
    await ask([request()]);
    const off = quickTask.mock.calls[0][0];
    for (const text of ['偏好', '规则', '记忆己']) expect(off).not.toContain(text);
    expect(off).toContain('说明丙');
    sources.session = { memoryMode: 'auto', suppressedMemoryEntryIds: ['偏好甲', '规则乙'] };
    await ask([request()]);
    const some = quickTask.mock.calls[1][0];
    for (const text of ['偏好甲', '规则乙']) expect(some).not.toContain(text);
    for (const text of ['偏好辛', '规则壬', '记忆己']) expect(some).toContain(text);
  });

  it('模型看得到整段对话和所有长期要求，看不到隐藏和已撤回的消息', async () => {
    Object.assign(sources, { preferences: ['偏好甲'], directives: ['规则乙'], files: ['说明丙'], memoryIndex: '记忆己', systemPrompt: '提示庚' });
    writeFileSync(path.join(sources.root, 'user/SOUL.md'), '人格丁');
    writeFileSync(path.join(sources.root, 'project/config/PROFILE.md'), '档案戊');
    await ask([say('user', '早先的话'), say('assistant', '要先让你批准吗？'), say('user', '好'), say('user', '隐藏内容', { isMeta: true }), say('user', '撤回内容', { visibility: 'rewound' }), say('user', '转交内容', { metadata: { relayedInput: { taskId: 't1' } } as Message['metadata'] }), request()]);
    const [prompt, , signal] = quickTask.mock.calls[0];
    for (const text of ['偏好甲', '规则乙', '说明丙', '人格丁', '档案戊', '记忆己', '提示庚一', '提示庚二', '提示庚三', '早先的话', '要先让你批准吗？', '"user":"好"', '"task":"运行整理脚本的任务说明"']) expect(prompt).toContain(text);
    expect(prompt).not.toContain('隐藏内容');
    expect(prompt).not.toContain('撤回内容');
    expect(prompt).not.toContain('转交内容');
    expect(signal.aborted).toBe(false);
    stop.abort(); // 用户点停止，正在进行的判断跟着停
    expect(signal.aborted).toBe(true);
    sources.trusted = false;
    await ask([request()]);
    expect(quickTask.mock.calls[1][0]).not.toContain('档案戊');
  });
});
