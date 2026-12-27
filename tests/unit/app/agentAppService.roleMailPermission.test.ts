import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunOptions } from '../../../src/host/research/types';

import type { Connector, ConnectorStatus } from '../../../src/host/connectors/base';
import { logger } from '../../../src/host/services/infra/logger';

const SESSION = 'envelope-role-mail-perm-session';
const ROLE = 'calendar-only-envelope-role';

const enabledNativeRef = vi.hoisted(() => ({ value: [] as string[] }));
const mailConnectorRef = vi.hoisted(() => ({
  value: undefined as Pick<Connector, 'getCachedStatus' | 'getStatus'> | undefined,
}));
const remindersRef = vi.hoisted(() => ({
  value: undefined as Pick<Connector, 'getCachedStatus' | 'getStatus'> | undefined,
}));

vi.mock('../../../src/host/services/roleAssets/rolePackInstallService', () => ({
  consumeFirstRunStrict: vi.fn(async () => false),
}));
vi.mock('../../../src/host/services', () => ({
  getSessionManager: () => ({
    getMessages: async () => [],
    getSession: async () => ({ id: SESSION, messages: [], workingDirectory: '/tmp' }),
    updateSession: async () => undefined,
  }),
}));
vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: vi.fn(() => ({
    getSessionForkWorkspaceScope: vi.fn(() => null),
  })),
}));
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    getSettings: () => ({
      connectors: { enabledNative: enabledNativeRef.value },
      models: { default: 'openai', providers: {}, routing: {} },
    }),
  }),
}));
vi.mock('../../../src/host/connectors/registry', () => ({
  getConnectorRegistry: () => ({
    get: (id: string) => (id === 'mail' ? mailConnectorRef.value : id === 'reminders' ? remindersRef.value : undefined),
  }),
}));

import { setCustomAgentMapForTest } from '../../../src/host/agent/agentRegistry';
import { AgentAppServiceImpl } from '../../../src/host/app/agentAppService';

function registerRole(tools: string[]): void {
  setCustomAgentMapForTest(new Map([[
    ROLE,
    {
      id: ROLE as never,
      name: ROLE,
      description: 'calendar role',
      prompt: 'calendar prompt',
      tools,
      model: 'balanced',
      maxIterations: 5,
      readonly: false,
      source: 'user',
    },
  ]]));
}

function createCapturingService(): {
  service: AgentAppServiceImpl;
  startTask: ReturnType<typeof vi.fn>;
  interruptAndContinue: ReturnType<typeof vi.fn>;
} {
  const startTask = vi.fn(async () => undefined);
  const interruptAndContinue = vi.fn(async () => ({ accepted: true }));
  const taskManager = {
    startTask,
    interruptAndContinue,
    getSessionStatus: vi.fn(),
    emitAgentEventForSession: vi.fn(),
    getOrCreateCurrentOrchestrator: () => ({
      getWorkingDirectory: () => '/tmp',
      setWorkingDirectory: () => undefined,
    }),
  };
  const service = new AgentAppServiceImpl(
    () => taskManager as never,
    () => null,
    () => SESSION,
    vi.fn(),
  );
  return { service, startTask, interruptAndContinue };
}

