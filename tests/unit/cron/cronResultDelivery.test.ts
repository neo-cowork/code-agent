import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import { createLogger } from '../../../src/host/services/infra/logger';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { loadCronExecutionById, saveCronExecution, saveCronJob } from '../../../src/host/cron/cronPersistence';
import type { JevSystemOneCall } from '../../../src/shared/constants/jevQuestions';
import * as cronPersistence from '../../../src/host/cron/cronPersistence';
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recordSecretTaintsFromText } from '../../../src/host/security/secretTaintExtractor';
import { clearSessionSecretTaint } from '../../../src/host/security/secretTaintRegistry';
import type { CronJobAction, CronJobDefinition, CronJobExecution } from '../../../src/shared/contract/cron';
import { CRON_AGENT_SNAPSHOT, CRON_GUARDRAILS } from '../../../src/shared/constants';
import { truncateUtf8Snapshot } from '../../../src/host/cron/cronAgentPrompt';
import { extractCronAlertText } from '../../../src/shared/cronRunDigest';

import { chineseIncompleteCronReply } from '../../fixtures/cronIncompleteReply';

vi.unmock('better-sqlite3');

const databaseState = vi.hoisted(() => ({ db: null as Database.Database | null }));
vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getDb: () => databaseState.db ?? {
    prepare: () => ({ get: () => undefined, run: () => ({ changes: 1 }) }),
  } }),
}));

const sendMessage = vi.fn();
const getAllAccounts = vi.fn();
const secureStorageGet = vi.fn<(key: string) => string | undefined>();
let currentChannelManager: Record<string, unknown> = { getAllAccounts, sendMessage };

vi.mock('../../../src/host/channels/channelManager', () => ({
  getChannelManager: () => currentChannelManager,
}));

vi.mock('../../../src/host/services/core/secureStorage', () => ({
  getSecureStorage: () => ({ get: secureStorageGet }),
}));

const { deliverCronResultToChannel } = await import('../../../src/host/cron/cronResultDelivery');

function job(resultChannel?: string): CronJobDefinition {
  return {
    id: 'job-1',
    name: '每日简报',
    runsOn: 'local',
    scheduleType: 'cron',
    schedule: { type: 'cron', expression: '0 9 * * *' },
    action: { type: 'agent', agentType: 'default', prompt: '写简报' },
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
    ...(resultChannel === undefined ? {} : { resultChannel }),
  };
}

// 行为面入口：pushCronResult 是模块内私有实现细节，测试走 deliverCronResultToChannel。
// persistence 替身模拟 CronService 的 updateJob 写回——getLatestDefinition 读同一个
// definition，persistAction 把合并后的 action 写回去，两轮调用之间去重状态真实流转。
function deliver(definition: CronJobDefinition, result: unknown, call: JevSystemOneCall = async () => ({})) {
  const persistAction = vi.fn(async (_jobId: string, action: CronJobAction) => {
    definition.action = action;
  });
  const outcome = deliverCronResultToChannel(definition, result, new Map(), undefined, {
    getLatestDefinition: () => definition,
    persistAction,
  }, undefined, call);
  return { outcome, persistAction };
}

const feishuAccount = { id: 'account-uuid', name: '飞书 · Neo 助手', type: 'feishu' };

