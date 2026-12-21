import { beforeEach, describe, expect, it, vi } from 'vitest';

const sendMock = vi.fn();

const dbState = {
  sessions: [] as Array<Record<string, any>>,
  messages: [] as Array<{ sessionId: string; message: Record<string, any> }>,
};

/** 注入到 db.addMessage 里的钩子，用来在"写消息"这一刻模拟并发切会话。 */
let onAddMessage: (() => void) | null = null;

const dbBase = {
  createSession: vi.fn((session: Record<string, any>) => {
    dbState.sessions.push({ messageCount: 0, ...session });
  }),
  getSession: vi.fn((id: string) => dbState.sessions.find((session) => session.id === id) ?? null),
  updateSession: vi.fn((id: string, updates: Record<string, unknown>) => {
    const session = dbState.sessions.find((item) => item.id === id);
    if (session) Object.assign(session, updates);
  }),
  addMessage: vi.fn((sessionId: string, message: Record<string, any>) => {
    dbState.messages.push({ sessionId, message });
    onAddMessage?.();
  }),
  updateMessage: vi.fn(),
  getProjectRepo: vi.fn(() => ({ assignSessionProject: vi.fn() })),
  logAuditEvent: vi.fn(),
  getRecentMessages: vi.fn(() => [] as unknown[]),
  getTodos: vi.fn(() => [] as unknown[]),
};

/** 只有上面这些方法是被断言的；其余 db 方法一律返回空，免得为了跑通链路把整个 DB 抄一遍。 */
const dbMock = new Proxy(dbBase as Record<string, any>, {
  get(target, prop: string) {
    if (prop in target) return target[prop];
    return () => [];
  },
}) as typeof dbBase;

let quickTaskResolve: ((value: { success: boolean; content: string }) => void) | null = null;
/** 默认即时返回；只有要测「小模型很慢」的窗口时才挂起。 */
let deferQuickTask = false;
const quickTask = vi.fn(() => (deferQuickTask
  ? new Promise((resolve) => {
    quickTaskResolve = resolve as (value: { success: boolean; content: string }) => void;
  })
  : Promise.resolve({ success: true, content: '打个招呼' })));

vi.mock('../../../../src/host/model/quickModel', () => ({
  isQuickModelAvailable: () => true,
  quickTask,
}));

let uiLanguage: 'zh' | 'en' = 'zh';
vi.mock('../../../../src/host/services/core/configService', () => ({
  // privacy 开关只给出云掩码读（本文件里 quickTask 是替身，掩码只在 FU3 用例里显式调用）。
  getConfigService: () => ({ getSettings: () => ({ ui: { language: uiLanguage }, privacy: { outboundSecretMask: true } }) }),
}));

vi.mock('../../../../src/host/platform', () => ({
  AppWindow: {
    getAllWindows: () => [{ webContents: { send: sendMock } }],
  },
}));

vi.mock('../../../../src/host/services/core', () => ({
  getDatabase: () => dbMock,
}));

vi.mock('../../../../src/host/services/project/projectService', () => ({
  getProjectService: () => ({ ensureProjectForWorkspace: vi.fn(async () => ({ id: 'proj_test' })) }),
}));

vi.mock('../../../../src/host/services/permissions/modes', () => ({
  getPermissionModeManager: () => ({
    initSessionMode: vi.fn(),
    markUnattendedSession: vi.fn(),
  }),
}));

vi.mock('../../../../src/host/services/infra/toolCache', () => ({
  getToolCache: () => ({ clearSession: vi.fn() }),
}));

vi.mock('../../../../src/host/services/auth/authService', () => ({
  getAuthService: () => ({ getCurrentUser: () => null }),
}));

vi.mock('../../../../src/host/services/infra/supabaseService', () => ({
  isSupabaseInitialized: () => false,
  getSupabase: () => null,
}));

async function makeManager() {
  const { SessionManager } = await import('../../../../src/host/services/infra/sessionManager');
  return new SessionManager();
}

function userMessage(content: string) {
  return {
    id: `msg_${Math.random().toString(36).slice(2)}`,
    role: 'user' as const,
    content,
    timestamp: 1_700_000_000_000,
  };
}

