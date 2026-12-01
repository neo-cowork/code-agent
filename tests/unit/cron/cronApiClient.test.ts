import { describe, expect, it, vi } from 'vitest';
import type { CronJobDefinition } from '../../../src/shared/contract/cron';
import {
  buildCronApiAddParams,
  buildCronApiUpdateParams,
  CronApiClient,
  cloudRunToExecution,
} from '../../../src/host/cron/cronApiClient';

function cloudJob(): CronJobDefinition {
  return {
    id: 'local-job-1',
    name: 'Cloud digest',
    description: 'Summarize the queue',
    runsOn: 'cloud',
    scheduleType: 'every',
    schedule: { type: 'every', interval: 2, unit: 'hours', startAt: 1_800_000 },
    action: { type: 'agent', agentType: 'default', prompt: 'Summarize the queue.' },
    enabled: true,
    timeout: 120_000,
    createdAt: 1,
    updatedAt: 2,
  };
}

describe('CronApiClient request contract', () => {
  it('passes the constructed add params through with the cloud agent guard and allowlist', async () => {
    const job = cloudJob();
    const addParams = buildCronApiAddParams(job);
    const payload = addParams.payload as { kind: string; message: string; toolsAllow: string[]; timeoutSeconds?: number };
    expect(payload.kind).toBe('agentTurn');
    expect(payload.toolsAllow).toEqual(['web_search', 'web_fetch']);
    expect(payload.timeoutSeconds).toBe(120);
    expect(payload.message).toMatch(/^Important: This task runs unattended in Neo's cloud/);
    expect(payload.message).toContain("nobody can approve anything");
    expect(payload.message).toContain("run on the user's computer");
    expect(payload.message.endsWith('\n\nSummarize the queue.')).toBe(true);

    const expected = {
      declarationKey: 'neo:local-job-1',
      name: 'Cloud digest',
      description: 'Summarize the queue',
      enabled: true,
      schedule: { kind: 'every', everyMs: 7_200_000, anchorMs: 1_800_000 },
      sessionTarget: 'isolated',
      wakeMode: 'now',
      payload,
      delivery: { mode: 'none' },
    };
    expect(addParams).toEqual(expected);
    expect(buildCronApiUpdateParams(job, 'remote-1')).toEqual({
      id: 'remote-1',
      patch: Object.fromEntries(Object.entries(expected).filter(([key]) => key !== 'declarationKey')),
    });

    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(init?.method).toBe('POST');
      expect(JSON.parse(String(init?.body))).toEqual(expected);
      return new Response(JSON.stringify({ ok: true, result: { id: 'remote-1' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    const client = new CronApiClient(
      () => ({ baseUrl: 'https://cron.example.test/', token: 'secret-token' }),
      fetchMock as typeof fetch,
    );

    await expect(client.addJob(addParams)).resolves.toBe('remote-1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('adds toolsAllow and the unattended guard block for tool actions in add and update params', () => {
    const toolJob: CronJobDefinition = {
      ...cloudJob(),
      action: { type: 'tool', toolName: 'web_fetch', parameters: { url: 'https://example.com' } },
    };

    const addPayload = buildCronApiAddParams(toolJob).payload as Record<string, unknown>;
    const updatePatch = buildCronApiUpdateParams(toolJob, 'remote-2').patch as Record<string, unknown>;
    const updatePayload = updatePatch.payload as Record<string, unknown>;

    for (const payload of [addPayload, updatePayload]) {
      expect(payload.kind).toBe('agentTurn');
      expect(payload.toolsAllow).toEqual(['web_search', 'web_fetch']);
      expect(typeof payload.message).toBe('string');
      expect(payload.message).toMatch(/^Important: This task runs unattended in Neo's cloud/);
      expect(payload.message).toContain('Call the web_fetch tool exactly once with these JSON arguments:');
      expect(payload.message).toContain('{"url":"https://example.com"}');
      expect(payload.message).toContain('Return the tool result.');
    }
  });

  it('leaves shell and webhook command payloads unchanged without toolsAllow or agent guard', () => {
    const shellJob: CronJobDefinition = {
      ...cloudJob(),
      action: { type: 'shell', command: 'echo hello', cwd: '/tmp' },
    };
    const webhookJob: CronJobDefinition = {
      ...cloudJob(),
      action: { type: 'webhook', method: 'POST', url: 'https://hooks.example.test/ping', body: { ok: true } },
    };

    const shellPayload = buildCronApiAddParams(shellJob).payload as Record<string, unknown>;
    expect(shellPayload).toEqual({
      kind: 'command',
      argv: ['/bin/sh', '-lc', 'echo hello'],
      cwd: '/tmp',
      timeoutSeconds: 120,
    });
    expect(shellPayload).not.toHaveProperty('toolsAllow');

    const webhookPayload = buildCronApiAddParams(webhookJob).payload as Record<string, unknown>;
    expect(webhookPayload).toEqual({
      kind: 'command',
      argv: [
        'curl',
        '--fail-with-body',
        '--silent',
        '--show-error',
        '--request',
        'POST',
        '--header',
        'Content-Type: application/json',
        '--data-binary',
        '{"ok":true}',
        'https://hooks.example.test/ping',
      ],
      timeoutSeconds: 120,
    });
    expect(webhookPayload).not.toHaveProperty('toolsAllow');
  });
});

describe('CronApiClient event recovery', () => {
  it('backfills runs before opening the SSE stream on initial connect and reconnect', async () => {
    const requestPaths: string[] = [];
    let cycle = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      requestPaths.push(`${url.pathname}${url.search}`);
      if (url.pathname.endsWith('/runs')) {
        cycle += 1;
        return new Response(JSON.stringify({
          ok: true,
          result: {
            entries: [{
              jobId: 'remote-1',
              action: 'finished',
              ts: cycle,
              runId: `missed-${cycle}`,
              status: 'ok',
            }],
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(
        `event: cron\ndata: ${JSON.stringify({
          jobId: 'remote-1',
          action: 'finished',
          ts: cycle,
          runId: `live-${cycle}`,
          status: 'ok',
        })}\n\n`,
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      );
    });
    const client = new CronApiClient(
      () => ({ baseUrl: 'https://cron.example.test', token: 'secret-token' }),
      fetchMock as typeof fetch,
    );
    const seen: string[] = [];

    await client.connectOnce((run) => { if (run.runId) seen.push(run.runId); });
    await client.connectOnce((run) => { if (run.runId) seen.push(run.runId); });

    expect(requestPaths).toEqual([
      '/api/cron/runs?scope=all',
      '/api/cron/events',
      '/api/cron/runs?scope=all',
      '/api/cron/events',
    ]);
    expect(seen).toEqual(['missed-1', 'live-1', 'missed-2', 'live-2']);
  });
});

describe('role-wake cloud declaration', () => {
  // 云端未接线（N-CLOUD-ROLE-WAKE-PROTO）：role-wake 仍被拒绝发射，但先过 draft
  // 校验器，拒因要带进错误消息；校验通过也仍是 not wired yet。
  function roleWakeJob(): CronJobDefinition {
    return {
      ...cloudJob(),
      action: { type: 'role-wake', roleId: 'role-analyst' },
    };
  }

  it('still throws and carries the validator reason when environmentId is missing', () => {
    expect(() => buildCronApiAddParams(roleWakeJob())).toThrowError(
      'Cloud cron does not support the role-wake action type: missing-environment-id.',
    );
  });

  it('still throws not-wired-yet when the action passes draft validation', () => {
    const job: CronJobDefinition = {
      ...cloudJob(),
      action: { type: 'role-wake', roleId: 'role-analyst', environmentId: 'env-prod' },
    };
    expect(() => buildCronApiAddParams(job)).toThrowError(
      'Cloud cron does not support the role-wake action type: not wired yet.',
    );
  });

  it('keeps ipc and memory-consolidation on the shared unsupported message', () => {
    const ipcJob: CronJobDefinition = {
      ...cloudJob(),
      action: { type: 'ipc', channel: 'x', payload: null },
    };
    expect(() => buildCronApiAddParams(ipcJob)).toThrowError(
      'Cloud cron does not support the ipc action type.',
    );
  });
});

describe('cloud run projection', () => {
  // 云端 run 的 session 活在服务端；本地 cron_executions.session_id 是指向 sessions(id)
  // 的外键，把远端 sessionId 照抄进来会让整行 INSERT 撞 SQLITE_CONSTRAINT_FOREIGNKEY，
  // 执行记录永远停在「运行中」——2026-08-24 端到端真机验收实付。
  it('does not carry a remote session id into the local execution row', () => {
    const execution = cloudRunToExecution(
      {
        jobId: 'remote-1',
        action: 'finished',
        ts: 1_000,
        runId: 'run-1',
        runAtMs: 900,
        durationMs: 100,
        status: 'ok',
        summary: 'done',
        // 服务端事件里确实带 sessionId，投影必须把它丢掉
        sessionId: 'server-side-session',
      } as never,
      'local-job-1',
    );

    expect(execution.sessionId).toBeUndefined();
    expect(execution.status).toBe('completed');
    expect(execution.result).toEqual({ summary: 'done' });
  });
});
