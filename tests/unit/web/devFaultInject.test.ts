/**
 * Dev 包故障注入：从生产入口（webServer 启动路径调用的加载器函数 / makeAiSdkFetch /
 * electronFetch / 连接器注册表）驱动真编译产物 dist/web/dev-fault-inject.cjs。
 * 夹具是真模块（esbuild 现编），不是手搓 mock；Dev 槽身份只来自 CODE_AGENT_DATA_DIR 目录名。
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as esbuild from 'esbuild';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const warn = vi.hoisted(() => vi.fn());
vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() }),
}));
const axiosMock = vi.hoisted(() => vi.fn());
vi.mock('axios', () => ({
  default: Object.assign(axiosMock, { isCancel: () => false }),
}));

import {
  devAutomationWaitCommand,
  devFaultAfterListen,
  devFaultAtBoot,
} from '../../../src/host/services/infra/devFaultLoader';
import { makeAiSdkFetch } from '../../../src/host/model/adapters/aiSdkFetch';
import { electronFetch } from '../../../src/host/model/providers/providerHttp';
import { ConnectorRegistry } from '../../../src/host/connectors/registry';
import type { Connector } from '../../../src/host/connectors/base';
import { describeAppleScriptFailure } from '../../../src/host/connectors/native/osascript';
import { registerEnvAssistHandlers } from '../../../src/host/ipc/envAssist.ipc';
import { automationProbe, remindersDataAccess } from '../../../src/host/permissions/envAssist/probes/passiveProbes';
import type { PassiveBridge, RemindersDataBridge } from '../../../src/host/permissions/envAssist/probes/types';
import { APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS, AUTOMATION_BUNDLE_IDS } from '../../../src/shared/constants/envAssist';
import { publishEnvAssistToolNotice } from '../../../src/host/permissions/envAssist/toolNotice';
import { ipcHost, type HandlerFn } from '../../../src/host/platform';
import type { AgentEvent, Message } from '../../../src/shared/contract';

const noticeStore = vi.hoisted(() => ({
  messages: new Map<string, Message>(),
  events: [] as AgentEvent[],
}));
vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getMessages: async () => Array.from(noticeStore.messages.values(), (message) => structuredClone(message)),
    addMessageToSession: async (_sessionId: string, message: Message) => {
      noticeStore.messages.set(message.id, structuredClone(message));
    },
  }),
}));
vi.mock('../../../src/host/services/agentEngine/agentEngineEventSink', () => ({
  emitExternalAgentEvent: (_sessionId: string, event: AgentEvent) => { noticeStore.events.push(event); },
}));
vi.mock('../../../src/host/permissions/envAssist/settingsPane', () => ({
  canOpenEnvSettings: () => true,
  openEnvSettings: async () => true,
}));
vi.mock('../../../src/host/permissions/envAssist/shellBridge/client', () => ({
  canRequestEnvGrant: async () => true,
  resolveShellBridgeClientFromEnv: () => null,
}));

const MODULE_PATH = path.join(process.cwd(), 'dist/web/dev-fault-inject.cjs');
let hadModule = false;
let tmp: string;
let devDir: string;
let prodDir: string;
const savedEnv = { ...process.env };

function useFault(value: string | undefined, dataDir: string): void {
  if (value === undefined) delete process.env.NEO_DEV_FAULT;
  else process.env.NEO_DEV_FAULT = value;
  process.env.CODE_AGENT_DATA_DIR = dataDir;
}

function injectedLines(): string[] {
  return warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('dev_fault_inject'));
}

beforeAll(() => {
  hadModule = fs.existsSync(MODULE_PATH);
  // 每次现编，避免读到上一次构建留下的旧产物
  esbuild.buildSync({
    entryPoints: ['src/web/devFaultInject.ts'], outfile: MODULE_PATH,
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'error',
  });
});

afterAll(() => {
  if (!hadModule) fs.rmSync(MODULE_PATH, { force: true });
});

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-fault-'));
  devDir = path.join(tmp, '.code-agent-dev2');
  prodDir = path.join(tmp, '.code-agent');
  fs.mkdirSync(devDir);
  fs.mkdirSync(prodDir);
  warn.mockClear();
  axiosMock.mockReset();
  axiosMock.mockResolvedValue({ status: 200, headers: {}, data: '{}' });
});

afterEach(() => {
  process.env = { ...savedEnv };
  fs.rmSync(tmp, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('webserver_exit_once', () => {
  it('Dev 槽：listen 后退出一次，写状态文件与一行日志；再启动不复发', () => {
    vi.useFakeTimers();
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    useFault('webserver_exit_once', devDir);
    devFaultAfterListen();
    vi.advanceTimersByTime(10_000);
    expect(exit).toHaveBeenCalledWith(1);
    expect(injectedLines()).toHaveLength(1);
    expect(injectedLines()[0]).toContain('webserver_exit_once');
    expect(fs.existsSync(path.join(devDir, 'dev-fault/exit_once.done'))).toBe(true);
    exit.mockClear();
    devFaultAfterListen();
    vi.advanceTimersByTime(10_000);
    expect(exit).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});

describe('webserver_boot_fail:N', () => {
  it('前 N 次启动退出，第 N+1 次正常且计数复位', () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    useFault('webserver_boot_fail:3', devDir);
    const counter = path.join(devDir, 'dev-fault/boot_fail.count');
    exit.mockImplementation((() => { throw new Error('process.exit'); }) as never);
    for (let boot = 1; boot <= 3; boot += 1) {
      expect(() => devFaultAtBoot()).toThrow('process.exit');
      expect(fs.readFileSync(counter, 'utf8')).toBe(String(boot));
    }
    expect(exit).toHaveBeenCalledTimes(3);
    expect(injectedLines()).toHaveLength(3);
    devFaultAtBoot();
    expect(exit).toHaveBeenCalledTimes(3);
    expect(fs.readFileSync(counter, 'utf8')).toBe('0');
  });

  it('与 webserver_exit_once 同列：exit_once 触发前不连败', () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    useFault('webserver_exit_once,webserver_boot_fail:2', devDir);
    devFaultAtBoot();
    expect(exit).not.toHaveBeenCalled();
    exit.mockImplementation((() => { throw new Error('process.exit'); }) as never);
    fs.mkdirSync(path.join(devDir, 'dev-fault'), { recursive: true });
    fs.writeFileSync(path.join(devDir, 'dev-fault/exit_once.done'), '1');
    expect(() => devFaultAtBoot()).toThrow('process.exit');
    expect(exit).toHaveBeenCalledTimes(1);
  });
});

describe('offline', () => {
  it('makeAiSdkFetch 对外部地址抛离线网络错误并留痕，请求不发出；本机回环放行', async () => {
    useFault('offline', devDir);
    const fetchFn = makeAiSdkFetch('xiaomi');
    await expect(fetchFn('https://api.example.com/v1/chat/completions', { method: 'POST', body: '{}' }))
      .rejects.toMatchObject({ code: 'ENOTFOUND' });
    expect(axiosMock).not.toHaveBeenCalled();
    expect(injectedLines()).toHaveLength(1);
    expect(injectedLines()[0]).toContain('offline');
    await fetchFn('http://127.0.0.1:11434/v1/chat', { method: 'POST', body: '{}' });
    expect(axiosMock).toHaveBeenCalledTimes(1);
  });

  it('electronFetch 同样失败', async () => {
    useFault('offline', devDir);
    await expect(electronFetch('https://api.example.com/x', { method: 'GET' }))
      .rejects.toThrow(/Network request failed/);
    expect(axiosMock).not.toHaveBeenCalled();
    expect(injectedLines()[0]).toContain('offline');
  });
});

describe('connector_auth_invalid', () => {
  function stubMail(): Connector {
    return {
      id: 'mail', label: 'Mail', capabilities: ['list_accounts'],
      getStatus: async () => ({ connected: true, readiness: 'ready', capabilities: ['list_accounts'] }),
      execute: async () => ({ data: [] }),
    };
  }

  it('默认 mail：execute 抛授权被拒（AppleScript 同形），getStatus 报 not_authorized；其他连接器不受影响', async () => {
    useFault('connector_auth_invalid', devDir);
    const registry = new ConnectorRegistry('darwin');
    registry.register(stubMail());
    registry.register({ ...stubMail(), id: 'calendar' });
    const mail = registry.get('mail')!;
    await expect(mail.execute('list_accounts', {})).rejects.toMatchObject({ stderr: expect.stringContaining('-1743') });
    expect(await mail.getStatus()).toMatchObject({ connected: false, readiness: 'failed', errorCode: 'not_authorized' });
    await expect(registry.get('calendar')!.execute('x', {})).resolves.toEqual({ data: [] });
    expect(injectedLines().length).toBeGreaterThanOrEqual(2);
    expect(injectedLines()[0]).toContain('connector_auth_invalid');
  });

  it('releases an already wrapped connector without rebuilding the registry', async () => {
    useFault('connector_auth_invalid:mail', devDir);
    const registry = new ConnectorRegistry('darwin');
    registry.register({ ...stubMail(), getCachedStatus: () => ({ connected: true, capabilities: [] }) });
    const mail = registry.get('mail')!;
    const execute = mail.execute;
    const cached = mail.getCachedStatus!;
    await expect(execute('list_accounts', {})).rejects.toMatchObject({ stderr: expect.stringContaining('-1743') });
    expect(cached()).toMatchObject({ connected: false });
    fs.mkdirSync(path.join(devDir, 'dev-fault'), { recursive: true });
    fs.writeFileSync(path.join(devDir, 'dev-fault', 'connector_auth.release'), '');
    await expect(execute('list_accounts', {})).resolves.toEqual({ data: [] });
    await expect(mail.getStatus()).resolves.toMatchObject({ connected: true });
    expect(cached()).toMatchObject({ connected: true });
  });

  it('指定 id：connector_auth_invalid:reminders 只改 reminders，报 Reminders', async () => {
    useFault('connector_auth_invalid:reminders', devDir);
    const registry = new ConnectorRegistry('darwin');
    registry.register(stubMail());
    registry.register({ ...stubMail(), id: 'reminders' });
    await expect(registry.get('mail')!.execute('x', {})).resolves.toEqual({ data: [] });
    await expect(registry.get('reminders')!.execute('x', {})).rejects.toMatchObject({ stderr: expect.stringContaining('Reminders') });
  });

  it('simulates Photos refusal without exposing the process error in its status', async () => {
    useFault('connector_auth_invalid:photos', devDir);
    const registry = new ConnectorRegistry('darwin');
    registry.configure(['photos']);
    const photos = registry.get('photos')!;
    await expect(photos.execute('export_photos', { album: 'Test album' })).rejects.toMatchObject({
      stderr: 'Not authorized to send Apple events to Photos. (-1743)',
    });
    const status = await photos.getStatus();
    expect(status).toMatchObject({ connected: false, readiness: 'failed', detailCode: 'photos_failed' });
    expect(status.error).toBeUndefined();
    expect(injectedLines()).toContain('dev_fault_inject connector_auth_invalid photos');
  });

  it('keeps the Mail authorization action on passive recheck until the fault is cleared', async () => {
    useFault('connector_auth_invalid:mail', devDir);
    noticeStore.messages.clear();
    noticeStore.events.length = 0;
    const registry = new ConnectorRegistry('darwin');
    registry.configure(['mail']);
    const failure: unknown = await registry.get('mail')?.execute('list_messages', {}).catch((error: unknown) => error);
    expect(failure).toMatchObject({ stderr: 'Not authorized to send Apple events to Mail. (-1743)' });
    const { code, message } = describeAppleScriptFailure('Mail', failure);
    await publishEnvAssistToolNotice({
      toolName: 'mail', result: { success: false, error: message, metadata: { code } },
      sessionId: 'session', runId: 'run', onEvent: (event) => noticeStore.events.push(event),
    });

    const noticeId = 'run|perm_automation|mail';
    const messageId = `env-assist:${noticeId}`;
    const stored = () => noticeStore.messages.get(messageId)?.metadata?.envAssist;
    const denied = { phase: 'needs_user', sentenceKey: 'env.sentence.mailDenied',
      action: { kind: 'open_settings_pane', labelKey: 'env.allow.openSettings', payload: { pane: 'automation' } } };
    expect(stored()).toMatchObject(denied);
    let handler!: HandlerFn;
    vi.spyOn(ipcHost, 'handle').mockImplementation((_channel, fn) => { handler = fn; });
    const readAutomation = vi.fn(async (_bundleId: string, _askUser: false) => 0 as const);
    registerEnvAssistHandlers({
      available: () => true,
      open: async () => true,
      findNotice: async (id) => noticeStore.messages.get(`env-assist:${id}`)?.metadata?.envAssist,
      passiveBridge: {
        AXIsProcessTrusted: async () => false,
        CGPreflightScreenCaptureAccess: async () => false,
        IOHIDCheckAccess: async () => 1,
        AEDeterminePermissionToAutomateTarget: readAutomation,
        EKAuthorizationStatusForEvents: async () => 0,
      },
    });
    const recheck = async () => {
      const response = await handler({} as never, { action: 'recheck', payload: { noticeId } });
      const events = noticeStore.events.filter((event) => event.type === 'env_assist_notice');
      console.info(JSON.stringify({ response, message: noticeStore.messages.get(messageId), events, passiveReads: readAutomation.mock.calls }));
      return response;
    };

    const faultResponse = await recheck();
    const faultLog = injectedLines();
    for (const line of faultLog) console.info(line);
    expect(faultResponse).toMatchObject({ data: { status: 'checked', outcome: { status: 'denied' }, notice: denied } });
    expect(stored()).toMatchObject(denied);
    expect(readAutomation).not.toHaveBeenCalled();
    expect(faultLog).toEqual([
      'dev_fault_inject connector_auth_invalid mail',
      'dev_fault_inject connector_auth_invalid mail passive_automation_denied', // publish
      'dev_fault_inject connector_auth_invalid mail passive_automation_denied', // recheck
    ]);
    expect(noticeStore.events.filter((event) => event.type === 'env_assist_notice'))
      .toEqual([{ type: 'env_assist_notice', data: stored() }]);

    useFault(undefined, devDir);
    expect(await recheck()).toMatchObject({ data: { status: 'checked', outcome: { status: 'granted' } } });
    expect(readAutomation).toHaveBeenCalledWith('com.apple.mail', false);
    expect(stored()).toMatchObject({ phase: 'resolved', doneKey: 'env.done.mail' });
    expect(stored()?.action).toBeUndefined();
    expect(noticeStore.events.at(-1)).toEqual({ type: 'env_assist_notice', data: stored() });
    expect(injectedLines()).toEqual(faultLog);
  });

  it('不支持的 id（日历走 EventKit）：不改连接器，只留一行 unsupported 日志', async () => {
    useFault('connector_auth_invalid:calendar', devDir);
    const registry = new ConnectorRegistry('darwin');
    registry.register({ ...stubMail(), id: 'calendar' });
    await expect(registry.get('calendar')!.execute('x', {})).resolves.toEqual({ data: [] });
    await registry.get('calendar')!.getStatus();
    expect(injectedLines()).toEqual([expect.stringContaining('unsupported:calendar')]);
  });
});

describe('connector_auth_pending', () => {
  it.each(['mail', 'reminders', 'photos'] as const)('only simulates an unanswered %s dialog in a Dev data directory', async (id) => {
    const read = vi.fn(async () => 0 as const);
    const bridge = { AEDeterminePermissionToAutomateTarget: read } as unknown as PassiveBridge;
    const bundle = AUTOMATION_BUNDLE_IDS[id];
    const other = AUTOMATION_BUNDLE_IDS[id === 'mail' ? 'reminders' : 'mail'];
    const probe = automationProbe(bridge, bundle);
    const waitCommand = () => devAutomationWaitCommand(bundle, APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS);
    useFault(`connector_auth_pending:${id}`, devDir);
    await expect(probe()).resolves.toEqual({ status: 'undecided' });
    expect(read).not.toHaveBeenCalled();
    expect(waitCommand()).toEqual(['/bin/sleep', ['91']]);
    expect(devAutomationWaitCommand(other, APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS)).toBeUndefined();
    await expect(automationProbe(bridge, other)()).resolves.toEqual({ status: 'granted' });
    expect(injectedLines()).toEqual([`dev_fault_inject connector_auth_pending ${id}`]);

    fs.mkdirSync(path.join(devDir, 'dev-fault'), { recursive: true });
    fs.writeFileSync(path.join(devDir, 'dev-fault', 'connector_auth.release'), '');
    await expect(probe()).resolves.toEqual({ status: 'granted' });
    expect(waitCommand()).toBeUndefined();

    useFault(`connector_auth_pending:${id}`, prodDir);
    await expect(probe()).resolves.toEqual({ status: 'granted' });
    expect(read).toHaveBeenCalledWith(bundle, false);
    expect(waitCommand()).toBeUndefined();
    useFault(undefined, devDir);
    expect(waitCommand()).toBeUndefined();
    await expect(probe()).resolves.toEqual({ status: 'granted' });
  });
});

describe('connector_auth_pending:reminders_data', () => {
  it('leaves Automation allowed and simulates only the second dialog, in a Dev data directory', async () => {
    const readData = vi.fn(async () => 3 as const);
    const bridge = { AEDeterminePermissionToAutomateTarget: vi.fn(async () => 0 as const), EKAuthorizationStatusForReminders: readData } as unknown as PassiveBridge & RemindersDataBridge;
    const waitCommand = (id: 'mail' | 'reminders') => devAutomationWaitCommand(AUTOMATION_BUNDLE_IDS[id], APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS);
    useFault('connector_auth_pending:reminders_data', devDir);
    await expect(automationProbe(bridge, AUTOMATION_BUNDLE_IDS.reminders)()).resolves.toEqual({ status: 'granted' });
    expect(bridge.AEDeterminePermissionToAutomateTarget).not.toHaveBeenCalled();
    await expect(remindersDataAccess(bridge)).resolves.toBe('undecided');
    expect(readData).not.toHaveBeenCalled();
    expect(waitCommand('reminders')).toEqual(['/bin/sleep', ['91']]);
    expect(waitCommand('mail')).toBeUndefined();
    expect(injectedLines()).toEqual(['dev_fault_inject connector_auth_pending reminders_data']);

    for (const [spec, dir] of [['connector_auth_pending:reminders_data', prodDir], [undefined, devDir]] as const) {
      useFault(spec, dir);
      await expect(remindersDataAccess(bridge)).resolves.toBe('granted');
      expect(waitCommand('reminders')).toBeUndefined();
    }
  });

  it('the first-dialog fault does not touch the second reading', async () => {
    useFault('connector_auth_pending:reminders', devDir);
    await expect(remindersDataAccess({ EKAuthorizationStatusForReminders: async () => 3 })).resolves.toBe('granted');
  });
});

describe('非 Dev 槽数据目录：同一环境变量不起作用', () => {
  it('四种故障全部无效果、无日志', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    vi.useFakeTimers();
    useFault('webserver_exit_once,webserver_boot_fail:3,offline,connector_auth_invalid', prodDir);
    devFaultAtBoot();
    devFaultAfterListen();
    vi.advanceTimersByTime(10_000);
    vi.useRealTimers();
    await makeAiSdkFetch('xiaomi')('https://api.example.com/v1', { method: 'POST', body: '{}' });
    expect(axiosMock).toHaveBeenCalledTimes(1);
    const registry = new ConnectorRegistry('darwin');
    registry.register({
      id: 'mail', label: 'Mail', capabilities: [],
      getStatus: async () => ({ connected: true, capabilities: [] }),
      execute: async () => ({ data: 'ok' }),
    });
    await expect(registry.get('mail')!.execute('x', {})).resolves.toEqual({ data: 'ok' });
    expect(exit).not.toHaveBeenCalled();
    expect(injectedLines()).toHaveLength(0);
    expect(fs.existsSync(path.join(prodDir, 'dev-fault'))).toBe(false);
  });
});
