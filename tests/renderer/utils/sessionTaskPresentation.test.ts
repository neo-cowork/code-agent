import { describe, expect, it } from 'vitest';
import { getHeldBackgroundShellCopy } from '../../../src/shared/i18n/heldBackgroundShell';
import { TASK_STATUS_UNCHANGED_HINT } from '../../../src/shared/constants/sessionCommandCenter';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';
import { formatSessionTaskOutput } from '../../../src/renderer/utils/sessionTaskPresentation';

const rawStatus = [
  '1. 写稿 [running] id=session-work-running',
  '2. 校对 [completed] id=session-work-completed',
  '3. 发布 [failed] id=session-work-failed',
  '4. 归档 [cancelled] id=session-work-cancelled',
].join('\n');

const statusMetadata = {
  sessionTask: {
    outcome: 'status',
    tasks: [
      { shortName: '写稿', status: 'running' },
      { shortName: '校对', status: 'completed', detail: '已经核对' },
      { shortName: '发布', status: 'failed', detail: '服务暂时不可用' },
      { shortName: '归档', status: 'cancelled' },
    ],
  },
};

describe('sessionTaskPresentation', () => {
  it('renders structured running, completed, failed, and interrupted statuses in plain zh and en', () => {
    expect(formatSessionTaskOutput(statusMetadata, rawStatus, zh)).toBe([
      '写稿　进行中',
      '校对　已完成：已经核对',
      '发布　失败：服务暂时不可用',
      '归档　已中断',
    ].join('\n'));
    expect(formatSessionTaskOutput(statusMetadata, rawStatus, en)).toBe([
      '写稿 — Running',
      '校对 — Completed: 已经核对',
      '发布 — Failed: 服务暂时不可用',
      '归档 — Interrupted',
    ].join('\n'));
  });

  it('renders accepted, queued, and reused outcomes without model-facing ids or outcome tokens', () => {
    expect(formatSessionTaskOutput({
      sessionTask: { outcome: 'accepted', tasks: [{ shortName: '小测', status: 'running' }] },
    }, 'accepted raw id=session-work-a', zh)).toBe('已在后台开始：小测，完成后会告诉你。');
    expect(formatSessionTaskOutput({
      sessionTask: { outcome: 'queued', tasks: [{ shortName: '校对', status: 'queued' }] },
    }, 'queued raw id=session-work-b', en)).toBe('Queued: 校对. It will start automatically when its turn comes.');
    expect(formatSessionTaskOutput({
      sessionTask: { outcome: 'reused', tasks: [{ shortName: '写稿', status: 'running' }] },
    }, 'reused raw id=session-work-c', zh)).toBe('继续跟踪后台任务：写稿　进行中');
  });

  it('preserves replacement confirmation without exposing internal state or ids', () => {
    const metadata = { sessionTask: { outcome: 'accepted', tasks: [{ shortName: '简报', status: 'running' }] }, sessionTaskReplacement: { shortName: '周报', stopped: true } };
    expect(formatSessionTaskOutput(metadata, 'accepted id=session-work-x', zh)).toBe('已停止「周报」。已在后台开始：简报，完成后会告诉你。');
    expect(formatSessionTaskOutput(metadata, 'accepted id=session-work-x', en)).toContain('Stopped “周报”. ');
  });

  it('keeps result details and filenames without exposing the workspace prefix or raw file tools', () => {
    const metadata = { sessionTaskWorkspaceRoots: ['/work/My Project'], sessionTask: {
      outcome: 'status', tasks: [{ shortName: '报告', status: 'completed', detail: '已用 Read 核对，写入 /work/My Project/报告.md。' }],
    } };
    expect(formatSessionTaskOutput(metadata, '', zh)).toBe('报告　已完成：已用 读取文件 核对，写入 报告.md。');
    expect(formatSessionTaskOutput(metadata, '', en)).toBe('报告 — Completed: 已用 Read file 核对，写入 报告.md。');
    expect(metadata.sessionTask.tasks[0].detail).toContain('/work/My Project/报告.md');
  });

  it('localizes background file actions without changing shared approval labels', () => {
    const metadata = { sessionTask: { outcome: 'status', tasks: [
      { shortName: '报告', status: 'completed', detail: 'Write 后用 Edit 修改。' },
    ] } };
    expect(formatSessionTaskOutput(metadata, '', zh)).toBe('报告　已完成：写入文件 后用 编辑文件 修改。');
    expect(formatSessionTaskOutput(metadata, '', en)).toBe('报告 — Completed: Write file 后用 Edit file 修改。');
  });

  it('preserves the old raw output when sessionTask metadata is absent or invalid', () => {
    expect(formatSessionTaskOutput(undefined, rawStatus, zh)).toBe(rawStatus);
    expect(formatSessionTaskOutput({ sessionTask: { outcome: 'status', tasks: [] } }, rawStatus, en))
      .toBe(rawStatus);
  });

  it('hides the model-facing Agent ID suffix of background sub-agent rows (only and mixed with tasks), zh and en', () => {
    const only = '- coder ：进行中，已用时3 秒（Agent ID: agent_coder_123）\n没有剩余时间数据，请勿估算完成时间。';
    for (const t of [zh, en]) {
      const out = formatSessionTaskOutput({ sessionTask: { outcome: 'status', tasks: [] } }, only, t);
      expect(out).toContain('coder ：进行中，已用时3 秒');
      expect(out).not.toMatch(/Agent ID|agent_/);
    }
    const mixed = `1. 写稿：进行中\n${only}`;
    for (const t of [zh, en]) {
      const out = formatSessionTaskOutput(statusMetadata, mixed, t);
      expect(out).not.toMatch(/Agent ID|agent_/);
      const out2 = formatSessionTaskOutput({ sessionTask: { outcome: 'status', tasks: [{ shortName: '写稿', status: 'running' }] } }, mixed, t);
      expect(out2).not.toMatch(/Agent ID|agent_/);
    }
  });

  // N-FIX-BGTASK-STATUS-POLL-TRIPLE-CARDS-REST1：task_status 同 turn 去重回短提示时
  // meta 原样保留，卡片文案必须与全量回答逐字一致；提示行本身不含内部 id 与英文状态词。
  it('renders the dedupe hint card exactly like the full answer, without ids or English state words', () => {
    const meta = { sessionTask: { outcome: 'status', tasks: [
      { shortName: '写稿', status: 'running' },
      { shortName: '校对', status: 'completed', detail: '已经核对' },
    ] } };
    const fullRaw = '1. 写稿 [running] id=session-work-running\n2. 校对 [completed] id=session-work-completed：已经核对';
    // 行形状由 tests/unit/services/sessionCommandCenter.test.ts 的去重用例钉死（生产 hint 字节）
    const hintRaw = `${TASK_STATUS_UNCHANGED_HINT}\n1. 写稿：进行中\n- 校对：已完成`;
    expect(formatSessionTaskOutput(meta, fullRaw, zh)).toBe('写稿　进行中\n校对　已完成：已经核对');
    expect(formatSessionTaskOutput(meta, hintRaw, zh)).toBe(formatSessionTaskOutput(meta, fullRaw, zh));
    expect(formatSessionTaskOutput(meta, hintRaw, en)).toBe(formatSessionTaskOutput(meta, fullRaw, en));
    expect(formatSessionTaskOutput(meta, hintRaw, zh)).not.toContain('session-work-');
    expect(formatSessionTaskOutput(meta, hintRaw, zh)).not.toMatch(/\[(running|completed|failed|cancelled|queued)\]/);
  });

  it('keeps the sub-agent-only dedupe hint readable with the Agent ID suffix as the only identifier', () => {
    const hint = `${TASK_STATUS_UNCHANGED_HINT}\n- 调研 ：进行中（Agent ID: subagent-bg-abc123）`;
    const out = formatSessionTaskOutput({ sessionTask: { outcome: 'status', tasks: [] } }, hint, zh);
    expect(out).toContain('调研 ：进行中');
    expect(out).not.toMatch(/Agent ID|subagent-bg-/);
    expect(hint).not.toMatch(/\b(running|completed|failed|cancelled|queued)\b/);
  });
});

