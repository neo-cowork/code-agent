#!/usr/bin/env node
// 槽起来后用这个槽自己的 dogfood 测试号登录（已登录就不动）。run-dev-slot.sh 末尾调用。
// 用法：node scripts/lib/dev-slot-sign-in.mjs <槽号> <webServer 端口> <数据目录>
// 凭据：~/.ship/secrets/neo-dogfood.env（NEO_DOGFOOD_ENV 可改）。槽 1 用 NEO_DOGFOOD_EMAIL/PASSWORD，
// 槽 N 用 NEO_DOGFOOD_SLOT<N>_EMAIL/PASSWORD——各槽各一个号，协同/云端数据不串。
import { existsSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseDogfoodEnv, waitForHealth } from '../verify-slotless.mjs';

const [slot, port, dataDir] = process.argv.slice(2);
if (!/^[1-9]$/.test(slot ?? '') || !port || !dataDir) {
  console.error('Usage: node scripts/lib/dev-slot-sign-in.mjs <slot 1-9> <port> <dataDir>');
  process.exit(2);
}
const secretFile = process.env.NEO_DOGFOOD_ENV || path.join(os.homedir(), '.ship', 'secrets', 'neo-dogfood.env');
const prefix = slot === '1' ? 'NEO_DOGFOOD' : `NEO_DOGFOOD_SLOT${slot}`;
let values = {};
if (existsSync(secretFile)) {
  const stat = statSync(secretFile);
  if (!stat.isFile() || (stat.mode & 0o777) !== 0o600) {
    console.error('[dev-slot-sign-in] 测试号凭据必须是权限为 600 的文件，跳过自动登录');
    process.exit(1);
  }
  values = parseDogfoodEnv(readFileSync(secretFile, 'utf8'));
}
const email = values[`${prefix}_EMAIL`]?.trim();
const password = values[`${prefix}_PASSWORD`];
if (!email || !password) {
  console.log(`[dev-slot-sign-in] 槽 ${slot} 没有配测试号（${prefix}_EMAIL），保持未登录`);
  process.exit(0);
}

const url = `http://127.0.0.1:${port}`;
await waitForHealth({ exitCode: null }, url, Number(process.env.NEO_SIGN_IN_WAIT_MS || 120_000));
const token = readFileSync(path.join(dataDir, '.dev-token'), 'utf8').trim();
async function auth(action, payload) {
  const response = await fetch(`${url}/api/domain/auth/${action}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ payload }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.success) throw new Error(`auth ${action} HTTP ${response.status}`);
  return body.data;
}

const before = await auth('getStatus');
// 会话过期时 getStatus 可能已清掉 user，不能假定之前登录的是测试号。
if (before?.sessionExpired) {
  console.log(`[dev-slot-sign-in] 槽 ${slot} 会话已过期，请手动登录`);
  process.exit(0);
}
const current = before?.user?.email;
if (before?.isAuthenticated !== Boolean(current)) {
  console.error('[dev-slot-sign-in] 无法确认当前账号，跳过自动登录');
  process.exit(1);
}
if (current === email) {
  console.log(`[dev-slot-sign-in] 槽 ${slot} 已登录本槽测试号`);
  process.exit(0);
}
// 登着别的槽的测试号（以前全槽共用一个号）就换成本槽的；登着测试号以外的账号（真人）不动、不替人登出
const dogfoodEmails = Object.entries(values).filter(([k]) => /^NEO_DOGFOOD(_SLOT\d)?_EMAIL$/.test(k)).map(([, v]) => v.trim());
if (current && !dogfoodEmails.includes(current)) {
  console.log(`[dev-slot-sign-in] 槽 ${slot} 已登录的不是测试号，保持原账号`);
  process.exit(0);
}
if (current) await auth('signOut');
const result = await auth('signInEmail', { email, password });
const after = await auth('getStatus');
if (!result?.success || !after?.isAuthenticated || after.user?.email !== email) {
  console.error(`[dev-slot-sign-in] 槽 ${slot} 登录测试号没成功`);
  process.exit(1);
}
console.log(`[dev-slot-sign-in] 槽 ${slot} 已登录本槽测试号`);
