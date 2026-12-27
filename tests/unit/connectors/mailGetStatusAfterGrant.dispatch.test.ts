// Post-grant native Mail get_status readiness refresh and non-reconnect guidance through both protocol dispatch paths.
// The connector, tool module, status formatter, and dispatch wrapper are real; only OS process and shell-bridge seams are stubbed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS, AUTOMATION_BUNDLE_IDS } from '../../../src/shared/constants/envAssist';
import { getConnectorRegistry } from '../../../src/host/connectors';
import type { Connector, ConnectorStatus } from '../../../src/host/connectors/base';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { getToolResolver } from '../../../src/host/tools/dispatch/toolResolver';
import { executePocToolViaProtocol } from '../../../src/host/tools/dispatch/shadowAdapter';
import { mailSchema } from '../../../src/host/tools/modules/connectors/mail.schema';
import type { ToolContext, ToolExecutionResult } from '../../../src/host/tools/types';

interface ScriptPlan {
  delayMs?: number;
  stdout?: string;
  error?: Error;
  onSettle?: () => void;
  gate?: Promise<void>;
}

const seam = vi.hoisted(() => ({
  language: 'zh' as 'zh' | 'en',
  bridgeEnabled: true,
  automationCode: 0 as 0 | -1743 | -1744 | -600,
  script: { stdout: 'Work\nPersonal' } as ScriptPlan,
  observedExec: [] as Array<{ cmd: string; timeout: number | undefined }>,
  passiveCalls: [] as string[],
}));

function execFileStub(
  cmd: string,
  args: string[],
  optionsOrCb: { timeout?: number } | ((err: unknown, res?: { stdout: string; stderr: string }) => void),
  maybeCb?: (err: unknown, res?: { stdout: string; stderr: string }) => void,
) {
  const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb!;
  const options = typeof optionsOrCb === 'function' ? {} : optionsOrCb;
  if (cmd !== 'osascript') {
    cb(null, { stdout: '', stderr: '' });
    return {};
  }
  seam.observedExec.push({ cmd, timeout: options.timeout });
  const plan = seam.script;
  const delayMs = plan.delayMs ?? 0;

  if (options.timeout !== undefined && delayMs >= options.timeout) {
    setTimeout(() => {
      plan.onSettle?.();
      cb(
        Object.assign(new Error(`Command failed: osascript ${args.join(' ')}`), {
          killed: true,
          signal: 'SIGTERM',
        }),
      );
    }, options.timeout);
    return {};
  }

  const settle = () => {
    plan.onSettle?.();
    if (plan.error) cb(plan.error);
    else cb(null, { stdout: plan.stdout ?? '', stderr: '' });
  };

  if (plan.gate) {
    void plan.gate.then(settle);
  } else if (delayMs > 0) {
    setTimeout(settle, delayMs);
  } else {
    settle();
  }
  return {};
}

vi.mock('child_process', async (orig) => ({
  ...(await orig<typeof import('child_process')>()),
  execFile: execFileStub,
}));

vi.mock('../../../src/host/permissions/envAssist/shellBridge/client', async (orig) => ({
  ...(await orig<typeof import('../../../src/host/permissions/envAssist/shellBridge/client')>()),
  resolveShellBridgeClientFromEnv: () => (seam.bridgeEnabled
    ? {
      post: async (path: string, body?: Record<string, unknown>) => {
        if (path === '/v1/passive/automation') {
          const target = String(body?.targetBundleId ?? '');
          seam.passiveCalls.push(target);
          return { code: seam.automationCode };
        }
        throw new Error(`Unexpected bridge path: ${path}`);
      },
    }
    : null),
}));

vi.mock('../../../src/host/config/hostUiLocale', () => ({
  getHostUiLocale: () => seam.language,
}));

import { mailConnector, resetMailConnectorReadiness } from '../../../src/host/connectors/native/mail';

const paths = ['resolver', 'adapter'] as const;

async function dispatchMail(path: (typeof paths)[number], args: Record<string, unknown>): Promise<ToolExecutionResult> {
  const requestPermission = vi.fn(async () => true);
  const abortSignal = new AbortController().signal;
  return path === 'resolver'
    ? getToolResolver().execute(mailSchema.name, args, {
      workingDirectory: process.cwd(), currentToolCallId: `mail-${path}`, abortSignal, requestPermission,
    } as unknown as ToolContext)
    : executePocToolViaProtocol({
      toolName: mailSchema.name, params: args, workingDirectory: process.cwd(), requestPermission, abortSignal,
    });
}

