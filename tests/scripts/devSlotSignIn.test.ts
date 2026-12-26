import { execFile } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT = path.resolve(__dirname, '../../scripts/lib/dev-slot-sign-in.mjs');

interface Fake { server: Server; port: number; calls: Array<{ action: string; payload: unknown }>; }

// 假 webServer：只认 .dev-token 里的令牌；signInEmail 之后 getStatus 报登录成 signInAs（缺省就是请求里的邮箱）
async function fakeServer(initialEmail: string | null, signInAs?: string, sessionExpired = false): Promise<Fake> {
  let current = initialEmail;
  const calls: Fake['calls'] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/health') return res.end(JSON.stringify({ status: 'ok' }));
      if (req.headers.authorization !== 'Bearer tok-1') { res.statusCode = 401; return res.end('{}'); }
      const action = req.url!.split('/').pop()!;
      const payload = raw ? JSON.parse(raw).payload : undefined;
      calls.push({ action, payload });
      if (action === 'signOut') { current = null; return res.end(JSON.stringify({ success: true, data: null })); }
      if (action === 'signInEmail') {
        current = signInAs ?? (payload as { email: string }).email;
        return res.end(JSON.stringify({ success: true, data: { success: true } }));
      }
      return res.end(JSON.stringify({ success: true, data: { isAuthenticated: !!current, sessionExpired, user: current ? { email: current } : null } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, port: (server.address() as AddressInfo).port, calls };
}

let root = '';
let fake: Fake | undefined;
afterEach(() => {
  fake?.server.close();
  if (root) rmSync(root, { recursive: true, force: true });
});

function run(slot: string, port: number, mode = 0o600): Promise<{ code: number; out: string }> {
  root = mkdtempSync(path.join(os.tmpdir(), 'slot-sign-in-'));
  writeFileSync(path.join(root, '.dev-token'), 'tok-1\n');
  const env = path.join(root, 'neo-dogfood.env');
  writeFileSync(env, 'NEO_DOGFOOD_EMAIL=one@agentneo.test\nNEO_DOGFOOD_PASSWORD=p1\nNEO_DOGFOOD_SLOT2_EMAIL=two@agentneo.test\nNEO_DOGFOOD_SLOT2_PASSWORD=p2\n', { mode: 0o600 });
  chmodSync(env, mode);
  return new Promise((resolve) => {
    execFile('node', [SCRIPT, slot, String(port), root], { env: { ...process.env, NEO_DOGFOOD_ENV: env, NEO_SIGN_IN_WAIT_MS: '5000' } },
      (error, stdout, stderr) => resolve({ code: error ? (error.code as number) : 0, out: stdout + stderr }));
  });
}

describe('dev-slot-sign-in.mjs', () => {
  it('signs a logged-out slot in with that slot’s own account', async () => {
    fake = await fakeServer(null);
    const { code, out } = await run('2', fake.port);
    expect(code).toBe(0);
    expect(fake.calls.find((c) => c.action === 'signInEmail')?.payload).toEqual({ email: 'two@agentneo.test', password: 'p2' });
    expect(out).toContain('槽 2 已登录');
    expect(out).not.toContain('two@agentneo.test');
  });

  it('slot 1 uses the base account', async () => {
    fake = await fakeServer(null);
    await run('1', fake.port);
    expect(fake.calls.find((c) => c.action === 'signInEmail')?.payload).toEqual({ email: 'one@agentneo.test', password: 'p1' });
  });

  it('leaves a slot signed in to a non-test account alone', async () => {
    fake = await fakeServer('someone@else.test');
    const { code, out } = await run('2', fake.port);
    expect(code).toBe(0);
    expect(fake.calls.map((c) => c.action)).toEqual(['getStatus']);
    expect(out).toContain('不是测试号');
    expect(out).not.toContain('someone@else.test');
  });

  it('leaves an expired session alone when the previous identity is unavailable', async () => {
    fake = await fakeServer(null, undefined, true);
    const { code, out } = await run('2', fake.port);
    expect(code).toBe(0);
    expect(fake.calls.map((c) => c.action)).toEqual(['getStatus']);
    expect(out).toContain('会话已过期');
  });

  it('rejects credentials with unsafe permissions before contacting the server', async () => {
    fake = await fakeServer(null);
    const { code, out } = await run('2', fake.port, 0o644);
    expect(code).toBe(1);
    expect(fake.calls).toEqual([]);
    expect(out).toContain('600');
  });

  it('does nothing when the slot already uses its own account', async () => {
    fake = await fakeServer('two@agentneo.test');
    const { code } = await run('2', fake.port);
    expect(code).toBe(0);
    expect(fake.calls.map((c) => c.action)).toEqual(['getStatus']);
  });

  it('switches a slot still on another slot’s test account to its own', async () => {
    fake = await fakeServer('one@agentneo.test');
    const { code, out } = await run('2', fake.port);
    expect(code).toBe(0);
    expect(fake.calls.map((c) => c.action)).toEqual(['getStatus', 'signOut', 'signInEmail', 'getStatus']);
    expect(out).toContain('槽 2 已登录');
    expect(out).not.toContain('two@agentneo.test');
  });

  it('skips quietly when the slot has no account configured', async () => {
    fake = await fakeServer(null);
    const { code, out } = await run('3', fake.port);
    expect(code).toBe(0);
    expect(fake.calls).toEqual([]);
    expect(out).toContain('槽 3 没有配测试号');
  });

  it('fails when the slot ends up signed in as someone else', async () => {
    fake = await fakeServer(null, 'wrong@agentneo.test');
    const { code, out } = await run('2', fake.port);
    expect(code).toBe(1);
    expect(out).toContain('没成功');
  });
});