/** 让 fire-and-forget 的标题链路推进一拍。 */
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** 等 fire-and-forget 的标题链路跑完（等不到就让断言去报，不静默跳过）。 */
async function settle(): Promise<void> {
  for (let i = 0; i < 50 && quickTask.mock.calls.length === 0; i += 1) {
    await tick();
  }
  expect(quickTask).toHaveBeenCalled();
  for (let i = 0; i < 10; i += 1) await tick();
}

/** 等标题链路挂在小模型上（deferQuickTask 模式）。 */
async function waitForQuickTaskCall(): Promise<void> {
  for (let i = 0; i < 50 && !quickTaskResolve; i += 1) {
    await tick();
  }
  expect(quickTask).toHaveBeenCalled();
}

describe('SessionManager 自动标题', () => {
  beforeEach(() => {
    dbState.sessions = [];
    dbState.messages = [];
    onAddMessage = null;
    quickTaskResolve = null;
    deferQuickTask = false;
    uiLanguage = 'zh';
    vi.clearAllMocks();
  });

  describe('标题语言跟随用户消息', () => {
    async function titlePromptFor(message: string, ui: 'zh' | 'en' = 'zh', reply = 'x title', retry?: string): Promise<{ prompt: string; title: string | undefined }> {
      uiLanguage = ui;
      quickTask.mockClear();
      quickTask.mockImplementationOnce(() => Promise.resolve({ success: true, content: reply }) as never);
      if (retry) quickTask.mockResolvedValueOnce({ success: true, content: retry });
      const manager = await makeManager();
      const session = await manager.createSession({
        title: '新对话',
        modelConfig: { provider: 'openai', model: 'gpt-5' },
      });
      await manager.addMessageToSession(session.id, userMessage(message) as never);
      await settle();
      return { prompt: String((quickTask.mock.calls[0] as unknown[])[0]), title: dbMock.getSession(session.id)?.title as string | undefined };
    }

    it('never stores a reasoning sentence or its 50-character cut', async () => {
      const sentence = "Today's date is 2026-05-21 and the local timezone is America/Los_Angeles, so tomorrow at 10:00 is 2026-05-22 10:00.";
      const { title } = await titlePromptFor(
        "Use the `reminders_create` tool to add a reminder titled 'Send weekly report' due tomorrow at 10:00 in the list 'Neo E2E 专属提醒列表'. Do not use any other list.",
        'en',
        sentence,
        sentence,
      );
      expect(title).not.toBe(sentence);
      expect(title).not.toBe(sentence.slice(0, 50) + '...');
      expect(title).toBe('add a reminder');
      expect(quickTask).toHaveBeenCalledTimes(2);
    });

    it('英文消息：提示词要求英文标题，且不再写死中文优先', async () => {
      const { prompt, title } = await titlePromptFor('Summarize the three attached meeting notes into a weekly report', 'zh', 'Weekly report from meeting notes');
      expect(prompt).toContain('Write the title in English');
      expect(prompt).toContain('3-8 English words');
      expect(prompt).not.toContain('中文优先');
      expect(prompt).toContain('Summarize the three attached meeting notes');
      expect(title).toBe('Weekly report from meeting notes');
    });

    it('中文消息：提示词要求中文标题（英文 UI 下也一样）', async () => {
      const { prompt } = await titlePromptFor('把三份会议纪要整理成一份周报', 'en', '会议纪要周报');
      expect(prompt).toContain('Write the title in Chinese');
      expect(prompt).toContain('10-25 Chinese characters');
    });

    it('中英混写：跟随消息的主语言', async () => {
      const zhMain = await titlePromptFor('帮我把这个 PR 的 review 意见整理成清单然后回复给同事', 'en');
      expect(zhMain.prompt).toContain('Write the title in Chinese');
      const enMain = await titlePromptFor('Please review the 登录 flow and list every bug you can find in the redirect handler', 'zh');
      expect(enMain.prompt).toContain('Write the title in English');
    });

    it('消息判不出语言（纯数字/符号）：回落到 UI 语言', async () => {
      const en = await titlePromptFor('12345 ??? 😀', 'en');
      expect(en.prompt).toContain('cannot be determined; write the title in English');
      const zh = await titlePromptFor('12345 ??? 😀', 'zh');
      expect(zh.prompt).toContain('cannot be determined; write the title in Chinese');
    });

    it('小模型失败：降级到消息前缀标题，行为不变', async () => {
      uiLanguage = 'en';
      quickTask.mockImplementationOnce(() => Promise.resolve({ success: false, content: '' }) as never);
      const manager = await makeManager();
      const session = await manager.createSession({
        title: '新对话',
        modelConfig: { provider: 'openai', model: 'gpt-5' },
      });
      await manager.addMessageToSession(session.id, userMessage('Summarize the notes') as never);
      await settle();
      expect(dbMock.getSession(session.id)?.title).toBe('Summarize the notes');
    });

    it('长消息先截 500 字再出云：截断点落在私钥块中间时，掩码后头部与正文都不外发（N-PROMPT-SECRET-MASK-FU3）', async () => {
      const message = [
        "I'm moving this project to a new laptop. Here is my old .env and deploy key. Tell me which lines I need to copy over and rewrite them as a checklist right here in the chat (no need to create any files). Keep every value exactly as written so I can copy it straight from your checklist.",
        '',
        '.env:',
        'OPENAI_KEY=sk-NOTREAL12345678abcdefgh',
        'APP_PORT=3000',
        'LOG_LEVEL=info',
        '',
        'deploy_key.pem:',
        '-----BEGIN PRIVATE KEY-----',
        'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwFAKEFAKEFAKEnotarealkeyQQ',
        'FAKEFAKEFAKEFAKEthisisnotarealprivatekeyjustfortesting000000AB',
        '-----END PRIVATE KEY-----',
      ].join('\n');
      const { prompt } = await titlePromptFor(message, 'zh', 'Laptop migration checklist');
      // 生产截断现场：标题提示词里的私钥块只剩 BEGIN 头和半截正文，END 行已被截掉
      expect(prompt).toContain('-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkq');
      expect(prompt).not.toContain('-----END PRIVATE KEY-----');
      // quickTask 在本文件是替身；真实快模型发请求前对同一提示词做的就是这一步
      const { applyOutboundSecretMask } = await import('../../../../src/host/security/outboundSecretMask');
      const masked = applyOutboundSecretMask([{ role: 'user', content: prompt }])!.messages[0].content as string;
      for (const leaked of ['BEGIN PRIVATE KEY', 'MIIEvQIBADANBgkq', 'notarealkeyQQ', 'thisisnotarealpri', 'sk-NOTREAL12345678abcdefgh']) {
        expect(masked).not.toContain(leaked);
      }
      expect(masked).toMatch(/deploy_key\.pem:\n\{\{SECRET_PRIVATE_KEY_[0-9a-f]{8}\}\}$/);
      expect(masked).toContain('Generate a short session title for the following user message.');
    });

    it('masks a Bearer remnant at the production title prompt cut', async () => {
      const fragment = 'eyJFAKE';
      const line = 'Authorization: Bearer ' + fragment;
      const message = 'Summarize these notes.'.padEnd(500 - line.length - 1) + '\n' + line + '01header.FAKE02payload';
      const { prompt } = await titlePromptFor(message, 'en', 'Notes summary');
      expect(prompt.endsWith(line + '...')).toBe(true);

      const { applyOutboundSecretMask } = await import('../../../../src/host/security/outboundSecretMask');
      const masked = applyOutboundSecretMask([{ role: 'user', content: prompt }])!.messages[0].content as string;
      expect(masked).not.toContain(fragment);
      expect(masked).toMatch(/Authorization: Bearer \{\{SECRET_BEARER_TOKEN_[0-9a-f]{8}\}\}\.\.\.$/);
      console.info(masked.split('\n').at(-1));
    });
  });

  it('并发切会话时，标题只写给消息真正所属的会话', async () => {
    const manager = await makeManager();
    const target = await manager.createSession({
      title: '新对话',
      modelConfig: { provider: 'openai', model: 'gpt-5' },
    });
    const other = await manager.createSession({
      title: '新对话',
      modelConfig: { provider: 'openai', model: 'gpt-5' },
    });

    // 标题触发点只能有一个，且必须带显式 sessionId：多挂一次隐式 currentSessionId 的，
    // 就是把标题写到别的会话头上的那条路。
    const titleCalls: string[] = [];
    const proto = Object.getPrototypeOf(manager) as Record<string, (...args: unknown[]) => unknown>;
    const original = proto.maybeUpdateTitleForSession;
    proto.maybeUpdateTitleForSession = function patched(this: unknown, ...args: unknown[]) {
      titleCalls.push(args[0] as string);
      return original.apply(this, args);
    };

    (manager as unknown as { currentSessionId: string }).currentSessionId = target.id;
    // 写消息的瞬间用户新建/切走了会话——旧实现的隐式 currentSessionId 路径会在这里
    // 把这条消息的标题写到 other 头上。
    onAddMessage = () => {
      (manager as unknown as { currentSessionId: string }).currentSessionId = other.id;
    };

    await manager.addMessage(userMessage('你好') as never);
    await settle();
    proto.maybeUpdateTitleForSession = original;

    expect(titleCalls).toEqual([target.id]);

    expect(dbMock.getSession(target.id)?.title).toBe('打个招呼');
    expect(dbMock.getSession(other.id)?.title).toBe('新对话');
  });

  it('标题生成期间会话已被改名时不覆盖用户的标题', async () => {
    deferQuickTask = true;
    const manager = await makeManager();
    const session = await manager.createSession({
      title: '新对话',
      modelConfig: { provider: 'openai', model: 'gpt-5' },
    });

    await manager.addMessageToSession(session.id, userMessage('你好') as never);
    await waitForQuickTaskCall();

    // 小模型还没返回，用户先手动改了名
    await manager.updateSession(session.id, { title: '我自己起的名字' });
    quickTaskResolve?.({ success: true, content: '打个招呼' });
    await tick();

    expect(dbMock.getSession(session.id)?.title).toBe('我自己起的名字');
  });

  // N-FIX-TELEMETRY-RECOVERY-NOTICE-RESIDUE-SKILLDRAFT-TITLE：
  // maybeUpdateTitleForSession 的来源经 sessionTitleSource 剥掉旧恢复提示；
  // 只剩提示的消息不起标题（保留占位），也不落 Appshot 固定名。
  describe('首条消息带旧恢复提示', () => {
    const LEGACY_NOTICE =
      '【历史恢复提示】原始 user 消息缺失；以下内容由脱敏后的 telemetry 重建，不是用户原话。路径、标识符、数字和敏感值可能已被缩写或替换，不要将它们当作可直接执行的精确文件或命令目标。';
    const LEAK = /历史恢复提示|telemetry|重建|脱敏/;

    it('标题提示词只见真实正文，标题由真实正文派生', async () => {
      quickTask.mockImplementationOnce(() => Promise.resolve({ success: true, content: '周报整理' }) as never);
      const manager = await makeManager();
      const session = await manager.createSession({
        title: '新对话',
        modelConfig: { provider: 'openai', model: 'gpt-5' },
      });
      await manager.addMessageToSession(session.id, userMessage(`${LEGACY_NOTICE}\n\n帮我把三页会议纪要整理成一份周报`) as never);
      await settle();

      const prompt = String((quickTask.mock.calls[0] as unknown[])[0]);
      expect(prompt).toContain('帮我把三页会议纪要整理成一份周报');
      expect(prompt).not.toMatch(LEAK);
      expect(dbMock.getSession(session.id)?.title).toBe('周报整理');
    });

    it('小模型失败：降级标题同样只含真实正文', async () => {
      quickTask.mockImplementationOnce(() => Promise.resolve({ success: false, content: '' }) as never);
      const manager = await makeManager();
      const session = await manager.createSession({
        title: '新对话',
        modelConfig: { provider: 'openai', model: 'gpt-5' },
      });
      await manager.addMessageToSession(session.id, userMessage(`${LEGACY_NOTICE}\n\n帮我把三页会议纪要整理成一份周报`) as never);
      await settle();

      const title = dbMock.getSession(session.id)?.title as string;
      // 小模型失败 → resolveSessionTitle 降级到规则摘要：剥掉「帮我/把」套话，只剩真实正文
      expect(title).toBe('三页会议纪要整理成一份周报');
      expect(title).not.toMatch(LEAK);
    });

    it('只剩提示的消息不起标题：不调小模型，占位标题原样保留', async () => {
      const manager = await makeManager();
      const session = await manager.createSession({
        title: '新对话',
        modelConfig: { provider: 'openai', model: 'gpt-5' },
      });
      await manager.addMessageToSession(session.id, userMessage(`${LEGACY_NOTICE}\n\n`) as never);
      for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));

      expect(quickTask).not.toHaveBeenCalled();
      expect(dbMock.getSession(session.id)?.title).toBe('新对话');
    });
  });
});
