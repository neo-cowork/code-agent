import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readModelCredentialsFromDataDir } from '../../src/host/services/core/secureStorage';
import { getSettings, putSettings } from './api';
import { inSessions, lastAssistantText } from './db';
import { serverRuntimeDir } from './server';
import type { FlowDef, ServerInfo } from './types';
import { driveTurn, openNewSession, sendMessage, sleep } from './ui';

// F18：neo-realrun 每次启动都预配模型并写入 onboarding.completedAt。
// 带强制首启钩子重启后，通过设置接口清除完成时间并读回确认，再打开页面。
// 欢迎页 → 密钥验证 → 默认模型 → 继续进入聊天 → 首条消息。
const FORCE_ENV = 'CODE_AGENT_E2E_FORCE_MODEL_ONBOARDING_AFTER';
const FIRST_MESSAGE = '你好，用一句话说说你能帮我做什么';
const WALK_TIMEOUT_MS = 120_000;

function realrunBin(): string {
  return process.env.NEO_REALRUN_BIN?.trim() || path.join(os.homedir(), 'work/fleet-console/mini/bin/neo-realrun.mjs');
}

// kill9 对服务进程组发 SIGKILL。同组里用 execFileSync 调它时，信号会把 runner 一起打死（退出码 137）。
// 把这次调用放进独立进程组，和 server.ts 的 runRealrunDetached 同一办法。
function realrun(server: ServerInfo, cmd: 'kill9' | 'restart', env?: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [realrunBin(), cmd, '--out', serverRuntimeDir(server)], {
      env: env ? { ...process.env, ...env } : process.env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout?.on('data', (d) => { out += String(d); });
    child.stderr?.on('data', (d) => { out += String(d); });
    const timer = setTimeout(() => {
      try { process.kill(-child.pid!, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
      reject(new Error(`neo-realrun ${cmd} 超时\n${out}`));
    }, 300_000);
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`neo-realrun ${cmd} 退出码 ${code}\n${out}`));
    });
  });
}

/** 隔离 home 里 dogfood provider 的连接信息（引导「密钥」路线填的就是这套已在本机的配置）。
 *  服务启动后会把 apiKey 迁进加密 secure-storage，config.json 只留 baseUrl/model。 */
function relayConfig(server: ServerInfo): { baseUrl: string; apiKey: string; model: string } {
  const config = JSON.parse(fs.readFileSync(path.join(server.dataDir, 'config.json'), 'utf8')) as {
    models?: { defaultProvider?: string; providers?: Record<string, { apiKey?: string; baseUrl?: string; model?: string }> };
  };
  const providerId = config.models?.defaultProvider ?? '';
  const provider = config.models?.providers?.[providerId] ?? {};
  const apiKey = provider.apiKey || readModelCredentialsFromDataDir(server.dataDir)[`apikey.${providerId}`] || '';
  if (!provider.baseUrl || !apiKey || !provider.model) throw new Error(`隔离 home 里没有完整的 provider 配置（${providerId}）`);
  return { baseUrl: provider.baseUrl, apiKey, model: provider.model };
}

let forcedAfter: number;

interface FirstTurnAgentError {
  code?: unknown;
  category?: unknown;
  provider?: unknown;
  modelId?: unknown;
  httpStatus?: unknown;
  rawMessage?: unknown;
}