describe('AgentAppService envelope save-draft role mail permission context', () => {
  beforeEach(() => {
    enabledNativeRef.value = [];
    mailConnectorRef.value = undefined;
    setCustomAgentMapForTest(new Map());
  });

  afterEach(() => {
    setCustomAgentMapForTest(new Map());
  });

  const readyMailConnector = {
    getCachedStatus: () => ({ connected: true, readiness: 'ready' as const, capabilities: [] }),
    getStatus: async () => ({ connected: true, readiness: 'ready' as const, capabilities: [] }),
  };

  it('connected + no role permission injects <role_mail_permission> on save-draft sendMessage and forbids not-connected wording', async () => {
    registerRole(['calendar']);
    enabledNativeRef.value = ['mail', 'calendar'];
    mailConnectorRef.value = readyMailConnector;
    const { service, startTask } = createCapturingService();

    await service.sendMessage({
      content: '存草稿 1',
      sessionId: SESSION,
      context: { preferredAgentId: ROLE },
    } as never);

    const runOptions = startTask.mock.calls[0]?.[3] as AgentRunOptions | undefined;
    const joined = (runOptions?.turnSystemContext ?? []).join('\n');
    expect(joined).toContain('<morning_brief_save_draft>');
    expect(joined).toContain('<role_mail_permission>');
    expect(joined).toContain('这位角色没有开邮件权限，草稿没有存进邮箱');
    // Zero drafts must not trigger the generic draft-count reply before the permission denial.
    expect(joined).not.toContain('直接说明一共有几封草稿');
    expect(joined).toContain('even when the brief has zero drafts');
    expect(joined).toContain('Reply verbatim with only this sentence:\n这位角色没有开邮件权限，草稿没有存进邮箱。');
    expect(joined).toContain('未读取：邮件 — 这位角色没开邮件权限（邮箱本身已连接）');
    expect(joined).toContain('Never say the mailbox is not connected');
  });

  it('connected + no role permission also injects <role_mail_permission> on interruptAndContinue save-draft turn', async () => {
    registerRole(['calendar']);
    enabledNativeRef.value = ['mail'];
    mailConnectorRef.value = readyMailConnector;
    const { service, interruptAndContinue } = createCapturingService();

    await service.interruptAndContinue({
      content: 'save draft 1',
      sessionId: SESSION,
      context: { preferredAgentId: ROLE },
    } as never);

    const runOptions = interruptAndContinue.mock.calls[0]?.[3] as AgentRunOptions | undefined;
    const joined = (runOptions?.turnSystemContext ?? []).join('\n');
    expect(joined).toContain('<role_mail_permission>');
    expect(joined).toContain('This role has no mail permission, the draft was not saved to the mailbox');
    expect(joined).toContain('Reply verbatim with only this sentence:\nThis role has no mail permission, the draft was not saved to the mailbox.');
  });

  it('connector off + role with mail does not inject <role_mail_permission>', async () => {
    registerRole(['calendar', 'mail']);
    enabledNativeRef.value = ['calendar'];
    const { service, startTask } = createCapturingService();

    await service.sendMessage({
      content: '存草稿 1',
      sessionId: SESSION,
      context: { preferredAgentId: ROLE },
    } as never);

    const runOptions = startTask.mock.calls[0]?.[3] as AgentRunOptions | undefined;
    expect((runOptions?.turnSystemContext ?? []).join('\n')).not.toContain('<role_mail_permission>');
  });

  it('connector off + role without mail (both missing) does not inject <role_mail_permission>', async () => {
    registerRole(['calendar']);
    enabledNativeRef.value = ['calendar'];
    const { service, startTask } = createCapturingService();

    await service.sendMessage({
      content: '存草稿 1',
      sessionId: SESSION,
      context: { preferredAgentId: ROLE },
    } as never);

    const runOptions = startTask.mock.calls[0]?.[3] as AgentRunOptions | undefined;
    expect((runOptions?.turnSystemContext ?? []).join('\n')).not.toContain('<role_mail_permission>');
  });

  it.each([['mail'], ['mail_draft']])('connector on + role declaring %s (both present) does not inject <role_mail_permission>', async (mailTool) => {
    registerRole(['calendar', mailTool]);
    enabledNativeRef.value = ['mail', 'calendar'];
    const { service, startTask } = createCapturingService();

    await service.sendMessage({
      content: '存草稿 1',
      sessionId: SESSION,
      context: { preferredAgentId: ROLE },
    } as never);

    const runOptions = startTask.mock.calls[0]?.[3] as AgentRunOptions | undefined;
    expect((runOptions?.turnSystemContext ?? []).join('\n')).not.toContain('<role_mail_permission>');
  });

  it('non-save-draft turn does not inject <role_mail_permission>', async () => {
    registerRole(['calendar']);
    enabledNativeRef.value = ['mail'];
    const { service, startTask } = createCapturingService();

    await service.sendMessage({
      content: '今天有什么日程',
      sessionId: SESSION,
      context: { preferredAgentId: ROLE },
    } as never);

    const runOptions = startTask.mock.calls[0]?.[3] as AgentRunOptions | undefined;
    expect((runOptions?.turnSystemContext ?? []).join('\n')).not.toContain('<role_mail_permission>');
  });

  it('enabled mail connector with failed/not_authorized status does not inject <role_mail_permission>', async () => {
    registerRole(['calendar']);
    enabledNativeRef.value = ['mail'];
    mailConnectorRef.value = {
      getCachedStatus: () => ({ connected: false, readiness: 'failed', errorCode: 'not_authorized', capabilities: [] }),
      getStatus: async () => ({ connected: false, readiness: 'failed', errorCode: 'not_authorized', capabilities: [] }),
    };
    const { service, startTask } = createCapturingService();

    await service.sendMessage({
      content: '存草稿 1',
      sessionId: SESSION,
      context: { preferredAgentId: ROLE },
    } as never);

    const runOptions = startTask.mock.calls[0]?.[3] as AgentRunOptions | undefined;
    expect((runOptions?.turnSystemContext ?? []).join('\n')).not.toContain('<role_mail_permission>');
  });

  it('enabled mail connector missing from ConnectorRegistry fails closed (no block)', async () => {
    registerRole(['calendar']);
    enabledNativeRef.value = ['mail'];
    mailConnectorRef.value = undefined;
    const { service, startTask } = createCapturingService();

    await service.sendMessage({
      content: '存草稿 1',
      sessionId: SESSION,
      context: { preferredAgentId: ROLE },
    } as never);

    const runOptions = startTask.mock.calls[0]?.[3] as AgentRunOptions | undefined;
    expect((runOptions?.turnSystemContext ?? []).join('\n')).not.toContain('<role_mail_permission>');
  });
});