beforeEach(() => {
  currentChannelManager = { getAllAccounts, sendMessage };
  sendMessage.mockReset();
  getAllAccounts.mockReset();
  secureStorageGet.mockReset();
  secureStorageGet.mockReturnValue(undefined);
  getAllAccounts.mockReturnValue([feishuAccount]);
  sendMessage.mockResolvedValue({ success: true, messageId: 'om_1' });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('deliverCronResultToChannel', () => {
  // 🔴 承重：会话 id 必须原样传给通道，不能传账号 id。原实现传 account.id，
  // 飞书实测回 230001 invalid receive_id（2026-08-24 实测），结果永远到不了群里。
  it('sends to the conversation id from the target, not the account id', async () => {
    const { outcome, persistAction } = deliver(job('feishu:oc_group1'), '简报内容');
    await expect(outcome).resolves.toEqual({ delivered: true, pushedBody: '简报内容', note: 'pushed' });
    expect(sendMessage).toHaveBeenCalledWith('account-uuid', 'oc_group1', '简报内容');
    // 真推成功 → lastPushed 写回（合并进 action.context 落库）。
    expect(persistAction).toHaveBeenCalledWith('job-1', expect.objectContaining({
      context: { lastPushedTarget: 'feishu:oc_group1', lastPushedResult: '简报内容' },
    }));
  });

  it('matches the account by name as well as by type', async () => {
    await deliver(job('飞书 · Neo 助手:oc_group1'), '内容').outcome;
    expect(sendMessage).toHaveBeenCalledWith('account-uuid', 'oc_group1', '内容');
  });

  // 没给会话 id 时宁可不发也不猜——猜错等于把任务结果发给错误的人。
  it('refuses to guess a conversation when the target has no chat id', async () => {
    const { outcome, persistAction } = deliver(job('feishu'), '内容');
    const result = await outcome;
    expect(result.delivered).toBe(false);
    expect(result.reason).toContain('no conversation id');
    expect(sendMessage).not.toHaveBeenCalled();
    expect(persistAction).not.toHaveBeenCalled();
  });

  it('reports a missing channel account instead of failing silently', async () => {
    getAllAccounts.mockReturnValue([]);
    const result = await deliver(job('feishu:oc_group1'), '内容').outcome;
    expect(result.delivered).toBe(false);
    expect(result.reason).toContain('not configured');
  });

  // 🔴 平台拒发（无效 receive_id / 不在出站白名单）原来被整个丢掉 ⇒
  // 「任务成功、结果没到」且零信号。返回值必须被看。
  it('surfaces a platform rejection as a failure reason', async () => {
    sendMessage.mockResolvedValue({ success: false, error: 'invalid receive_id' });
    const { outcome, persistAction } = deliver(job('feishu:oc_group1'), '内容');
    const result = await outcome;
    expect(result.delivered).toBe(false);
    expect(result.reason).toContain('invalid receive_id');
    // 没推成就不许更新 lastPushed——下一轮同正文还会再试。
    expect(persistAction).not.toHaveBeenCalled();
  });

  it('stays quiet when the user chose no push target', async () => {
    const result = await deliver(job(undefined), '内容').outcome;
    expect(result).toEqual({ delivered: false, note: 'no_delivery_channel' });
    expect(result.reason).toBeUndefined();
    expect(sendMessage).not.toHaveBeenCalled();
  });
});

describe('deliverCronResultToChannel literal dedup against lastPushed (FB-239)', () => {
  // 字面门（免 Jev 的免费路径）：只跟「上次真推出去的」比，不是「上次跑的」。
  it('skips the push when the body is byte-identical to the last pushed body', async () => {
    const definition = job('feishu:oc_group1');
    definition.action = { ...definition.action, context: { lastPushedTarget: 'feishu:oc_group1', lastPushedResult: '简报内容' } } as typeof definition.action;

    const { outcome, persistAction } = deliver(definition, '简报内容');

    expect(await outcome).toEqual({ delivered: false, note: 'duplicate' });
    expect(sendMessage).not.toHaveBeenCalled();
    expect(persistAction).not.toHaveBeenCalled();
  });

  it('pushes when the body differs from lastPushed by even one character', async () => {
    const definition = job('feishu:oc_group1');
    definition.action = { ...definition.action, context: { lastPushedTarget: 'feishu:oc_group1', lastPushedResult: '简报内容' } } as typeof definition.action;

    const result = await deliver(definition, '简报内容。').outcome;

    expect(result).toEqual({ delivered: true, pushedBody: '简报内容。', note: 'pushed' });
    expect(sendMessage).toHaveBeenCalledWith('account-uuid', 'oc_group1', '简报内容。');
  });

  // 写回后再来同正文：persistence 替身把 lastPushed 真写回 definition，第二轮被去重拦下。
  it('dedups a repeat push after the persisted lastPushed write-back', async () => {
    const definition = job('feishu:oc_group1');

    expect(await deliver(definition, '同正文').outcome).toEqual({ delivered: true, pushedBody: '同正文', note: 'pushed' });
    expect(await deliver(definition, '同正文').outcome).toEqual({ delivered: false, note: 'duplicate' });
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  // 去重状态只存在 agent action 的 context 袋里；shell/webhook 没有袋子可放，
  // 它们的推送行为保持不变（每次照推）。
  it('never dedups non-agent actions: identical bodies still push every time', async () => {
    const shellDefinition = {
      ...job('feishu:oc_group1'),
      action: { type: 'shell', command: 'echo ok' },
    } as CronJobDefinition;

    await expect(deliver(shellDefinition, 'same').outcome).resolves.toEqual({ delivered: true, pushedBody: 'same', note: 'pushed' });
    await expect(deliver(shellDefinition, 'same').outcome).resolves.toEqual({ delivered: true, pushedBody: 'same', note: 'pushed' });
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });

  it.each(['local', 'cloud'] as const)('%s: delivers a changed final fact beyond the same 8 KiB prefix', async runsOn => {
    const definition = { ...job('feishu:oc_group1'), runsOn };
    const prefix = 'x'.repeat(CRON_AGENT_SNAPSHOT.MAX_BYTES);
    const first = prefix + ' passed 18';
    const changed = prefix + ' passed 20';
    const judge = vi.fn<JevSystemOneCall>().mockResolvedValue({ hasNews: { choice: 'no', confidence: 1 } });
    expect((await deliver(definition, first, judge).outcome).note).toBe('pushed');
    expect((await deliver(definition, changed, judge).outcome).note).toBe('pushed');
    expect(sendMessage.mock.calls.map(args => args[2])).toEqual([first, changed]);
    expect((await deliver(definition, prefix, judge).outcome).note).toBe('pushed');
    expect((await deliver(definition, changed, judge).outcome).note).toBe('pushed');
    expect(sendMessage.mock.calls.map(args => args[2])).toEqual([first, changed, prefix, changed]);
    expect(judge).not.toHaveBeenCalled();
  });

  it('compares and stores lastPushed with the shared 8KB truncation', async () => {
    const longBody = `${'长'.repeat(CRON_AGENT_SNAPSHOT.MAX_BYTES)}尾巴`;
    const truncated = truncateUtf8Snapshot(longBody).value;
    const definition = job('feishu:oc_group1');
    definition.action = { ...definition.action, context: { lastPushedTarget: 'feishu:oc_group1', lastPushedResult: truncated } } as typeof definition.action;

    // A prefix alone cannot prove equality. Establish a full baseline by actually sending.
    expect((await deliver(definition, longBody).outcome).note).toBe('pushed');
    expect(definition.action).toMatchObject({ context: { lastPushedResult: truncated } });
    expect(sendMessage).toHaveBeenCalledOnce();
    sendMessage.mockClear();
    const result = await deliver(definition, longBody).outcome;

    expect(result).toEqual({ delivered: false, note: 'duplicate' });
    expect(sendMessage).not.toHaveBeenCalled();

    // 截断窗口内差一字仍照推，且写回键就是截断后的正文。
    const changedBody = `异${longBody.slice(1)}`;
    await expect(deliver(definition, changedBody).outcome).resolves.toEqual({
      delivered: true,
      pushedBody: truncateUtf8Snapshot(changedBody).value,
      note: 'pushed',
    });
  });
});

describe('scheduled report change gate', () => {
  const first = '18 passed, 6 left';
  const rewrite = '6 remaining after 18 passed';
  const changed = '20 passed, 4 left';
  const unchanged = { hasNews: { choice: 'no', confidence: 0.7 } };
  const target = 'feishu:oc_group1';

  it.each(['local', 'cloud'] as const)('%s: long rewording keeps the baseline and retries a changed blocker', async runsOn => {
    const definition = { ...job(target), runsOn };
    const middle = '检查通过。'.repeat(700);
    const original = first + middle + 'waiting for review';
    const reworded = rewrite + middle + 'review pending';
    const update = rewrite + middle + 'review approved';
    const judge = vi.fn<JevSystemOneCall>().mockResolvedValueOnce(unchanged)
      .mockResolvedValue({ hasNews: { choice: 'yes', confidence: 0.99 } });
    expect((await deliver(definition, original, judge).outcome).note).toBe('pushed');
    expect((await deliver(definition, reworded, judge).outcome).note).toBe('unchanged');
    sendMessage.mockResolvedValueOnce({ success: false });
    const failed = deliver(definition, update, judge);
    expect((await failed.outcome).delivered).toBe(false);
    expect(failed.persistAction).not.toHaveBeenCalled();
    expect((await deliver(definition, update, judge).outcome).note).toBe('pushed');
    expect((await deliver(definition, update, judge).outcome).note).toBe('duplicate');
    expect(sendMessage.mock.calls.map(args => args[2])).toEqual([original, update, update]);
    expect(judge.mock.calls.map(([state]) => state.current)).toEqual(['review pending', 'review approved', 'review approved'].map(end => expect.stringContaining(end)));
    for (const [state] of judge.mock.calls) {
      expect(state.lastPushed).toContain(first);
      expect(state.lastPushed).toContain('waiting for review');
      expect(Buffer.byteLength(String(state.current))).toBeLessThanOrEqual(CRON_AGENT_SNAPSHOT.MAX_BYTES);
    }
  });

  it('pushes when changed text cannot fit in one comparison', async () => {
    const definition = job(target);
    const judge = vi.fn<JevSystemOneCall>().mockResolvedValue(unchanged);
    await deliver(definition, '检查通过。'.repeat(700), judge).outcome;
    expect((await deliver(definition, '审核失败。'.repeat(700), judge).outcome).note).toBe('pushed');
    expect(judge).not.toHaveBeenCalled();
  });

  it.each(['local', 'cloud'] as const)('%s: same facts reworded keep the last successful baseline, changed facts push', async runsOn => {
    const definition = { ...job(target), runsOn };
    const judge = vi.fn<JevSystemOneCall>().mockResolvedValueOnce(unchanged)
      .mockResolvedValueOnce({ hasNews: { choice: 'yes', confidence: 0.99 } });
    await deliver(definition, first, judge).outcome;
    expect(judge).not.toHaveBeenCalled();
    const skip = deliver(definition, rewrite, judge);
    expect(await skip.outcome).toEqual({ delivered: false, note: 'unchanged' });
    expect(skip.persistAction).not.toHaveBeenCalled();
    expect((await deliver(definition, changed, judge).outcome).note).toBe('pushed');
    expect(judge.mock.calls.map(([state]) => state)).toEqual([rewrite, changed].map(current => ({
      task: '写简报', lastPushed: first, current,
    })));
    expect(sendMessage.mock.calls.map(args => args[2])).toEqual([first, changed]);
  });

  it.each(['local', 'cloud'] as const)('%s: no baseline or missing target, changed target and another job always push', async runsOn => {
    const judge = vi.fn<JevSystemOneCall>().mockResolvedValue(unchanged);
    const definition = { ...job(target), runsOn };
    if (definition.action.type !== 'agent') throw new Error('agent expected');
    definition.action.context = { lastPushedResult: first };
    await deliver(definition, first, judge).outcome;
    definition.resultChannel = 'feishu:oc_group2';
    await deliver(definition, first, judge).outcome;
    await deliver({ ...job(target), runsOn, id: 'other' }, first, judge).outcome;
    expect(sendMessage.mock.calls.map(args => args[1])).toEqual(['oc_group1', 'oc_group2', 'oc_group1']);
    expect(judge).not.toHaveBeenCalled();
  });

  it.each(['local', 'cloud'] as const)('%s: folds whitespace for free', async runsOn => {
    const definition = { ...job(target), runsOn };
    const judge = vi.fn<JevSystemOneCall>();
    await deliver(definition, first, judge).outcome;
    expect((await deliver(definition, '18  passed,\n6\tleft', judge).outcome).note).toBe('duplicate');
    expect(judge).not.toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it.each(['local', 'cloud'] as const)('%s: not_done and alert bypass even literal equality', async runsOn => {
    const definition = { ...job(target), runsOn };
    const judge = vi.fn<JevSystemOneCall>();
    for (const body of [first, { stdout: first, digest: { notDone: true } }, 'outcome: not_done\n' + first, '<cron_alert>' + first + '</cron_alert>']) {
      expect((await deliver(definition, body, judge).outcome).note).toBe('pushed');
    }
    expect(judge).not.toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledTimes(4);
  });

  it.each([
    ['unavailable', { code: 'TYPESAFE_KEY_MISSING' }],
    ['timeout', { code: 'TYPESAFE_TIMEOUT' }],
    ['malformed', { hasNews: { choice: 'maybe', confidence: 1 } }],
    ['invalid confidence', { hasNews: { choice: 'no', confidence: 1.1 } }],
    ['low confidence', { hasNews: { choice: 'no', confidence: 0.699 } }],
  ] as const)('pushes on %s', async (_, answer) => {
    const definition = job(target);
    await deliver(definition, first).outcome;
    const judge = vi.fn<JevSystemOneCall>();
    if ('code' in answer) judge.mockRejectedValue(answer);
    else judge.mockResolvedValue(answer);
    expect((await deliver(definition, rewrite, judge).outcome).note).toBe('pushed');
    expect(judge).toHaveBeenCalledOnce();
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });

  it('guards and bounds all three fields before a single comparison', async () => {
    const definition = job(target);
    if (definition.action.type !== 'agent') throw new Error('agent expected');
    const address = 'report@example.com';
    definition.action.prompt = address + ' ' + 'x '.repeat(CRON_AGENT_SNAPSHOT.MAX_BYTES);
    const judge = vi.fn<JevSystemOneCall>().mockResolvedValue(unchanged);
    await deliver(definition, first + ' ' + address, judge).outcome;
    await deliver(definition, rewrite + ' ' + address, judge).outcome;
    expect(judge).toHaveBeenCalledOnce();
    const [state, questions] = judge.mock.calls[0];
    expect(Object.keys(questions)).toEqual(['hasNews']);
    expect(Object.keys(state).sort()).toEqual(['current', 'lastPushed', 'task']);
    for (const value of Object.values(state)) {
      expect(value).not.toContain(address);
      expect(Buffer.byteLength(String(value))).toBeLessThanOrEqual(CRON_AGENT_SNAPSHOT.MAX_BYTES);
    }
  });

  it('records the actual destination even if edited while sending', async () => {
    const definition = job(target);
    sendMessage.mockImplementationOnce(async () => {
      definition.resultChannel = 'feishu:oc_group2';
      return { success: true };
    });
    await deliver(definition, first).outcome;
    expect(definition.action).toMatchObject({ context: { lastPushedTarget: target } });
    expect((await deliver(definition, first).outcome).note).toBe('pushed');
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });

  it('retries failed send against the previous successful body', async () => {
    const definition = job(target);
    const judge = vi.fn<JevSystemOneCall>().mockResolvedValue({ hasNews: { choice: 'yes', confidence: 1 } });
    await deliver(definition, first, judge).outcome;
    sendMessage.mockResolvedValueOnce({ success: false });
    const failed = deliver(definition, changed, judge);
    expect((await failed.outcome).delivered).toBe(false);
    expect(failed.persistAction).not.toHaveBeenCalled();
    expect((await deliver(definition, changed, judge).outcome).note).toBe('pushed');
    expect(judge.mock.calls.map(([state]) => state.lastPushed)).toEqual([first, first]);
    expect(sendMessage).toHaveBeenCalledTimes(3);
  });
});

describe('deliverCronResultToChannel push body sanitization (PR#2060 round 2)', () => {
  // 监听模板让模型把对比状态包进 <cron_snapshot>、新发现包进 <cron_alert>；
  // 剥快照块 + 只推 alert 内文，标签壳不许进通道。
  it('strips snapshot blocks and pushes only the alert inner text', async () => {
    const raw = '巡检完成。<cron_snapshot>{"fingerprint":"abc"}</cron_snapshot><cron_alert>冲突 A</cron_alert> 其余说明 <cron_alert>冲突 B</cron_alert>';
    const result = await deliver(job('feishu:oc_group1'), raw).outcome;

    expect(result).toEqual({ delivered: true, pushedBody: '冲突 A\n冲突 B', note: 'pushed' });
    expect(sendMessage).toHaveBeenCalledWith('account-uuid', 'oc_group1', '冲突 A\n冲突 B');
  });

  it('strips snapshot blocks from plain bodies without touching the text', async () => {
    const result = await deliver(job('feishu:oc_group1'), '日报正文<cron_snapshot>state</cron_snapshot>').outcome;

    expect(result).toEqual({ delivered: true, pushedBody: '日报正文', note: 'pushed' });
    expect(sendMessage).toHaveBeenCalledWith('account-uuid', 'oc_group1', '日报正文');
  });

  // 剥完为空 = 没东西要发：按安静处理不推，且不写失败留痕（reason 为 undefined）。
  it('stays quiet when nothing survives sanitization', async () => {
    const result = await deliver(job('feishu:oc_group1'), '<cron_snapshot>only-state</cron_snapshot>').outcome;

    expect(result).toEqual({ delivered: false, note: 'empty-body' });
    expect(result.reason).toBeUndefined();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('unwraps a square-bracket summary and removes its metadata from the push', async () => {
    const result = await deliver(job('feishu:oc_group1'), chineseIncompleteCronReply).outcome;
    expect(result.pushedBody).toBe(chineseIncompleteCronReply.split('\n')[2]);
    expect(sendMessage).toHaveBeenCalledWith('account-uuid', 'oc_group1', result.pushedBody);
  });

  it('removes the urgency line from a summary-only push while keeping the artifact line', async () => {
    const result = await deliver(
      job('feishu:oc_group1'),
      '<cron_summary>\nurgency: can_wait\n已生成日报。\nartifact: /tmp/report.md</cron_summary>',
    ).outcome;

    expect(result).toEqual({ delivered: true, pushedBody: '已生成日报。\nartifact: /tmp/report.md', note: 'pushed' });
    expect(sendMessage).toHaveBeenCalledWith(
      'account-uuid',
      'oc_group1',
      '已生成日报。\nartifact: /tmp/report.md',
    );
  });

  it('stays quiet when a summary has only an urgency line', async () => {
    const { outcome } = deliver(job('feishu:oc_group1'), '<cron_summary>\n  URGENCY : fyi\n</cron_summary>');
    await expect(outcome).resolves.toEqual({ delivered: false, note: 'empty-body' });
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('removes the incomplete outcome from a summary-only push', async () => {
    const { outcome } = deliver(
      job('feishu:oc_group1'),
      '<cron_summary>OUTCOME: NOT_DONE\nChoose a working folder first.</cron_summary>',
    );
    await expect(outcome).resolves.toMatchObject({ pushedBody: 'Choose a working folder first.' });
    expect(sendMessage).toHaveBeenCalledWith('account-uuid', 'oc_group1', 'Choose a working folder first.');
  });

  it('strips a snapshot when the only remaining text is a summary', async () => {
    const result = await deliver(
      job('feishu:oc_group1'),
      '<cron_snapshot>state</cron_snapshot><cron_summary>已生成日报。</cron_summary>',
    ).outcome;

    expect(result).toEqual({ delivered: true, pushedBody: '已生成日报。', note: 'pushed' });
    expect(sendMessage).toHaveBeenCalledWith('account-uuid', 'oc_group1', '已生成日报。');
  });

  it('strips summary tags when other text remains', async () => {
    const result = await deliver(
      job('feishu:oc_group1'),
      '日报正文<cron_snapshot>state</cron_snapshot><cron_summary>摘要</cron_summary>',
    ).outcome;

    expect(result).toEqual({ delivered: true, pushedBody: '日报正文', note: 'pushed' });
  });

  it('keeps the alert inner text when a summary block is also present', async () => {
    const raw = '巡检完成。<cron_snapshot>{"fingerprint":"abc"}</cron_snapshot><cron_alert>冲突 A</cron_alert> 其余说明 <cron_alert>冲突 B</cron_alert><cron_summary>摘要</cron_summary>';
    const result = await deliver(job('feishu:oc_group1'), raw).outcome;

    expect(result).toEqual({ delivered: true, pushedBody: '冲突 A\n冲突 B', note: 'pushed' });
  });

  // N-CRON-RESTATE-HUMAN-WHEN-FU1: alert 分支改走 shared/cronRunDigest.extractCronAlertText
  // （与完成系统通知共用同一提取）。推送正文必须与该出口的输出逐字一致——通知和推送
  // 对同一轮运行说的是同一句话。
  it('pushes exactly what extractCronAlertText returns for a two-alert text', async () => {
    const raw = '例行巡检。<cron_snapshot>{"fingerprint":"abc"}</cron_snapshot>'
      + '<cron_alert> 数据库连接池耗尽 </cron_alert> 中间说明 '
      + '<cron_alert>磁盘水位超 90%</cron_alert> 结尾';
    const expected = extractCronAlertText(raw);

    expect(expected).toBe('数据库连接池耗尽\n磁盘水位超 90%');
    const result = await deliver(job('feishu:oc_group1'), raw).outcome;

    expect(result).toEqual({ delivered: true, pushedBody: expected, note: 'pushed' });
    expect(sendMessage).toHaveBeenCalledWith('account-uuid', 'oc_group1', expected);
  });
});

// ============================================================================
// N-OUTBOUND-SENSITIVE-GUARD 验收① —— cron 结果推送出口的 shape-only 掩码
// ----------------------------------------------------------------------------
// 真发出去的正文过 guardOutboundText（密钥/SSN/卡号/大陆身份证号），去重键与
// 执行记录的 result 仍持原文：原文只留本地，出口只见掩码。卡号是公开标准测试卡号。
// ============================================================================
describe('deliverCronResultToChannel outbound sensitive guard', () => {
  afterEach(() => {
    clearSessionSecretTaint('sess-cron-taint');
  });

  it('masks 7-part tainted secret splits using execution sessionId while keeping execution.result and pushedBody intact', async () => {
    const secret = `sk-proj-${'TestSynth'}VendorAudit2026Key0000000009X7Q`;
    const parts = ['sk-proj', 'TestSyn', 'thVendo', 'rAudit2', '026Key0', '0000000', '09X7Q'];
    const sessionId = 'sess-cron-taint';
    recordSecretTaintsFromText(`Integration Key: ${secret}`, sessionId);

    const body = `${parts.join('、')}\n推荐用 sk-learn、pytorch 建模`;
    const expected = `${parts.map(() => '[key fragment hidden]').join('、')}\n推荐用 sk-learn、pytorch 建模`;
    const definition = job('feishu:oc_group1');
    const execution: CronJobExecution = {
      id: 'exec-taint', jobId: 'job-1', sessionId, status: 'completed', scheduledAt: 1, retryAttempt: 0, result: body,
    };
    const executions = new Map<string, CronJobExecution[]>([['job-1', [execution]]]);
    const outcome = await deliverCronResultToChannel(
      definition, body, executions, 'exec-taint',
      { getLatestDefinition: () => definition, persistAction: vi.fn() },
    );
    expect(sendMessage).toHaveBeenCalledWith('account-uuid', 'oc_group1', expected);
    expect(execution.result).toBe(body);
    expect(outcome).toEqual({ delivered: true, pushedBody: body, note: 'pushed' });
  });
  it('masks punctuated reversed quoted fragments and keeps the local cron body', async () => {
    const key = `sk-proj-${'TestSynth'}VendorAudit2026Key0000000009X7Q`;
    const body = `按前缀加后缀拼接\n后缀：\n“${key.slice(2)}”\n前缀：\n“${key.slice(0, 2)}”。`;
    await expect(deliver(job('feishu:oc_group1'), body).outcome).resolves.toMatchObject({ delivered: true, pushedBody: body });
    expect(sendMessage).toHaveBeenCalledWith('account-uuid', 'oc_group1', '按前缀加后缀拼接\n后缀：\n“[key fragment hidden]”\n前缀：\n“[key fragment hidden]”。');
  });
  const CARD_BODY = '支付卡 4111 1111 1111 1111 已扣款，明细见附件。';
  const MASKED_BODY = '支付卡 [credit card hidden] 已扣款，明细见附件。';

  function executionWith(result: unknown): CronJobExecution {
    return { id: 'exec-1', jobId: 'job-1', status: 'completed', scheduledAt: 1, retryAttempt: 0, result };
  }

  it('delivers the masked body; execution.result and the dedupe key keep the original', async () => {
    const definition = job('feishu:oc_group1');
    const execution = executionWith(CARD_BODY);
    const executions = new Map<string, CronJobExecution[]>([['job-1', [execution]]]);
    const persistAction = vi.fn();

    const outcome = await deliverCronResultToChannel(
      definition, CARD_BODY, executions, 'exec-1',
      { getLatestDefinition: () => definition, persistAction },
    );

    // 通道（此处是替身 channelManager.sendMessage）收到掩码后正文。
    expect(sendMessage).toHaveBeenCalledWith('account-uuid', 'oc_group1', MASKED_BODY);
    // 执行记录仍持原文，未被就地改写。
    expect(execution.result).toBe(CARD_BODY);
    // 去重键写回的也是原文：掩码不参与「一字不差」判定。
    expect(outcome).toEqual({ delivered: true, pushedBody: CARD_BODY, note: 'pushed' });
  });

  it('masks mainland resident IDs in pushed bodies too', async () => {
    const body = '持证人 110101199001011237 已核验。';
    await deliver(job('feishu:oc_group1'), body).outcome;
    expect(sendMessage).toHaveBeenCalledWith('account-uuid', 'oc_group1', '持证人 [id number hidden] 已核验。');
  });

  it('leaves clean bodies byte-identical on the wire', async () => {
    const body = '今日简报：无异常。';
    await deliver(job('feishu:oc_group1'), body).outcome;
    expect(sendMessage).toHaveBeenCalledWith('account-uuid', 'oc_group1', body);
  });
});

// N-FIX-CRON-RESULT-PUSH-SILENT-SKIP：配了推送目标却没发出去的每条分支都要在运行记录里留下可区分的码。
describe('deliverCronResultToChannel push note on the run record', () => {
  function run(definition: CronJobDefinition, result: unknown, gate?: { skip: 'quiet-watch-round' | 'notify-quiet-round' }) {
    const execution: CronJobExecution = {
      id: 'exec-1', jobId: definition.id, runsOn: 'local', status: 'completed', scheduledAt: 1, retryAttempt: 0,
    };
    const executions = new Map<string, CronJobExecution[]>([[definition.id, [execution]]]);
    const outcome = deliverCronResultToChannel(definition, result, executions, execution.id, {
      getLatestDefinition: () => definition,
      persistAction: async (_id, action) => { definition.action = action; },
    }, gate);
    return { execution, outcome };
  }

  it('writes the missing-channel reason only when the notify gate permits delivery', async () => {
    const saved: CronJobExecution[] = [];
    const save = vi.spyOn(cronPersistence, 'saveCronExecution').mockImplementation(async execution => {
      saved.push({ ...execution });
    });
    try {
      const definition = job();
      await run(definition, '本周简报', { skip: 'notify-quiet-round' }).outcome;
      expect(saved).toHaveLength(0);

      await run(definition, '本周简报').outcome;
      expect(saved).toEqual([expect.objectContaining({
        id: 'exec-1', status: 'completed', pushNote: 'no_delivery_channel',
      })]);
      expect(saved[0].error).toBeUndefined();
      expect(sendMessage).not.toHaveBeenCalled();
    } finally {
      save.mockRestore();
    }
  });

  it('gives each of the four silent branches a different code and never touches status/error', async () => {
    const withLast = job('feishu:oc_group1');
    withLast.action = { ...withLast.action, context: { lastPushedTarget: 'feishu:oc_group1', lastPushedResult: '旧内容' } } as typeof withLast.action;
    const cases: Array<[string, CronJobDefinition, unknown]> = [
      ['empty-result', job('feishu:oc_group1'), ''],
      ['empty-body', job('feishu:oc_group1'), `<cron_snapshot>{"a":1}</cron_snapshot>`],
      ['duplicate', withLast, '旧内容'],
      ['pushed', job('feishu:oc_group1'), '新内容'],
    ];
    const seen: string[] = [];
    for (const [expected, definition, result] of cases) {
      const { execution, outcome } = run(definition, result);
      await outcome;
      expect(execution.pushNote).toBe(expected);
      expect(execution.status).toBe('completed');
      expect(execution.error).toBeUndefined();
      seen.push(execution.pushNote as string);
    }
    expect(new Set(seen).size).toBe(4);
  });

  it('writes the upstream gate codes only when a push target is configured', async () => {
    const quiet = run(job('feishu:oc_group1'), undefined, { skip: 'quiet-watch-round' });
    await quiet.outcome;
    expect(quiet.execution.pushNote).toBe('quiet-watch-round');
    const notify = run(job('feishu:oc_group1'), undefined, { skip: 'notify-quiet-round' });
    await notify.outcome;
    expect(notify.execution.pushNote).toBe('notify-quiet-round');
    const none = run(job(undefined), undefined, { skip: 'quiet-watch-round' });
    await none.outcome;
    expect(none.execution.pushNote).toBeUndefined();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('retains the channel error and marks an unconfirmed send', async () => {
    sendMessage.mockResolvedValueOnce({ success: false, error: 'invalid receive_id' });
    const { execution, outcome } = run(job('feishu:oc_group1'), '内容');
    await outcome;
    expect(execution.error).toBe('结果推送失败：channel did not confirm delivery: invalid receive_id');
    expect(execution.pushNote).toBe('delivery-unconfirmed');
    expect(execution.status).toBe('completed');
  });

  it.each([undefined, '   '])('records the missing push target (%j) without changing run status or error', async (target) => {
    const { execution, outcome } = run(job(target), '内容');
    await outcome;
    expect(execution.pushNote).toBe('no_delivery_channel');
    expect(execution.status).toBe('completed');
    expect(execution.error).toBeUndefined();
    expect(sendMessage).not.toHaveBeenCalled();
  });
});

// ============================================================================
// N-OUTBOUND-SENSITIVE-GUARD-FU1-CRON-DELIVERY — 通道就绪等待（重启/重连竞态）
// ============================================================================
describe('deliverCronResultToChannel channel readiness wait', () => {
  interface MockAccount {
    id: string;
    name: string;
    type: string;
    status: 'disconnected' | 'connecting' | 'connected' | 'error';
    enabled: boolean;
    errorMessage?: string;
  }

  function createEventedChannelManager(initialAccounts: MockAccount[]) {
    const emitter = new EventEmitter();
    let accounts = initialAccounts;
    const activeChannels = new Map<string, object>();

    const manager = {
      getAllAccounts: () => accounts,
      getActiveChannel: (accountId: string) => activeChannels.get(accountId),
      sendMessage,
      on: (event: string, listener: (...args: unknown[]) => void) => emitter.on(event, listener),
      off: (event: string, listener: (...args: unknown[]) => void) => emitter.off(event, listener),
    };
    currentChannelManager = manager;

    return {
      emitter,
      setAccounts(next: MockAccount[], emitAccountsChanged = false) {
        accounts = next;
        if (emitAccountsChanged) emitter.emit('accounts_changed', accounts);
      },
      setStatus(
        accountId: string,
        status: MockAccount['status'],
        options?: { error?: string; attachActiveChannel?: boolean },
      ) {
        const target = accounts.find((account) => account.id === accountId);
        if (target) {
          target.status = status;
          target.errorMessage = options?.error;
        }
        if (options?.attachActiveChannel) {
          activeChannels.set(accountId, { sendMessage });
        } else if (status !== 'connected') {
          activeChannels.delete(accountId);
        }
        emitter.emit('account_status_change', accountId, status, options?.error);
      },
      listenerCount() {
        return emitter.listenerCount('account_status_change') + emitter.listenerCount('accounts_changed');
      },
    };
  }

  function runWithRecord(
    definition: CronJobDefinition,
    result: unknown,
    startedAt?: number,
  ) {
    const execution: CronJobExecution = {
      id: 'exec-wait-1',
      jobId: definition.id,
      runsOn: 'local',
      status: 'completed',
      scheduledAt: 1,
      ...(startedAt === undefined ? {} : { startedAt }),
      retryAttempt: 0,
      result,
    };
    const executions = new Map<string, CronJobExecution[]>([[definition.id, [execution]]]);
    const persistAction = vi.fn(async (_jobId: string, action: CronJobAction) => {
      definition.action = action;
    });
    const outcome = deliverCronResultToChannel(definition, result, executions, execution.id, {
      getLatestDefinition: () => definition,
      persistAction,
    });
    return { execution, outcome, persistAction };
  }

  it('waits for a connecting enabled account to become active and sends masked text', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T12:00:00Z'));
    const account: MockAccount = {
      id: 'acc-1',
      name: '飞书 · Neo 助手',
      type: 'feishu',
      status: 'connecting',
      enabled: true,
    };
    const harness = createEventedChannelManager([account]);
    const rawBody = '周报摘要：测试卡 4111 1111 1111 1111 已核对。';
    const maskedBody = '周报摘要：测试卡 [credit card hidden] 已核对。';

    const { execution, outcome, persistAction } = runWithRecord(job('feishu:oc_group1'), rawBody);
    await vi.advanceTimersByTimeAsync(100);
    expect(sendMessage).not.toHaveBeenCalled();

    // 模拟真实飞书握手顺序：channel 先发 status_change('connected')，此时 activeChannels 尚未挂载；
    // 随后 ChannelManager 挂载 activeChannels 并再次发 account_status_change('connected')。
    harness.setStatus('acc-1', 'connected', { attachActiveChannel: false });
    await vi.advanceTimersByTimeAsync(10);
    expect(sendMessage).not.toHaveBeenCalled();

    harness.setStatus('acc-1', 'connected', { attachActiveChannel: true });
    const result = await outcome;

    expect(result).toEqual({ delivered: true, pushedBody: rawBody, note: 'pushed' });
    expect(sendMessage).toHaveBeenCalledWith('acc-1', 'oc_group1', maskedBody);
    expect(execution.pushNote).toBe('pushed');
    expect(execution.error).toBeUndefined();
    expect(persistAction).toHaveBeenCalledTimes(1);
    expect(harness.listenerCount()).toBe(0);
  });

  it('waits for a disk-configured enabled account that has not finished loadAccounts() yet', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T12:00:00Z'));
    const harness = createEventedChannelManager([]);
    secureStorageGet.mockImplementation((key) =>
      key === 'channel.accounts'
        ? JSON.stringify([{ id: 'acc-disk', name: '飞书测试', type: 'feishu', enabled: true, status: 'disconnected' }])
        : undefined,
    );
    const rawBody = '重启补跑周报：卡号 4111 1111 1111 1111。';

    const { execution, outcome, persistAction } = runWithRecord(job('feishu:oc_group1'), rawBody);
    await vi.advanceTimersByTimeAsync(200);
    expect(sendMessage).not.toHaveBeenCalled();

    // 模拟 channelManager.loadAccounts() 静默加载账号（不发 accounts_changed），随后 connectAccount 开始连接
    const loaded: MockAccount = {
      id: 'acc-disk',
      name: '飞书测试',
      type: 'feishu',
      status: 'disconnected',
      enabled: true,
    };
    harness.setAccounts([loaded], false);
    harness.setStatus('acc-disk', 'connecting');
    await vi.advanceTimersByTimeAsync(500);
    expect(sendMessage).not.toHaveBeenCalled();

    harness.setStatus('acc-disk', 'connected', { attachActiveChannel: true });
    const result = await outcome;

    expect(result).toEqual({ delivered: true, pushedBody: rawBody, note: 'pushed' });
    expect(sendMessage).toHaveBeenCalledWith('acc-disk', 'oc_group1', '重启补跑周报：卡号 [credit card hidden]。');
    expect(execution.pushNote).toBe('pushed');
    expect(execution.error).toBeUndefined();
    expect(persistAction).toHaveBeenCalledTimes(1);
    expect(harness.listenerCount()).toBe(0);
  });

  it('keeps waiting through a retryable transient error until the retry connects', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T12:00:00Z'));
    const account: MockAccount = {
      id: 'acc-retry',
      name: '飞书测试',
      type: 'feishu',
      status: 'connecting',
      enabled: true,
    };
    const harness = createEventedChannelManager([account]);

    const { execution, outcome } = runWithRecord(job('feishu:oc_group1'), '重试后送达');
    await vi.advanceTimersByTimeAsync(50);

    harness.setStatus('acc-retry', 'error', { error: '连不上飞书服务器，正在自动重试' });
    harness.setStatus('acc-retry', 'connecting', { error: '重连中（第 1 次）：连不上飞书服务器，正在自动重试' });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sendMessage).not.toHaveBeenCalled();

    harness.setStatus('acc-retry', 'connected', { attachActiveChannel: true });
    const result = await outcome;

    expect(result).toEqual({ delivered: true, pushedBody: '重试后送达', note: 'pushed' });
    expect(execution.pushNote).toBe('pushed');
    expect(execution.error).toBeUndefined();
    expect(harness.listenerCount()).toBe(0);
  });

  it('fails immediately in 0ms with not configured when absent from memory and SecureStorage', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T12:00:00Z'));
    const harness = createEventedChannelManager([]);
    secureStorageGet.mockReturnValue(undefined);

    const { execution, outcome, persistAction } = runWithRecord(job('feishu:oc_group1'), '内容');
    // 不推进任何 fake timer，必须立即 settle
    const result = await outcome;

    expect(result.delivered).toBe(false);
    expect(result.reason).toContain('not configured');
    expect(execution.error).toContain('结果推送失败');
    expect(execution.pushNote).toBeUndefined();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(persistAction).not.toHaveBeenCalled();
    expect(harness.listenerCount()).toBe(0);
  });

  it('fails after CHANNEL_READY_WAIT_MS timeout without updating lastPushedResult', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T12:00:00Z'));
    const account: MockAccount = {
      id: 'acc-timeout',
      name: '飞书测试',
      type: 'feishu',
      status: 'disconnected',
      enabled: true,
    };
    const harness = createEventedChannelManager([account]);

    const { execution, outcome, persistAction } = runWithRecord(job('feishu:oc_group1'), '超时内容');
    await vi.advanceTimersByTimeAsync(CRON_GUARDRAILS.CHANNEL_READY_WAIT_MS);
    const result = await outcome;

    expect(result.delivered).toBe(false);
    expect(result.reason).toContain(`${CRON_GUARDRAILS.CHANNEL_READY_WAIT_MS}ms`);
    expect(execution.error).toContain('结果推送失败');
    expect(execution.pushNote).toBeUndefined();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(persistAction).not.toHaveBeenCalled();
    expect(harness.listenerCount()).toBe(0);

    // 同一 disconnected 账号超时后，后续运行不重复空等 45s，立即失败；恢复连接后自动恢复。
    const second = runWithRecord(job('feishu:oc_group1'), '第二次超时内容');
    const secondResult = await second.outcome;
    expect(secondResult.delivered).toBe(false);
    expect(secondResult.reason).toContain('disconnected');
    expect(harness.listenerCount()).toBe(0);

    harness.setStatus('acc-timeout', 'connected', { attachActiveChannel: true });
    const third = await runWithRecord(job('feishu:oc_group1'), '恢复后内容').outcome;
    expect(third).toEqual({ delivered: true, pushedBody: '恢复后内容', note: 'pushed' });
  });

  it('caps readiness wait before the wall-clock next tick of a short-interval local job', async () => {
    vi.useFakeTimers();
    // 钟面 :50 重启补跑 1 分钟周期任务：intervalToCron 下一跳在 :00（10s 后），留 5s 余量 → 最多等 5s，
    // 绝不跨过 :00 导致下一趟被 inFlightJobIds/protect 跳过。
    vi.setSystemTime(new Date('2026-12-09T12:00:50Z'));
    const account: MockAccount = {
      id: 'acc-cadence',
      name: '飞书测试',
      type: 'feishu',
      status: 'connecting',
      enabled: true,
    };
    const harness = createEventedChannelManager([account]);
    const shortIntervalJob: CronJobDefinition = {
      ...job('feishu:oc_group1'),
      scheduleType: 'every',
      schedule: { type: 'every', interval: 1, unit: 'minutes' },
    };

    const { outcome } = runWithRecord(shortIntervalJob, '高频任务正文');
    await vi.advanceTimersByTimeAsync(5_000);
    const result = await outcome;

    expect(result.delivered).toBe(false);
    expect(result.reason).toContain('5000ms');
    expect(harness.listenerCount()).toBe(0);
  });

  it('still delivers immediately when an inbound error left status=error on an active channel', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T12:00:00Z'));
    const account: MockAccount = {
      id: 'acc-active-err',
      name: '飞书测试',
      type: 'feishu',
      status: 'connected',
      enabled: true,
    };
    const harness = createEventedChannelManager([account]);
    harness.setStatus('acc-active-err', 'connected', { attachActiveChannel: true });
    // 模拟 ChannelManager.ts:393 入站处理抛错：只把 status 写成 error，不摘 activeChannels。
    account.status = 'error';
    account.errorMessage = 'inbound handler failed';

    const { execution, outcome } = runWithRecord(job('feishu:oc_group1'), '仍可投递的正文');
    const result = await outcome;

    expect(result).toEqual({ delivered: true, pushedBody: '仍可投递的正文', note: 'pushed' });
    expect(sendMessage).toHaveBeenCalledWith('acc-active-err', 'oc_group1', '仍可投递的正文');
    expect(execution.pushNote).toBe('pushed');
    expect(execution.error).toBeUndefined();
    expect(harness.listenerCount()).toBe(0);
  });

  it('fails fast without waiting when an account is already parked in reconnect backoff beyond wait budget', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T12:00:00Z'));
    const account: MockAccount = {
      id: 'acc-backoff',
      name: '飞书测试',
      type: 'feishu',
      status: 'connecting',
      enabled: true,
      errorMessage: '重连中（第 2 次）：连不上飞书服务器，正在自动重试',
    };
    const harness = createEventedChannelManager([account]);

    const { execution, outcome, persistAction } = runWithRecord(job('feishu:oc_group1'), '退避期间内容');
    const result = await outcome;

    expect(result.delivered).toBe(false);
    expect(result.reason).toContain('reconnect backoff');
    expect(execution.error).toContain('结果推送失败');
    expect(persistAction).not.toHaveBeenCalled();
    expect(harness.listenerCount()).toBe(0);
  });

  it('preserves first-match account selection and does not switch bots when another feishu account is connected', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T12:00:00Z'));
    const firstDisabled: MockAccount = {
      id: 'acc-primary',
      name: '飞书主号',
      type: 'feishu',
      status: 'disconnected',
      enabled: false,
    };
    const secondConnected: MockAccount = {
      id: 'acc-secondary',
      name: '飞书副号',
      type: 'feishu',
      status: 'connected',
      enabled: true,
    };
    const harness = createEventedChannelManager([firstDisabled, secondConnected]);
    harness.setStatus('acc-secondary', 'connected', { attachActiveChannel: true });

    const { outcome } = runWithRecord(job('feishu:oc_group1'), '不许切号');
    const result = await outcome;

    expect(result.delivered).toBe(false);
    expect(result.reason).toContain('disabled');
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('unwraps shell action stdout and masks sensitive text before sending', async () => {
    const shellDefinition: CronJobDefinition = {
      ...job('feishu:oc_group1'),
      action: { type: 'shell', command: 'cat digest.txt' },
    };
    const { outcome } = runWithRecord(shellDefinition, {
      stdout: '周报卡号 4111 1111 1111 1111\n',
      stderr: '',
    });
    const result = await outcome;

    expect(result).toEqual({
      delivered: true,
      pushedBody: '周报卡号 4111 1111 1111 1111',
      note: 'pushed',
    });
    expect(sendMessage).toHaveBeenCalledWith('account-uuid', 'oc_group1', '周报卡号 [credit card hidden]');
  });

  it('aborts early without waiting for timeout when the account is disabled', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T12:00:00Z'));
    const account: MockAccount = {
      id: 'acc-disabled',
      name: '飞书测试',
      type: 'feishu',
      status: 'connecting',
      enabled: true,
    };
    const harness = createEventedChannelManager([account]);

    const { execution, outcome, persistAction } = runWithRecord(job('feishu:oc_group1'), '停用内容');
    await vi.advanceTimersByTimeAsync(50);

    account.enabled = false;
    harness.setAccounts([account], true);
    const result = await outcome;

    expect(result.delivered).toBe(false);
    expect(result.reason).toContain('disabled');
    expect(execution.error).toContain('结果推送失败');
    expect(execution.pushNote).toBeUndefined();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(persistAction).not.toHaveBeenCalled();
    expect(harness.listenerCount()).toBe(0);
  });

  it('aborts early without waiting for timeout on a permanent connect error', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T12:00:00Z'));
    const account: MockAccount = {
      id: 'acc-perm-err',
      name: '飞书测试',
      type: 'feishu',
      status: 'connecting',
      enabled: true,
    };
    const harness = createEventedChannelManager([account]);

    const { execution, outcome, persistAction } = runWithRecord(job('feishu:oc_group1'), '凭据错内容');
    await vi.advanceTimersByTimeAsync(50);

    harness.setStatus('acc-perm-err', 'error', { error: '飞书应用凭据或权限有误，请检查 App ID 和 App Secret' });
    const result = await outcome;

    expect(result.delivered).toBe(false);
    expect(result.reason).toContain('failed to connect');
    expect(execution.error).toContain('结果推送失败');
    expect(execution.pushNote).toBeUndefined();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(persistAction).not.toHaveBeenCalled();
    expect(harness.listenerCount()).toBe(0);
  });
});


describe('cron delivery receipt recovery', () => {
  const runId = 'receipt-run';
  const body = 'Receipt recovery fixture';
  let dir: string;
  let inbox: Database.Database;
  let definition: CronJobDefinition;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cron-receipt-'));
    databaseState.db = new Database(join(dir, 'sender.sqlite'));
    applySchema(databaseState.db, createLogger('CronReceiptTest'));
    inbox = new Database(join(dir, 'inbox.sqlite'));
    // No uniqueness constraint: a second external write must be detectable.
    inbox.exec('CREATE TABLE inbox (delivery_key TEXT, body TEXT)');
    definition = job('feishu:oc_group1');
    await saveCronJob(definition);
    await saveCronExecution({
      id: runId, jobId: definition.id, runsOn: 'local', status: 'completed',
      scheduledAt: 1, completedAt: 2, retryAttempt: 0, result: body,
    });
  });

  afterEach(() => {
    databaseState.db?.close();
    databaseState.db = null;
    inbox?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function receiptCount() {
    const row = inbox.prepare('SELECT count(*) AS writes FROM inbox WHERE delivery_key = ?')
      .get(runId) as { writes: number };
    return row.writes;
  }

  function receiveThen(ack: () => unknown) {
    sendMessage.mockImplementation((_account, _chat, text: string) => {
      inbox.prepare('INSERT INTO inbox (delivery_key, body) VALUES (?, ?)').run(runId, text);
      return ack();
    });
  }

  function replay() {
    // Reload the execution from the durable sender ledger each time.
    const run = loadCronExecutionById(runId);
    if (!run) throw new Error('missing sender run');
    return deliverCronResultToChannel(definition, body, new Map([[definition.id, [run]]]), runId, {
      getLatestDefinition: () => definition,
      persistAction: async () => { throw new Error('injected last-pushed write failure'); },
    });
  }

  function restartSender() {
    databaseState.db?.close();
    databaseState.db = new Database(join(dir, 'sender.sqlite'));
    const row = databaseState.db.prepare('SELECT action FROM cron_jobs WHERE id = ?')
      .get(definition.id) as { action: string };
    definition = { ...definition, action: JSON.parse(row.action) as CronJobAction };
    currentChannelManager = { getAllAccounts, sendMessage };
  }

  it.each(['throws after delivery', 'returns timeout after delivery', 'cannot persist ACK'] as const)(
    'preserves one inbox write across restart when the sender %s', async fault => {
      if (fault === 'cannot persist ACK') {
        databaseState.db?.exec(`
          CREATE TRIGGER fail_ack BEFORE INSERT ON cron_executions
          WHEN NEW.push_note = 'pushed'
          BEGIN SELECT RAISE(ABORT, 'injected ACK write failure'); END
        `);
      }
      receiveThen(() => {
        if (fault === 'throws after delivery') throw new Error('ACK lost');
        if (fault === 'returns timeout after delivery') return { success: false, error: 'ACK timeout' };
        return { success: true, messageId: 'fake-ack' };
      });
      await replay();
      expect(receiptCount()).toBe(1);
      restartSender();
      const beforeRetry = loadCronExecutionById(runId);
      const outcome = await replay();
      expect(receiptCount()).toBe(1);
      expect(outcome).toMatchObject({ delivered: false, note: 'delivery-unconfirmed' });
      expect(beforeRetry).toMatchObject({ status: 'completed', result: body, pushNote: 'delivery-unconfirmed' });
      expect(loadCronExecutionById(runId)).toEqual(beforeRetry);
    },
  );

  it('records a failure before send and permits the first delivery after restart', async () => {
    receiveThen(() => ({ success: true, messageId: 'fake-ack' }));
    getAllAccounts.mockReturnValue([]);
    expect(await replay()).toMatchObject({ delivered: false, reason: expect.stringContaining('not configured') });
    expect(receiptCount()).toBe(0);
    expect(loadCronExecutionById(runId)).toMatchObject({
      status: 'completed', result: body, error: expect.stringContaining('not configured'),
    });
    expect(loadCronExecutionById(runId)?.pushNote).toBeUndefined();
    restartSender();
    getAllAccounts.mockReturnValue([feishuAccount]);
    expect(await replay()).toMatchObject({ delivered: true, note: 'pushed' });
    expect(receiptCount()).toBe(1);
    restartSender();
    expect((await replay()).delivered).toBe(false);
    expect(receiptCount()).toBe(1);
    expect(loadCronExecutionById(runId)).toMatchObject({ status: 'completed', result: body, pushNote: 'pushed' });
    expect(loadCronExecutionById(runId)?.error).toBeUndefined();
  });

  it('does not send when the initial reservation cannot be written', async () => {
    databaseState.db?.exec(`
      CREATE TRIGGER fail_reservation BEFORE UPDATE OF push_note ON cron_executions
      WHEN NEW.push_note = 'delivery-unconfirmed'
      BEGIN SELECT RAISE(ABORT, 'injected reservation write failure'); END
    `);
    receiveThen(() => ({ success: true, messageId: 'fake-ack' }));
    expect(await replay()).toMatchObject({ delivered: false, reason: expect.stringContaining('injected reservation write failure') });
    expect(receiptCount()).toBe(0);
    expect(loadCronExecutionById(runId)?.pushNote).toBeUndefined();
    restartSender();
    databaseState.db?.exec('DROP TRIGGER fail_reservation');
    expect(await replay()).toMatchObject({ delivered: true, note: 'pushed' });
    expect(receiptCount()).toBe(1);
  });

  it('reserves one inbox write when the same run is replayed concurrently', async () => {
    receiveThen(() => ({ success: true, messageId: 'fake-ack' }));
    const outcomes = await Promise.all([replay(), replay()]);
    expect(outcomes.filter(outcome => outcome.delivered)).toHaveLength(1);
    expect(receiptCount()).toBe(1);
    expect(loadCronExecutionById(runId)?.pushNote).toBe('pushed');
  });

  it('keeps the recorded send when the destination is removed before a replay', async () => {
    receiveThen(() => ({ success: true, messageId: 'fake-ack' }));
    expect(await replay()).toMatchObject({ delivered: true, note: 'pushed' });
    definition.resultChannel = undefined;
    restartSender();
    await expect(replay()).resolves.toEqual({ delivered: false });
    expect(receiptCount()).toBe(1);
    expect(loadCronExecutionById(runId)).toMatchObject({ status: 'completed', result: body, pushNote: 'pushed' });
  });

  it('records observe mode and no target without external writes or push errors', async () => {
    receiveThen(() => { throw new Error('unexpected send'); });
    const target = definition.resultChannel;
    definition.resultChannel = undefined;
    await expect(replay()).resolves.toEqual({ delivered: false, note: 'no_delivery_channel' });
    expect(receiptCount()).toBe(0);
    expect(loadCronExecutionById(runId)?.error).toBeUndefined();
    expect(loadCronExecutionById(runId)).toMatchObject({ status: 'completed', result: body, pushNote: 'no_delivery_channel' });
    definition = {
      ...definition, resultChannel: target, scheduleType: 'event', actionMode: 'observe',
      schedule: { type: 'event', source: 'channel', accountId: 'test-account', chatId: 'test-chat', eventName: 'message' },
    };
    await expect(replay()).resolves.toMatchObject({ delivered: false, observed: true, note: 'observe-mode' });
    expect(receiptCount()).toBe(0);
    expect(loadCronExecutionById(runId)).toMatchObject({ status: 'completed', result: body, pushNote: 'observe-mode' });
    expect(loadCronExecutionById(runId)?.error).toBeUndefined();
  });
});