function redactErrorText(value: string): string {
  return value
    .replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]+/g, 'sk-[REDACTED]')
    .replace(/((?:api[_-]?key|token|secret|password|authorization)\s*[:=]\s*)\S+/gi, '$1[REDACTED]')
    .replace(/(https?:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, '$1[REDACTED]@')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

function findFirstTurnAgentError(rows: Array<Record<string, unknown>>): string | null {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row.role !== 'assistant' || typeof row.metadata !== 'string' || !row.metadata) continue;
    let parsed: { agentError?: FirstTurnAgentError } | null;
    try {
      parsed = JSON.parse(row.metadata) as { agentError?: FirstTurnAgentError } | null;
    } catch {
      continue;
    }
    const err = parsed?.agentError;
    if (!err || typeof err !== 'object' || Array.isArray(err)) continue;
    const code = typeof err.code === 'string' && err.code.trim() ? redactErrorText(err.code) : 'unknown';
    const tags: string[] = [];
    if (typeof err.provider === 'string' && err.provider.trim()) tags.push(`provider=${redactErrorText(err.provider)}`);
    if (typeof err.modelId === 'string' && err.modelId.trim()) tags.push(`model=${redactErrorText(err.modelId)}`);
    if (typeof err.category === 'string' && err.category.trim()) tags.push(`category=${redactErrorText(err.category)}`);
    if (typeof err.httpStatus === 'number' && Number.isFinite(err.httpStatus)) tags.push(`httpStatus=${err.httpStatus}`);
    if (typeof err.rawMessage === 'string' && err.rawMessage.trim()) {
      tags.push(`reason=${redactErrorText(err.rawMessage)}`);
    }
    const detail = tags.length > 0 ? ` (${tags.join(', ')})` : '';
    return `首条消息终态报错（引导已完成且重开未弹向导，非丢事件）：${code}${detail}`;
  }
  return null;
}

function assertValidAssistantMetadata(rows: Array<Record<string, unknown>>): void {
  for (const row of rows) {
    if (row.role !== 'assistant' || typeof row.metadata !== 'string' || !row.metadata) continue;
    let parsed: { agentError?: unknown } | null;
    try {
      parsed = JSON.parse(row.metadata) as { agentError?: unknown } | null;
    } catch {
      throw new Error('首条消息助手元数据损坏（JSON 解析失败）');
    }
    if (parsed?.agentError) {
      throw new Error('首条消息终态报错（引导已完成且重开未弹向导，非丢事件）：unknown');
    }
  }
}

async function prepare(server: ServerInfo): Promise<void> {
  // kill9 而不是 stop：stop 等 SIGTERM 收尾，超时后进程可能还活着，restart 会拒绝启动
  await realrun(server, 'kill9');
  forcedAfter = Date.now();
  await realrun(server, 'restart', {
    [FORCE_ENV]: String(forcedAfter),
    ...(server.evalRealRoot ? { CODE_AGENT_EVAL_REAL_ROOT: server.evalRealRoot } : {}),
  });
  await putSettings(server, { onboarding: { completedAt: 0 } });
  const completedAt = (await getSettings(server)).onboarding?.completedAt;
  if (completedAt) throw new Error(`F18 prepare 首启状态重置失败：onboarding.completedAt=${completedAt}`);
}