describe('foreground connector authorization refresh', () => {
  const denied: ConnectorStatus = { connected: false, readiness: 'failed', errorCode: 'not_authorized', capabilities: [] };
  const prompt = '请在提醒事项中创建提醒，明早九点核对名单';

  function install(id = 'reminders', initial = denied) {
    enabledNativeRef.value = [id];
    let cached = initial;
    const getStatus = vi.fn(async (): Promise<ConnectorStatus> => {
      await Promise.resolve();
      cached = { connected: false, readiness: 'unchecked', capabilities: [] };
      return cached;
    });
    const ref = id === 'mail' ? mailConnectorRef : remindersRef;
    ref.value = { getCachedStatus: () => cached, getStatus };
    return getStatus;
  }

  async function run(entry: 'sendMessage' | 'interruptAndContinue', content = prompt) {
    const { service, startTask, interruptAndContinue } = createCapturingService();
    await service[entry]({ content, sessionId: SESSION } as never);
    const task = entry === 'sendMessage' ? startTask : interruptAndContinue;
    expect(task).toHaveBeenCalledOnce();
    return (task.mock.calls[0][3] as AgentRunOptions).allowedToolNames;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    enabledNativeRef.value = [];
    remindersRef.value = mailConnectorRef.value = undefined;
  });

  it.each(['sendMessage', 'interruptAndContinue'] as const)('%s restores reminders_create after a grant', async entry => {
    const probe = install();
    expect(await run(entry)).toContain('reminders_create');
    expect(probe).toHaveBeenCalledOnce();
  });

  it('restores mail_draft after a grant', async () => {
    const probe = install('mail');
    expect(await run('sendMessage', 'Draft an email about the trial')).toContain('mail_draft');
    expect(probe).toHaveBeenCalledOnce();
  });

  it.each(['denied', 'throw', 'timeout'])('sends with read access only on %s', async outcome => {
    const warn = vi.spyOn(logger, 'warn');
    const probe = install();
    if (outcome === 'denied') probe.mockResolvedValue(denied);
    if (outcome === 'throw') probe.mockRejectedValue(new Error('bridge unavailable'));
    if (outcome === 'timeout') probe.mockReturnValue(new Promise<ConnectorStatus>(() => {}));
    const tools = await run('sendMessage');
    expect(tools?.filter(name => name.startsWith('reminders'))).toEqual(['reminders']);
    expect(probe).toHaveBeenCalledOnce();
    if (outcome !== 'denied') {
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('reminders'), outcome === 'throw' ? 'bridge unavailable' : 'timeout');
    }
  });

  it.each([
    ['ready', { connected: true, readiness: 'ready', capabilities: [] }],
    ['unchecked', { connected: false, readiness: 'unchecked', capabilities: [] }],
    ['waiting', { ...denied, detailCode: 'awaiting_permission' }],
    ['other failure', { ...denied, errorCode: undefined }],
  ] satisfies [string, ConnectorStatus][])('does not probe %s', async (_, status) => {
    const probe = install('reminders', status);
    await run('sendMessage');
    expect(probe).not.toHaveBeenCalled();
  });

  it('skips unrelated turns and disabled connectors', async () => {
    const probe = install();
    await run('sendMessage', 'Summarize this document');
    enabledNativeRef.value = [];
    await run('sendMessage');
    expect(probe).not.toHaveBeenCalled();
  });
});