const platformDesc = Object.getOwnPropertyDescriptor(process, 'platform');

describe('mail get_status after Automation grant through real protocol dispatch', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    seam.language = 'zh';
    seam.bridgeEnabled = true;
    seam.automationCode = 0;
    seam.script = { stdout: 'Work\nPersonal' };
    seam.observedExec = [];
    seam.passiveCalls = [];
    resetMailConnectorReadiness();

    const registry = getProtocolRegistry();
    if (!registry.has(mailSchema.name)) {
      registry.register(mailSchema, async () => (await import('../../../src/host/tools/modules/connectors/mail')).mailModule);
    }
    const connectors = getConnectorRegistry();
    connectors.configure([]);
    connectors.register(mailConnector);
  });

  afterEach(() => {
    vi.useRealTimers();
    if (platformDesc) Object.defineProperty(process, 'platform', platformDesc);
    resetMailConnectorReadiness();
    getConnectorRegistry().configure([]);
  });

  it.each(paths)('%s promotes unchecked -> granted passively with zero subprocesses and no reconnect rewrite', async (path) => {
    seam.automationCode = 0;

    const result = await dispatchMail(path, { action: 'get_status' });

    expect(result.error).toBeUndefined();
    expect(result).toMatchObject({ success: true });
    expect(result.metadata?.status).toMatchObject({
      connected: true,
      readiness: 'ready',
      detailCode: 'ready',
      noAccessibleItems: false,
    });
    expect(result.output).toContain('Mail is connected.');
    expect(result.output).not.toMatch(/重新连接|Reconnect|Capability Hub|能力中心/);
    expect(String(result.metadata?.modelGuidance ?? '')).not.toMatch(/重新连接|Reconnect|Capability Hub|能力中心/);
    expect(result.metadata?.modelGuidanceReplacesOutput).toBeUndefined();
    expect(seam.passiveCalls).toEqual([AUTOMATION_BUNDLE_IDS.mail]);
    expect(seam.observedExec).toEqual([]);
  });

  it('preserves mailProbeListEmpty when already ready and passive status remains granted', async () => {
    seam.script = { stdout: '' };
    await mailConnector.execute('probe_access', {});
    seam.observedExec = [];

    const status = await mailConnector.getStatus();

    expect(status).toMatchObject({
      connected: true,
      readiness: 'ready',
      detailCode: 'ready',
      noAccessibleItems: true,
    });
    expect(seam.observedExec).toEqual([]);
  });

  it.each(paths)('%s promotes automation_not_authorized -> granted passively and clears reconnect/denial state', async (path) => {
    seam.automationCode = -1743;
    const denied = await dispatchMail(path, { action: 'get_status' });
    expect(denied.success).toBe(true);
    expect(denied.metadata?.status).toMatchObject({
      connected: false,
      readiness: 'failed',
      detailCode: 'automation_not_authorized',
      errorCode: 'not_authorized',
    });
    expect(denied.output).toContain('系统设置 > 隐私与安全性 > 自动化');
    expect(String(denied.metadata?.modelGuidance ?? '')).not.toMatch(/重新连接|Reconnect/);
    expect(seam.observedExec).toEqual([]);

    seam.automationCode = 0;
    const promoted = await dispatchMail(path, { action: 'get_status' });

    expect(promoted.success).toBe(true);
    expect(promoted.metadata?.status).toMatchObject({
      connected: true,
      readiness: 'ready',
      detailCode: 'ready',
      noAccessibleItems: false,
    });
    expect(promoted.output).toContain('Mail is connected.');
    expect(String(promoted.metadata?.modelGuidance ?? '')).not.toMatch(/重新连接|Reconnect|Capability Hub|能力中心/);
    expect(seam.observedExec).toEqual([]);
  });

  it.each(paths)('%s keeps non-granted timeout as retry guidance (never reconnect) and promotes timeout -> granted passively', async (path) => {
    vi.useFakeTimers();
    seam.automationCode = -1744;
    // No affirmative evidence of a still-unanswered dialog after the kill: keep the ordinary timeout path.
    seam.script = { delayMs: APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS + 5_000, onSettle: () => { seam.automationCode = -600; } };

    const probeErr = mailConnector.execute('probe_access', {}).then(
      () => null,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS);
    expect(await probeErr).toMatchObject({ killed: true, signal: 'SIGTERM' });

    seam.observedExec = [];
    const timedOut = await dispatchMail(path, { action: 'get_status' });
    expect(timedOut.success).toBe(true);
    expect(timedOut.metadata?.status).toMatchObject({
      connected: false,
      readiness: 'failed',
      detailCode: 'timeout',
    });
    expect(timedOut.output).toContain('没有及时响应');
    expect(timedOut.output).not.toMatch(/重新连接|Reconnect|Capability Hub|能力中心/);
    expect(String(timedOut.metadata?.modelGuidance ?? '')).toContain('Do not suggest reconnecting it.');
    expect(String(timedOut.metadata?.modelGuidance ?? '')).not.toMatch(/重新连接|Reconnect|Capability Hub|能力中心/);
    expect(timedOut.metadata?.modelGuidanceReplacesOutput).toBeUndefined();
    expect(seam.observedExec).toEqual([]);

    seam.automationCode = 0;
    const promoted = await dispatchMail(path, { action: 'get_status' });
    expect(promoted.success).toBe(true);
    expect(promoted.metadata?.status).toMatchObject({
      connected: true,
      readiness: 'ready',
      detailCode: 'ready',
      noAccessibleItems: false,
    });
    expect(promoted.output).toContain('Mail is connected.');
    expect(String(promoted.metadata?.modelGuidance ?? '')).not.toMatch(/重新连接|Reconnect|Capability Hub|能力中心/);
    expect(seam.observedExec).toEqual([]);
  });

  it.each(paths)('%s forwards awaiting_permission on a real Mail tool dispatch', async (path) => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 0, path === 'resolver' ? 1 : 2));
    seam.automationCode = -1744;
    seam.script = { delayMs: APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS + 5_000 };
    const read = dispatchMail(path, { action: 'list_messages', limit: 3 });
    await vi.advanceTimersByTimeAsync(APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS);
    const result = await read;
    expect(result).toMatchObject({ success: false, metadata: { code: 'awaiting_permission' } });
    expect(result.error).not.toMatch(/timeout|did not respond|超时|Capability Hub|重新连接/i);
    expect(seam.observedExec).toEqual([{ cmd: 'osascript', timeout: APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS }]);
  });

  it.each(paths)('%s does not promote an already-granted Mail hang timeout to ready on passive granted refresh', async (path) => {
    vi.useFakeTimers();
    seam.automationCode = 0;
    seam.script = { delayMs: APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS + 5_000 };

    const probeErr = mailConnector.execute('probe_access', {}).then(
      () => null,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS);
    expect(await probeErr).toMatchObject({ killed: true, signal: 'SIGTERM' });

    seam.observedExec = [];
    const stillTimedOut = await dispatchMail(path, { action: 'get_status' });
    expect(stillTimedOut.success).toBe(true);
    expect(stillTimedOut.metadata?.status).toMatchObject({
      connected: false,
      readiness: 'failed',
      detailCode: 'timeout',
    });
    expect(stillTimedOut.output).toContain('没有及时响应');
    expect(String(stillTimedOut.metadata?.modelGuidance ?? '')).toContain('Do not suggest reconnecting it.');
    expect(seam.observedExec).toEqual([]);

    vi.useRealTimers();
    seam.script = { stdout: 'Work\nPersonal' };
    const retriedRead = await dispatchMail(path, { action: 'list_accounts' });
    expect(retriedRead.success).toBe(true);
    const recovered = await dispatchMail(path, { action: 'get_status' });
    expect(recovered.success).toBe(true);
    expect(recovered.metadata?.status).toMatchObject({
      connected: true,
      readiness: 'ready',
      detailCode: 'ready',
      noAccessibleItems: false,
    });
  });

  it.each(paths)('%s deduplicates a single probe_access when mail get_status starts unchecked while Mail was closed (-600) and launches on probe', async (path) => {
    seam.automationCode = -600;
    const gate = Promise.withResolvers<void>();
    seam.script = {
      stdout: '163',
      gate: gate.promise,
      onSettle: () => {
        seam.automationCode = 0;
      },
    };

    const calls = [
      dispatchMail(path, { action: 'get_status' }),
      dispatchMail(path, { action: 'get_status' }),
    ];
    try {
      await vi.waitFor(() => expect(seam.observedExec).toHaveLength(1));
    } finally {
      gate.resolve();
    }

    const results = await Promise.all(calls);
    expect(seam.observedExec).toHaveLength(1);
    for (const result of results) {
      expect(result.success).toBe(true);
      expect(result.metadata?.status).toMatchObject({
        connected: true,
        readiness: 'ready',
        detailCode: 'ready',
      });
      expect(result.output).toContain('Mail is connected.');
      expect(String(result.metadata?.modelGuidance ?? '')).not.toMatch(/重新连接|Reconnect|Capability Hub|能力中心/);
    }
  });

  it.each(paths)('%s does not probe when a prior ready check is withheld after Mail quit (-600)', async (path) => {
    seam.automationCode = 0;
    await mailConnector.execute('probe_access', {});
    expect(mailConnector.getCachedStatus!()).toMatchObject({ connected: true, readiness: 'ready', detailCode: 'ready' });

    seam.observedExec = [];
    seam.automationCode = -600;
    seam.script = { stdout: '163' };

    const first = await dispatchMail(path, { action: 'get_status' });
    const second = await dispatchMail(path, { action: 'get_status' });

    expect(seam.observedExec).toEqual([]);
    for (const result of [first, second]) {
      expect(result.error).toBeUndefined();
      expect(result.success).toBe(true);
      expect(result.metadata?.status).toMatchObject({
        connected: false,
        readiness: 'unchecked',
        detailCode: 'unchecked',
      });
      expect(result.output).toContain('还没检查邮件的访问权限');
      expect(String(result.metadata?.modelGuidance ?? '')).not.toMatch(/重新连接|Reconnect/);
    }

    seam.script = {
      stdout: '163',
      onSettle: () => {
        seam.automationCode = 0;
      },
    };
    await mailConnector.execute('probe_access', {});
    expect(seam.observedExec).toEqual([{ cmd: 'osascript', timeout: APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS }]);
    expect(mailConnector.getCachedStatus!()).toMatchObject({ connected: true, readiness: 'ready' });
  });

  it.each(paths)('%s routes remaining unchecked mail status to mailUnchecked Check guidance instead of reconnectExit', async (path) => {
    const unchecked: ConnectorStatus = {
      connected: false,
      readiness: 'unchecked',
      detailCode: 'unchecked',
      capabilities: ['get_status', 'list_mailboxes'],
    };
    const exec = vi.fn<Connector['execute']>().mockResolvedValue({ data: unchecked });
    const connectors = getConnectorRegistry();
    connectors.configure([]);
    connectors.register({
      id: 'mail',
      label: 'Mail',
      capabilities: unchecked.capabilities,
      getCachedStatus: () => unchecked,
      getStatus: async () => unchecked,
      execute: exec,
    });

    const result = await dispatchMail(path, { action: 'get_status' });

    expect(result.error).toBeUndefined();
    expect(result).toMatchObject({ success: true });
    expect(exec.mock.calls).toEqual([
      ['get_status', { action: 'get_status' }],
      ['probe_access', {}],
      ['get_status', { action: 'get_status' }],
    ]);
    expect(result.output).toBe('还没检查邮件的访问权限，请在能力中心 > 连接器点‘检查’并按提示授权。');
    expect(String(result.metadata?.modelGuidance ?? '')).toContain('还没检查邮件的访问权限，请在能力中心 > 连接器点‘检查’并按提示授权。');
    expect(String(result.metadata?.modelGuidance ?? '')).toContain('action: Check and authorize when prompted');
    expect(String(result.metadata?.modelGuidance ?? '')).not.toMatch(/重新连接|Reconnect/i);

    seam.language = 'en';
    const enResult = await dispatchMail(path, { action: 'get_status' });
    expect(enResult.success).toBe(true);
    expect(enResult.output).toBe('Neo has not checked access to Mail. Select Check in Capability Hub > Connectors and follow the prompts.');
    expect(String(enResult.metadata?.modelGuidance ?? '')).not.toMatch(/reconnect/i);
  });
});