export const f18: FlowDef = {
  id: 'F18',
  title: '第一次打开，配好模型开始聊',
  requiresFirstRun: true,
  // 引导会把默认路由从 dogfood 改为 custom。复用或重启这份配置会触发夜跑核价保护。
  // 由 runner 在 finally 停掉独立服务，强制首启标记只传给 prepare 的子进程。
  freshServerPerAttempt: true,
  prepare,
  steps: [
    {
      text: '首次打开，出现「初始化 Neo」引导。',
      run: async (env) => {
        await env.page.getByTestId('onboarding-welcome').waitFor({ state: 'visible', timeout: 60_000 });
        env.note('prepare 已确认未完成引导，onboarding-welcome 可见');
      },
    },
    {
      text: '选订阅或填 API Key。',
      run: async (env) => {
        const page = env.page;
        const relay = relayConfig(env.server);
        env.note('走「密钥」路线：URL/Key 用隔离 home 里已有的 dogfood 中转配置（只在本单隔离数据目录内使用）');
        await page.getByTestId('onboarding-route-api').click();
        // 密钥页不再单独放「中转站」卡，custom 走「OpenAI 兼容接口」（data-api-compatibility）。
        await page.getByTestId('onboarding-api-source').locator('[data-api-compatibility="openai-compatible"]').click();
        await page.locator('input[placeholder*="example.com"]').fill(relay.baseUrl);
        await page.locator('input[type="password"]').first().fill(relay.apiKey);
        await page.getByRole('button', { name: /验证|Verify/ }).click();
        await page.getByTestId('onboarding-model-step').waitFor({ state: 'visible', timeout: WALK_TIMEOUT_MS });
        // 默认模型优先选本机已在用的那只；列表里没有就选第一张卡
        const preferred = page.locator(`[data-onboarding-model="${relay.model}"]`);
        if (await preferred.count()) await preferred.first().click();
        else await page.locator('[data-onboarding-model]').first().click();
      },
    },
    {
      text: '点「继续」进入聊天。',
      run: async (env) => {
        const page = env.page;
        const continueButton = page.getByTestId('onboarding-continue-to-chat');
        await continueButton.waitFor({ state: 'visible', timeout: 30_000 });
        if (await continueButton.isDisabled()) throw new Error('「继续」按钮是灰的（模型没有选中）');
        await continueButton.click();
        env.note('已点击 onboarding-continue-to-chat');
        // 引导后段：连接来源 → 快捷键页，都可以跳过/下一步，走到完成
        await page.getByTestId('onboarding-connectors-next').or(page.getByTestId('onboarding-connectors-skip')).first().click({ timeout: 30_000 });
        await page.getByTestId('onboarding-voice-hotkey-skip').click({ timeout: 30_000 });
        await page.getByTestId('onboarding-welcome').waitFor({ state: 'hidden', timeout: WALK_TIMEOUT_MS });
        // 进入聊天后发第一条消息
        env.sessionIds.push(await openNewSession(page));
        await sendMessage(page, FIRST_MESSAGE);
        await driveTurn(page, {}, 240_000);
        // 保留 reload 前的首回合现场，包括终态错误。重开后的截图由 runner 保存。
        if (await page.getByText(FIRST_MESSAGE, { exact: true }).first().isVisible()) {
          await page.screenshot({ path: path.join(path.dirname(env.sseFile), 'shots', path.basename(env.sseFile, '.sse') + '-first.png') });
          env.note('重开前首条用户消息可见');
        }
      },
    },
    {
      text: '核对可观测量：config.json 的 settings.onboarding.completedAt 有值；第二次启动不再弹引导。',
      run: async (env) => {
        const page = env.page;
        const raw = fs.readFileSync(path.join(env.server.dataDir, 'config.json'), 'utf8');
        // config.json 本身就是 AppSettings：onboarding 在根上，不在 settings 包裹层。
        const parsed = JSON.parse(raw) as { onboarding?: { completedAt?: number }; settings?: { onboarding?: { completedAt?: number } } };
        const completedAt = parsed.onboarding?.completedAt ?? parsed.settings?.onboarding?.completedAt;
        const timing = `config.json onboarding.completedAt=${completedAt}, forcedAfter=${forcedAfter}`;
        if (typeof completedAt !== 'number' || completedAt < forcedAfter) {
          throw new Error(`本轮引导未写入有效的完成时间：${timing}`);
        }
        env.note(timing);
        // 第二次打开不再弹引导
        await page.reload();
        await page.getByTestId('sidebar-new-task').waitFor({ timeout: 30_000 });
        await sleep(6_000);
        if (await page.getByTestId('onboarding-welcome').isVisible().catch(() => false)) throw new Error('完成引导并重开后，首启引导又弹出来了');
        env.note('重开后引导未再出现');
        const { data } = await env.readDb();
        const sessionMessages = inSessions(data.messages, env.sessionIds);
        // 先判结构化终态 agentError 再判空正文：首字节超时等零输出终错 content 为空，先判 !reply 会误报成引导未生效或页面丢事件。
        const terminalError = findFirstTurnAgentError(sessionMessages);
        if (terminalError) throw new Error(terminalError);
        const reply = lastAssistantText(data, env.sessionIds);
        if (!reply) throw new Error('完成引导后第一条消息没有收到回复');
        // 放行保留正文前拒绝损坏的助手 metadata 或非对象真值 agentError，且不外泄原始 metadata。
        assertValidAssistantMetadata(sessionMessages);
        env.note('数据库中有首条消息的回复');
      },
    },
  ],
};