it('shows the command limit instead of stale running text for status and reuse in both languages', () => {
  for (const outcome of ['status', 'reused']) {
    const meta = { sessionTask: { outcome, tasks: [
      { shortName: 'Backup', status: 'running', commandTimedOut: true, detail: 'Running ./backup.sh' },
    ] } };
    expect(formatSessionTaskOutput(meta, 'delegate_task', zh)).toContain('已达到运行时限，已停止');
    expect(formatSessionTaskOutput(meta, 'delegate_task', en)).toContain('Stopped at the time limit');
    for (const t of [zh, en]) {
      expect(formatSessionTaskOutput(meta, 'delegate_task', t)).not.toMatch(/进行中|Running|delegate_task|backup\.sh/);
    }
  }
});

it('matches both ordinary rerun prompts and formats recorded limits without long fractions', () => {
  const english = getHeldBackgroundShellCopy('en');
  const chinese = getHeldBackgroundShellCopy('zh');
  expect(english.rerunRequest).toBe(en.chat.taskTimeoutRerunPrompt);
  expect(chinese.rerunRequest).toBe(zh.chat.taskTimeoutRerunPrompt);
  expect(english.timeout(1)).toContain('(1 minute)');
  expect(english.timeout(100 / 60)).toContain('(1.67 minutes)');
  expect(chinese.timeout(100 / 60)).toContain('1.67 分钟');
});

it('keeps approval, partial work and delivered outcomes separate from a timed-out command', () => {
  for (const t of [zh, en]) {
    const copy = t.sessionTaskPresentation;
    for (const [task, expected] of [
      [{ status: 'running', awaitingApproval: true }, copy.awaitingApproval],
      [{ status: 'failed', partial: true }, copy.partial],
      [{ status: 'failed' }, copy.status.failed],
      [{ status: 'completed', delivered: true }, copy.status.completed],
      [{ status: 'completed' }, copy.helperFinished],
    ] as const) {
      const tasks = [{ ...task, shortName: 'Backup', commandTimedOut: true, detail: 'Running ./weekly.sh' }];
      const text = formatSessionTaskOutput({ sessionTask: { outcome: 'status', tasks } }, '', t);
      expect(text).toContain(expected);
      expect(text).toContain(copy.commandTimedOut);
      expect(text).not.toMatch(/Running|weekly[.]sh/);
    }
  }
});
