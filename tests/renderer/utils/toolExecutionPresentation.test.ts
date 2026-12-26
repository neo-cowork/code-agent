import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '../../../src/shared/contract/tool';
import type { PermissionRequest } from '../../../src/shared/contract';
import { AgentFailureCode, HostReasonCode } from '../../../src/shared/contract';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import {
  buildToolErrorActions,
  formatToolDuration,
  getToolCapabilitySource,
  humanizeToolError,
  humanizeToolFailureReason,
  isAutoLoadedRetry,
  isEscalatedToolError,
  isToolInterruptionPlaceholder,
  resolveCollapsedFailureSummary,
  resolveToolTerminalOutcomeKey,
} from '../../../src/renderer/utils/toolExecutionPresentation';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';
import { SANDBOX_APPROVED_RM_STILL_DENIED_FAILURE_CODE } from '../../../src/shared/constants';

function makeToolCall(overrides: Partial<ToolCall> & Pick<ToolCall, 'name'>): ToolCall {
  return {
    id: 'tool-1',
    arguments: {},
    ...overrides,
  };
}

describe('toolExecutionPresentation', () => {
  it.each([zh, en])('uses a localized reason for a denied Reminders read', (translations) => {
    const call = makeToolCall({
      name: 'reminders',
      result: {
        toolCallId: 'tool-1',
        success: false,
        error: 'The complete user-facing answer is exactly this single everyday sentence',
        metadata: { code: 'not_authorized', accessProbeDenied: true },
      },
    });
    expect(humanizeToolFailureReason(call, translations)).toBe(translations.toolErrors.remindersReadDenied);
    expect(resolveCollapsedFailureSummary(call, translations)).toBeNull();
  });

  it.each([
    [zh, '等你允许访问邮件', '等你允许访问提醒事项', '请在 macOS 弹出的窗口中允许访问，然后再问一次。'],
    [en, 'Waiting for you to allow Mail', 'Waiting for you to allow Reminders', 'Answer the macOS dialog, then ask again.'],
  ] as const)('⑤ uses the pending-authorization copy in the folded and expanded tool row', (t, mail, reminders, detail) => {
    for (const name of ['mail', 'mail_draft', 'mail_send', 'reminders', 'reminders_create', 'reminders_update', 'reminders_delete']) {
      const metadata = { code: 'awaiting_permission' };
      const error = 'Waiting for permission.';
      const call = makeToolCall({ name, result: { toolCallId: 'tool-1', success: false, error, metadata } });
      const summary = name.startsWith('mail') ? mail : reminders;
      expect(humanizeToolError(error, name, t, metadata)).toEqual({ summary, detail });
      const folded = humanizeToolFailureReason(call, t);
      expect(resolveCollapsedFailureSummary(call, t)).toBeNull();
      expect(humanizeToolFailureReason({ ...call, result: { ...call.result!, userMessage: 'Generic result' } }, t)).toBe(folded);
      expect(folded).toContain(summary);
      expect(folded).toContain(detail);
      expect(folded).not.toMatch(/timed out|timeout|did not respond|超时/i);
    }
  });

  it.each([
    [zh, 'awaiting_permission', '等待你允许访问照片'],
    [en, 'awaiting_permission', 'Waiting for you to allow Photos'],
    [zh, 'not_authorized', '系统设置 > 隐私与安全性 > 自动化'],
    [en, 'not_authorized', 'System Settings > Privacy & Security > Automation'],
    [zh, 'timeout', '试试较小的相册'],
    [en, 'timeout', 'try a smaller album'],
    [zh, 'not_found', '检查相册名称'],
    [en, 'not_found', 'Check the album name'],
    [zh, 'PHOTOS_DISABLED', '在能力中心的连接器中启用照片'],
    [en, 'PHOTOS_DISABLED', 'Enable Photos in Capability Hub > Connectors'],
    [zh, 'PHOTO_ARCHIVE_UNAVAILABLE', '当前安装的版本无法整理照片'],
    [en, 'PHOTO_ARCHIVE_UNAVAILABLE', 'Photo organizing is unavailable in this installation'],
  ] as const)('keeps the localized Photos next step in folded and expanded failures ($1)', (t, code, nextStep) => {
    const metadata = { code };
    const error = 'Command failed: osascript';
    const call = makeToolCall({ name: 'photo_archive', result: { toolCallId: 'tool-1', success: false, error, metadata } });
    const reason = humanizeToolFailureReason(call, t);
    expect(reason).toContain(nextStep);
    expect(reason).not.toContain(error);
    expect(humanizeToolError(error, call.name, t, metadata)).toEqual({ summary: reason });
    expect(resolveCollapsedFailureSummary(call, t)).toBeNull();
    expect(buildToolErrorActions(call, undefined, t).errorText).toBe(reason);
  });

  it('classifies tool source for builtin, mcp, computer, and memory tools', () => {
    expect(getToolCapabilitySource('Read')).toBe('builtin');
    expect(getToolCapabilitySource('mcp__github__get_issue')).toBe('mcp');
    expect(getToolCapabilitySource('computer_use')).toBe('computer');
    expect(getToolCapabilitySource('memory_write')).toBe('memory');
  });

  it('formats durations consistently for meta rows', () => {
    expect(formatToolDuration(420)).toBe('420ms');
    expect(formatToolDuration(1250)).toBe('1.3s');
    expect(formatToolDuration(12000)).toBe('12s');
    expect(formatToolDuration(65000)).toBe('1m 5s');
  });

  it('detects auto-loaded retry results as benign', () => {
    expect(isAutoLoadedRetry({ autoLoaded: true })).toBe(true);
    expect(isAutoLoadedRetry({ autoLoadedTools: 'WebFetch' })).toBe(true);
    expect(isAutoLoadedRetry({})).toBe(false);
    expect(isAutoLoadedRetry(null)).toBe(false);
    expect(isAutoLoadedRetry(undefined)).toBe(false);
  });

  it('humanizes cancellation and crash closure placeholders without exposing their stored text', () => {
    const cancelled = '[no result: this tool call was cancelled before a result was recorded; do not assume it ran or succeeded]';
    const crashed = 'interrupted: process crashed before a result was recorded; do not assume it ran or succeeded';

    expect(isToolInterruptionPlaceholder(cancelled)).toBe(true);
    expect(isToolInterruptionPlaceholder(crashed)).toBe(true);
    expect(humanizeToolError(cancelled, 'Read', zh)).toEqual({
      summary: zh.outcomeWords['interrupted-unknown'].badge.label,
      detail: zh.outcomeWords['interrupted-unknown'].badge.reason,
    });
    expect(humanizeToolError(crashed, 'Read', en)).toEqual({
      summary: en.outcomeWords['interrupted-restart'].badge.label,
      detail: en.outcomeWords['interrupted-restart'].badge.reason,
    });
  });

  it('still shows the interrupted-by-restart word when a question card settle text carries the re-ask sentence', () => {
    // host 给崩溃中断的提问卡在原占位句后追加了一句给模型的话；renderer 仍要认出「已中断」，且不把原文上屏
    const crashedQuestion = 'interrupted: process crashed before a result was recorded; do not assume it ran or succeeded. '
      + 'It was the previous app process that stopped, not this question card, so the question was never answered; '
      + 'if you still need the answer, call this same tool again with the same question (that is not a rerun of a failed command), '
      + 'and do not ask it in your reply text or as (!send) links instead.';

    expect(isToolInterruptionPlaceholder(crashedQuestion)).toBe(true);
    expect(resolveToolTerminalOutcomeKey({
      result: { toolCallId: 'call-ask', success: false, error: crashedQuestion },
    })).toBe('interrupted-restart');
    expect(humanizeToolError(crashedQuestion, 'AskUserQuestion', zh)).toEqual({
      summary: zh.outcomeWords['interrupted-restart'].badge.label,
      detail: zh.outcomeWords['interrupted-restart'].badge.reason,
    });
  });

  it('requires explicit user provenance before a tool outcome can say cancelled', () => {
    expect(resolveToolTerminalOutcomeKey({
      result: {
        toolCallId: 'active-stop',
        success: false,
        metadata: { failureCode: 'cancelled-by-user' },
      },
    })).toBe('cancelled-by-user');

    for (const metadata of [
      { cancellationReason: 'session-switch', failureCode: 'cancelled-by-user' },
      { code: 'ABORTED' },
      { cancellationReason: 'run_cancelled' },
    ]) {
      expect(resolveToolTerminalOutcomeKey({
        result: { toolCallId: 'passive-stop', success: false, metadata },
      })).toBe('interrupted-unknown');
    }

    expect(resolveToolTerminalOutcomeKey({
      result: {
        toolCallId: 'timeout',
        success: false,
        metadata: { cancellationReason: 'idle-timeout' },
      },
    })).toBe('failed-timeout');
  });

  it.each([
    [en, 'This helper cannot ask you directly'],
    [zh, '这位助手不能直接向你提问'],
  ])('localizes a pre-launch helper refusal', (t, summary) => {
    expect(humanizeToolError(
      undefined,
      'spawn_agent',
      t,
      { code: 'HELPER_CANNOT_ASK_USER' },
    )?.summary).toBe(summary);
  });

  it('localizes managed-browser resume import failures from the host error code', () => {
    const humanized = humanizeToolError(
      'Browser login state could not be restored.',
      'browser_action',
      zh,
      { code: 'BROWSER_RESUME_STATE_IMPORT_FAILED' },
    );

    expect(humanized).toEqual({
      summary: '浏览器登录状态恢复失败',
      detail: '新浏览器已启动，但未带上一轮的登录状态。',
    });
  });

  it('humanizes search-source quota errors with a settings hint', () => {
    const raw = [
      'All search sources failed:',
      'perplexity: HTTP 401: {"error":{"message":"You exceeded your current quota","type":"insufficient_quota","code":401}}',
      'exa: HTTP 402: {"error":"You have exceeded your credits limit","tag":"NO_MORE_CREDITS"}',
      'tavily: HTTP 432: {"detail":{"error":"This request exceeds your plan\'s set usage limit"}}',
    ].join('\n');
    const humanized = humanizeToolError(raw, 'WebSearch', zh);
    expect(humanized).not.toBeNull();
    expect(humanized?.settingsHint).toBe(true);
    expect(humanized?.summary).toContain('额度不足');
    // 识别出涉及的具体源
    expect(humanized?.summary).toContain('perplexity');
    expect(humanized?.summary).toContain('tavily');
  });

  it('search-source quota 也带 kind/escalate（供 banner 升级）', () => {
    const humanized = humanizeToolError('perplexity: insufficient_quota, exceeded your current quota', 'WebSearch', zh);
    expect(humanized?.kind).toBe('quota');
    expect(humanized?.escalate).toBe(true);
  });

  it('识别 HTTP 429 限流', () => {
    const h = humanizeToolError('Error: HTTP 429 Too Many Requests', 'WebFetch', zh);
    expect(h).not.toBeNull();
    expect(h?.kind).toBe('rate_limit');
    expect(h?.summary).toMatch(/限流|频繁/);
    expect(h?.action).toBe('retry');
    expect(h?.escalate).toBe(true);
  });

  it('识别 401/403 鉴权失败（与 quota 区分：纯鉴权不含额度词）', () => {
    const h = humanizeToolError('401 Unauthorized: invalid api key', 'WebSearch', zh);
    expect(h?.kind).toBe('auth');
    expect(h?.settingsHint).toBe(true);
    expect(h?.summary).toMatch(/鉴权|API Key|无权限|授权/);
    expect(h?.action).toBe('settings');
    expect(h?.escalate).toBe(true);
  });

  it('识别超时', () => {
    const h = humanizeToolError('Request timed out after 90000ms', 'Bash', zh);
    expect(h?.kind).toBe('timeout');
    expect(h?.summary).toMatch(/超时/);
    expect(h?.action).toBe('retry');
  });

  it('识别 503/过载', () => {
    const h = humanizeToolError('503 Service Unavailable: model is overloaded', 'WebFetch', zh);
    expect(h?.kind).toBe('overloaded');
    expect(h?.summary).toMatch(/过载|繁忙|稍后/);
    expect(h?.action).toBe('retry');
  });

  it('识别网络异常', () => {
    const h = humanizeToolError('fetch failed: ECONNRESET', 'WebFetch', zh);
    expect(h?.kind).toBe('network');
    expect(h?.summary).toMatch(/网络/);
    expect(h?.action).toBe('retry');
  });

  it('识别余额不足（402/欠费）', () => {
    const h = humanizeToolError('402 Payment Required: insufficient balance 余额不足', 'image_generate', zh);
    expect(h?.kind).toBe('quota');
    expect(h?.summary).toMatch(/余额|额度/);
    expect(h?.escalate).toBe(true);
  });

  it('returns null for unrecognized errors so raw output is preserved', () => {
    expect(humanizeToolError('TypeError: cannot read property foo of undefined', undefined, zh)).toBeNull();
    expect(humanizeToolError('', undefined, zh)).toBeNull();
    expect(humanizeToolError(undefined, undefined, zh)).toBeNull();
  });
});

describe('humanizeToolError — code 优先（metadata.code 命中登记表）', () => {
  it('登记的 code 用 code 文案，不走正则分类（error 文本会被判成 quota 也压不过 code）', () => {
    const h = humanizeToolError('402 Payment Required: insufficient balance 余额不足', 'Write', zh, {
      code: 'DIRECTIVE_MEMORY_CONFIRMATION_REQUIRED',
    });
    expect(h).not.toBeNull();
    expect(h?.summary).toBe(zh.toolErrors.codes.DIRECTIVE_MEMORY_CONFIRMATION_REQUIRED.summary);
    expect(h?.detail).toBe(zh.toolErrors.codes.DIRECTIVE_MEMORY_CONFIRMATION_REQUIRED.detail);
    // code 文案不属于正则七类，不带 kind/settingsHint
    expect(h?.kind).toBeUndefined();
    expect(h?.settingsHint).toBeUndefined();
  });

  it('五个已登记 code 全部命中各自文案', () => {
    const cases: Array<[string, string]> = [
      ['DIRECTIVE_MEMORY_CONFIRMATION_REQUIRED', '全局记忆'],
      ['WORKBENCH_SCOPE_DENIED', '工作台范围'],
      ['PROJECT_SOURCE_READ_ONLY', '只读'],
      ['RUN_CONTEXT_MISMATCH', '运行上下文'],
      ['RUN_WORKSPACE_BOUNDARY', '工作区'],
    ];
    for (const [code, snippet] of cases) {
      const h = humanizeToolError('host 原文', 'Bash', zh, { code });
      expect(h?.summary).toContain(snippet);
    }
  });

  it('高风险浏览器拒绝使用 zh/en i18n 文案，不向用户透传英文 Host error', () => {
    const metadata = { code: 'BROWSER_COMPUTER_HIGH_RISK_BLOCKED' };
    expect(humanizeToolError('Denied: high-risk action', 'browser_action', zh, metadata))
      .toMatchObject(zh.toolErrors.codes.BROWSER_COMPUTER_HIGH_RISK_BLOCKED);
    expect(humanizeToolError('Denied: high-risk action', 'browser_action', en, metadata))
      .toMatchObject(en.toolErrors.codes.BROWSER_COMPUTER_HIGH_RISK_BLOCKED);
  });

  it('code 命中时不依赖 error 文本：error 为空也出人话（永不空白）', () => {
    const h = humanizeToolError('', 'Write', zh, { code: 'RUN_CONTEXT_MISMATCH' });
    expect(h?.summary).toBe(zh.toolErrors.codes.RUN_CONTEXT_MISMATCH.summary);
    const h2 = humanizeToolError(undefined, 'Write', zh, { code: 'WORKBENCH_SCOPE_DENIED' });
    expect(h2?.summary).toBe(zh.toolErrors.codes.WORKBENCH_SCOPE_DENIED.summary);
  });

  it('P1 迁移的 6 个 code 全部命中各自文案', () => {
    const cases: Array<[string, string]> = [
      ['AMEND_PUSHED', 'amend'],
      ['NO_PROJECT', '项目文件夹'],
      ['UPDATE_FAILED', '授权写入失败'],
      ['PR_UNCOMMITTED_CHANGES', '未提交'],
    ];
    for (const [code, snippet] of cases) {
      const h = humanizeToolError('host 原文', 'Bash', zh, { code });
      expect(h?.summary).toContain(snippet);
    }
  });

  // 没有项目文件夹的对话加不了别的文件夹，工具卡不得再把用户指到「建立 Project 再重试」：
  // 这个对话不会因此变得能批，重试一样失败。zh / en 同一口径。
  it('NO_PROJECT 文案说清原因，不指路设置、不许诺重试', () => {
    for (const t of [zh, en]) {
      const h = humanizeToolError('host 原文', 'request_directory', t, { code: 'NO_PROJECT' });
      const copy = `${h?.summary ?? ''} ${h?.detail ?? ''}`;
      expect(h?.summary).toBe(t.toolErrors.codes.NO_PROJECT.summary);
      expect(copy).toMatch(/项目文件夹|project folder/);
      expect(copy).not.toMatch(/设置|[Ss]ettings/);
      expect(copy).not.toMatch(/重试|[Rr]etry/);
    }
  });
});

describe('humanizeToolError — 带参 code 的 {param} 插值', () => {
  it('INJECTION_CEILING 用 metadata 填入工具名、测得值和上限', () => {
    const metadata = { code: 'INJECTION_CEILING', name: 'HugeMcpSchema', measured: 9001, allowed: 3300 };
    const zhCopy = humanizeToolError('INJECTION_CEILING name=HugeMcpSchema measured=9001 allowed=3300', 'ToolSearch', zh, metadata);
    expect(zhCopy?.summary).toBe('这个工具的完整定义超过单次加载上限');
    expect(zhCopy?.detail).toBe('HugeMcpSchema 测得 9001，上限 3300。没有载入不完整的定义。');
    const enCopy = humanizeToolError('INJECTION_CEILING name=HugeMcpSchema measured=9001 allowed=3300', 'ToolSearch', en, metadata);
    expect(enCopy?.summary).toBe('This tool definition exceeds the single-load limit');
    expect(enCopy?.detail).toBe('HugeMcpSchema measured 9001; the limit is 3300. No partial definition was loaded.');
  });

  it('有参 → 填进 summary（{branch}）', () => {
    const h = humanizeToolError('host 原文', 'Bash', zh, {
      code: 'PR_ON_DEFAULT_BRANCH',
      branch: 'main',
    });
    expect(h?.summary).toBe('当前在默认分支 main，不能从这里创建 PR');
    expect(h?.summary).not.toContain('{branch}');
  });

  it('多参 → summary/detail 各自填对（{dependency}/{installHint}）', () => {
    const h = humanizeToolError('host 原文', 'Bash', zh, {
      code: 'ENV_DEPENDENCY_MISSING',
      dependency: 'Ghostscript',
      installHint: 'brew install ghostscript',
    });
    expect(h?.summary).toBe('缺少依赖 Ghostscript，无法执行');
    expect(h?.detail).toBe('请先安装：brew install ghostscript，装好后重试。');
  });

  it('缺参 → 占位符原样保留，不替成 undefined', () => {
    const h = humanizeToolError('host 原文', 'Bash', zh, { code: 'PR_ON_DEFAULT_BRANCH' });
    expect(h?.summary).toBe(zh.toolErrors.codes.PR_ON_DEFAULT_BRANCH.summary);
    expect(h?.summary).toContain('{branch}');
    expect(h?.summary).not.toContain('undefined');
  });

  it('畸形参数值（对象/数组/null）→ 占位符原样保留', () => {
    for (const bad of [{}, [], null] as unknown[]) {
      const h = humanizeToolError('host 原文', 'Bash', zh, {
        code: 'PR_ON_DEFAULT_BRANCH',
        branch: bad,
      });
      expect(h?.summary).toContain('{branch}');
      expect(h?.summary).not.toContain('undefined');
    }
  });

  it('脱敏：换行/控制字符剥离，超长截断（host 值→UI 通道不放大原文）', () => {
    const h = humanizeToolError('host 原文', 'Bash', zh, {
      code: 'PR_ON_DEFAULT_BRANCH',
      branch: 'main\nsecond-lineevil',
    });
    expect(h?.summary).toBe('当前在默认分支 main，不能从这里创建 PR');

    const long = humanizeToolError('host 原文', 'Bash', zh, {
      code: 'PR_ON_DEFAULT_BRANCH',
      branch: 'b'.repeat(200),
    });
    expect(long?.summary).toContain(`${'b'.repeat(77)}...`);
  });

  it('metadata 畸形时带参 code 不受影响（无参 code 仍出静态文案）', () => {
    const h = humanizeToolError('host 原文', 'Bash', zh, { code: 'AMEND_PUSHED', branch: 42 });
    expect(h?.summary).toBe(zh.toolErrors.codes.AMEND_PUSHED.summary);
  });
});

describe('humanizeToolError — 正则兜底（metadata 缺失/未登记时与改前逐条一致）', () => {
  // 固化改前的真实错误样本：quota、429、401、超时、网络，以及一条完全无法分类的
  const samples: Array<[string, string]> = [
    ['perplexity: HTTP 401: {"error":{"message":"You exceeded your current quota","type":"insufficient_quota"}}', 'quota'],
    ['Error: HTTP 429 Too Many Requests', 'rate_limit'],
    ['401 Unauthorized: invalid api key', 'auth'],
    ['Request timed out after 90000ms', 'timeout'],
    ['fetch failed: ECONNRESET', 'network'],
  ];

  it.each(samples)('空 metadata 时分类结果与无 metadata 完全一致：%s', (raw, kind) => {
    const withEmpty = humanizeToolError(raw, 'WebFetch', zh, {});
    const baseline = humanizeToolError(raw, 'WebFetch', zh);
    expect(withEmpty).toEqual(baseline);
    expect(withEmpty?.kind).toBe(kind);
  });

  it('未登记的 code 仍走正则分类', () => {
    const h = humanizeToolError('Error: HTTP 429 Too Many Requests', 'WebFetch', zh, { code: 'SOME_FUTURE_CODE' });
    expect(h?.kind).toBe('rate_limit');
    expect(h?.summary).toBe(zh.toolErrors.rateLimit.summary);
  });

  it('完全无法分类的错误带 metadata 也仍返回 null（调用方展示原文）', () => {
    expect(humanizeToolError('TypeError: cannot read property foo of undefined', undefined, zh, {})).toBeNull();
    expect(humanizeToolError('TypeError: cannot read property foo of undefined', undefined, zh, { code: 'UNKNOWN' })).toBeNull();
  });
});

describe('humanizeToolError — 畸形 metadata 不崩、一律退回兜底', () => {
  const malformed = [
    null,
    42,
    'not-an-object',
    { code: 123 },
    { code: null },
    { code: '' },
    { code: 'NOT_REGISTERED' },
  ].map((m) => m as unknown as Record<string, unknown> | null);

  it.each(malformed)('畸形 metadata %#：可分类错误仍走正则，不可分类仍返回 null', (meta) => {
    expect(() => humanizeToolError('Error: HTTP 429 Too Many Requests', 'WebFetch', zh, meta)).not.toThrow();
    expect(humanizeToolError('Error: HTTP 429 Too Many Requests', 'WebFetch', zh, meta)?.kind).toBe('rate_limit');
    expect(humanizeToolError('TypeError: boom', undefined, zh, meta)).toBeNull();
  });
});

describe('isEscalatedToolError — code 与正则同一套分流', () => {
  it('登记 code 不升级：即使 error 文本本身会被正则判成需介入', () => {
    const tc = makeToolCall({
      name: 'Write',
      result: {
        toolCallId: 'tc',
        success: false,
        error: '401 Unauthorized: invalid api key',
        metadata: { code: 'RUN_CONTEXT_MISMATCH' },
      },
    });
    expect(isEscalatedToolError(tc)).toBe(false);
  });

  it('登记 code 且无 error 文本时不崩、不升级', () => {
    const tc = makeToolCall({
      name: 'Write',
      result: {
        toolCallId: 'tc',
        success: false,
        metadata: { code: 'PROJECT_SOURCE_READ_ONLY' },
      },
    });
    expect(isEscalatedToolError(tc)).toBe(false);
  });

  it('未登记 code 不影响既有判定（401 仍升级）', () => {
    const tc = makeToolCall({
      name: 'WebSearch',
      result: {
        toolCallId: 'tc',
        success: false,
        error: '401 Unauthorized: invalid api key',
        metadata: { code: 'SOME_FUTURE_CODE' },
      },
    });
    expect(isEscalatedToolError(tc)).toBe(true);
  });
});

describe('isEscalatedToolError（P0 失败去噪：区分需用户介入 vs agent 探索性失败）', () => {
  it('鉴权失效需要用户介入，应升级', () => {
    const tc = makeToolCall({
      name: 'WebSearch',
      result: { toolCallId: 'tc', success: false, error: '401 Unauthorized: invalid api key' },
    });
    expect(isEscalatedToolError(tc)).toBe(true);
  });

  it('额度/余额耗尽需要用户介入，应升级', () => {
    const tc = makeToolCall({
      name: 'image_generate',
      result: { toolCallId: 'tc', success: false, error: '402 Payment Required: insufficient balance 余额不足' },
    });
    expect(isEscalatedToolError(tc)).toBe(true);
  });

  it('Playwright 未安装等未分类错误是探索性失败，不升级', () => {
    const tc = makeToolCall({
      name: 'browser_action',
      result: { toolCallId: 'tc', success: false, error: 'Executable doesn\'t exist, please run playwright install' },
    });
    expect(isEscalatedToolError(tc)).toBe(false);
  });

  it('Bash 非零退出码等未分类错误是探索性失败，不升级', () => {
    const tc = makeToolCall({
      name: 'Bash',
      result: { toolCallId: 'tc', success: false, error: 'command failed with exit code 1' },
    });
    expect(isEscalatedToolError(tc)).toBe(false);
  });

  it('超时/网络抖动是瞬态可自动重试的失败，不升级', () => {
    const tc = makeToolCall({
      name: 'WebFetch',
      result: { toolCallId: 'tc', success: false, error: 'Request timed out after 90000ms' },
    });
    expect(isEscalatedToolError(tc)).toBe(false);
  });

  it('成功的工具调用不算失败', () => {
    const tc = makeToolCall({
      name: 'Bash',
      result: { toolCallId: 'tc', success: true, output: 'ok' },
    });
    expect(isEscalatedToolError(tc)).toBe(false);
  });

  it('没有 result（尚未执行）不算失败', () => {
    const tc = makeToolCall({ name: 'Bash' });
    expect(isEscalatedToolError(tc)).toBe(false);
  });
});

describe('humanizeToolFailureReason — failureCode 优先翻成一句人话', () => {
  function failedCall(
    failureCode: string,
    error = 'Failed to create worktree for agent: dummy',
  ): ToolCall {
    return makeToolCall({
      name: 'spawn_agent',
      result: {
        toolCallId: 'tool-1',
        success: false,
        error,
        metadata: { failureCode },
      },
    });
  }

  it('worktree-create-failed 翻成一句人话，不再拼 missing', () => {
    const reason = humanizeToolFailureReason(failedCall('worktree-create-failed'), zh);
    expect(reason).toBe(zh.toolStepHumanize.failureCodes['worktree-create-failed']);
    expect(reason).not.toBe(zh.toolStepHumanize.failureReasonMissing);
    expect(humanizeToolFailureReason(failedCall('worktree-create-failed'), en))
      .toBe(en.toolStepHumanize.failureCodes['worktree-create-failed']);
  });

  it('gateway-timeout 同样翻成一句人话', () => {
    const reason = humanizeToolFailureReason(failedCall('gateway-timeout', 'gateway timeout'), zh);
    expect(reason).toBe(zh.toolStepHumanize.failureCodes['gateway-timeout']);
    expect(reason).not.toBe(zh.toolStepHumanize.failureReasonMissing);
  });

  it('批准后沙盒仍拒绝删除：中文结果卡同时说明原因和下一步', () => {
    const reason = humanizeToolFailureReason(failedCall(
      SANDBOX_APPROVED_RM_STILL_DENIED_FAILURE_CODE,
      'rm: target: Operation not permitted',
    ), zh);
    expect(reason).toBe('你已批准删除该文件，但沙盒仍然拒绝了删除；可以在访达里手动删除，或将文件移到当前工作目录后再试');
    expect(reason).toContain('沙盒仍然拒绝');
    expect(reason).toContain('在访达里手动删除');
  });

  it('failureCode 人话优先于 metadata.reason 与原始 error', () => {
    const call = makeToolCall({
      name: 'spawn_agent',
      result: {
        toolCallId: 'tool-1',
        success: false,
        error: 'Failed to create worktree for agent: dummy',
        metadata: {
          failureCode: 'worktree-create-failed',
          reason: 'raw host reason that should not win',
        },
      },
    });
    expect(humanizeToolFailureReason(call, zh)).toBe(
      zh.toolStepHumanize.failureCodes['worktree-create-failed'],
    );
  });

  it('折叠摘要有 failureCode 人话时不再叠 fallbackSummary', () => {
    const call = failedCall('worktree-create-failed');
    expect(resolveCollapsedFailureSummary(call, zh)).toBeNull();
  });
});

describe('humanizeToolFailureReason — 裸工程错误码翻成人话 + 下一步（FB-746）', () => {
  function codeFailedCall(code: string): ToolCall {
    return makeToolCall({
      name: 'Read',
      result: {
        toolCallId: 'tool-code-1',
        success: false,
        error: `ENOENT: no such file or directory, open '/x'`,
        metadata: { code },
      },
    });
  }

  it('ENOENT / INVALID_ARGS / FS_ERROR 显示原因 + 下一步，不再「错误码 X」', () => {
    for (const code of ['ENOENT', 'INVALID_ARGS', 'FS_ERROR'] as const) {
      const reason = humanizeToolFailureReason(codeFailedCall(code), zh);
      expect(reason, code).toBe(zh.toolStepHumanize.rawFailureCodes[code]);
      expect(reason, code).not.toContain('错误码');
      expect(reason, code).not.toContain(code);
      const reasonEn = humanizeToolFailureReason(codeFailedCall(code), en);
      expect(reasonEn, code).toBe(en.toolStepHumanize.rawFailureCodes[code]);
    }
  });

  it('未登记的全大写码走 generic 兜底句，不漏原始码', () => {
    const reason = humanizeToolFailureReason(codeFailedCall('E_WHATEVER'), zh);
    expect(reason).toBe(zh.toolStepHumanize.rawFailureCodeFallback);
    expect(reason).not.toContain('E_WHATEVER');
    expect(humanizeToolFailureReason(codeFailedCall('E_WHATEVER'), en))
      .toBe(en.toolStepHumanize.rawFailureCodeFallback);
  });

  it('日历 unavailable 的折叠行走已登记人话，不暴露小写连接器码', () => {
    const call = makeToolCall({
      name: 'calendar_list_events',
      result: {
        toolCallId: 'tool-calendar-unavailable',
        success: false,
        error: 'Calendar is only available in the Agent Neo desktop app on macOS. （日历只能在 macOS 的 Agent Neo 桌面版里使用。）',
        metadata: { code: 'unavailable' },
      },
    });
    const reason = humanizeToolFailureReason(call, zh);
    expect(reason).toBe(zh.toolStepHumanize.rawFailureCodeFallback);
    expect(reason).not.toContain('错误码');
    expect(reason).not.toContain('unavailable');
    const reasonEn = humanizeToolFailureReason(call, en);
    expect(reasonEn).toBe(en.toolStepHumanize.rawFailureCodeFallback);
    expect(reasonEn).not.toContain('Error code');
    expect(reasonEn).not.toContain('unavailable');
  });

  it('数字退出码与 HTTP nnn 保持「错误码 …」原样', () => {
    expect(humanizeToolFailureReason(codeFailedCall('HTTP 404'), zh))
      .toBe(zh.toolStepHumanize.failureCode.replace('{code}', 'HTTP 404'));
    const exitCall = makeToolCall({
      name: 'Bash',
      result: {
        toolCallId: 'tool-exit-1',
        success: false,
        error: 'process exited with code 137',
        metadata: { exitCode: 137 },
      },
    });
    expect(humanizeToolFailureReason(exitCall, zh)).toBe(zh.toolStepHumanize.failureCode.replace('{code}', '137'));
  });

  it('persisted spawn_agent invalid-agent-id failure infers tool-unavailable copy instead of failureReasonMissing', () => {
    const persistedSpawnFailedCall: ToolCall = {
      id: 'call_5fa74e436eb64c64be688ce9',
      name: 'spawn_agent',
      arguments: {
        role: 'general-purpose',
        task: '严格按以下两阶段执行，不得偏离：【阶段一 · 唯一一次工具调用】首先且仅调用一次 Bash 工具，命令为：printf "ok" > /tmp/neo-approve-test.txt',
      },
      result: {
        toolCallId: 'call_5fa74e436eb64c64be688ce9',
        success: false,
        error: 'Invalid agent ID: "general-purpose". Valid IDs: coder, reviewer, explore, plan, awaiter, dream, distill, 万卷, 持衡, 数据分析师, 明镜, 溯真, 牧之, 记言, 青禾',
        duration: 308,
        metadata: {
          executionStarted: true,
          fromCache: false,
          memoryTainted: true,
        },
      },
    };
    expect(humanizeToolFailureReason(persistedSpawnFailedCall, zh))
      .toBe(zh.toolStepHumanize.failureCodes['tool-unavailable']);
    expect(humanizeToolFailureReason(persistedSpawnFailedCall, zh))
      .not.toBe(zh.toolStepHumanize.failureReasonMissing);
  });

  it('ENOENT 失败卡说「找不到这个文件或目录」，不再说「被占用/没权限」（N-FIX-LAZY-WORKDIR-READONLY-SEARCH-ENOENT）', () => {
    const reasonZh = humanizeToolFailureReason(codeFailedCall('ENOENT'), zh);
    expect(reasonZh).toBe(zh.toolStepHumanize.rawFailureCodes.ENOENT);
    expect(reasonZh).toContain('找不到');
    expect(reasonZh).toContain('路径');
    // 不得落成 FS_ERROR 的「被占用 / 权限」口径
    expect(reasonZh).not.toBe(zh.toolStepHumanize.rawFailureCodes.FS_ERROR);
    expect(reasonZh).not.toContain('被占用');
    expect(reasonZh).not.toContain('权限');
    const reasonEn = humanizeToolFailureReason(codeFailedCall('ENOENT'), en);
    expect(reasonEn).toBe(en.toolStepHumanize.rawFailureCodes.ENOENT);
    expect(reasonEn).toContain('Could not find');
    expect(reasonEn.toLowerCase()).not.toContain('in use');
    expect(reasonEn.toLowerCase()).not.toContain('access');
  });

});


describe('foreground wait validation copy', () => {
  const error = 'foregroundBlockingBudgetMs must be less than role execution timeout (1200000 >= 900000)';
  it.each([
    [zh, '助手设置的等待时间超过了允许的上限，需要缩短', '这次任务的额度已经用完'],
    [en, 'The wait time the assistant set exceeds the allowed limit and must be shortened.', 'This task used up its budget'],
  ] as const)('shows the wait correction and preserves genuine budget copy (%#)', (t, expected, budgetCopy) => {
    const call = makeToolCall({ name: 'spawn_agent', result: {
      toolCallId: 'wait-argument', success: false, error,
      metadata: { failureCode: 'invalid-arguments' },
    } });
    expect(humanizeToolFailureReason(call, t)).toBe(expected);
    expect(humanizeToolError(error, call.name, t, call.result?.metadata)).toEqual({ summary: expected });
    expect(humanizeToolFailureReason(call, t)).not.toMatch(/budget|quota|额度|预算|充值/iu);
    expect(resolveToolTerminalOutcomeKey(call)).toBe('failed-tool');
    // Historical rows may retain only the original English validation error.
    expect(humanizeToolFailureReason({ ...call, result: { ...call.result!, metadata: {} } }, t)).toBe(expected);
    const exhausted = { ...call, result: { ...call.result!, error: 'budget exhausted', metadata: { failureCode: 'budget-exhausted' } } };
    expect(humanizeToolFailureReason(exhausted, t)).toBe(budgetCopy);
    expect(resolveToolTerminalOutcomeKey(exhausted)).toBe('failed-budget');
  });
});

describe('connector failure codes folded reason (mail / calendar / reminders)', () => {
  it('surfaces authorization reason + next step for mail not_authorized in zh and en without leaking scripts or wrong language', () => {
    const mailDeniedCall = makeToolCall({
      name: 'mail',
      result: {
        toolCallId: 'mail-auth-1',
        success: false,
        error: 'Mail 未获授权：请在「系统设置 > 隐私与安全性 > 自动化」中允许 Neo 控制 Mail，然后重试。',
        metadata: { code: 'not_authorized' },
      },
    });
    const zhReason = humanizeToolFailureReason(mailDeniedCall, zh);
    expect(zhReason).toBe(zh.toolStepHumanize.connectorFailureCodes.not_authorized.mail.folded);
    expect(zhReason).toContain('未获授权');
    expect(zhReason).toContain('自动化');
    expect(zhReason).not.toBe(zh.toolStepHumanize.rawFailureCodeFallback);
    expect(zhReason).not.toBe(zh.toolStepHumanize.failureReasonMissing);
    expect(zhReason).not.toMatch(/osascript|-1743|not_authorized/i);
    expect(resolveCollapsedFailureSummary(mailDeniedCall, zh)).toBeNull();

    const enReason = humanizeToolFailureReason(mailDeniedCall, en);
    expect(enReason).toBe(en.toolStepHumanize.connectorFailureCodes.not_authorized.mail.folded);
    expect(enReason).toContain('not authorized');
    expect(enReason).toContain('Automation');
    expect(enReason).not.toMatch(/[\u4e00-\u9fff]/);
    expect(enReason).not.toBe(en.toolStepHumanize.rawFailureCodeFallback);
    expect(enReason).not.toBe(en.toolStepHumanize.failureReasonMissing);
    expect(resolveCollapsedFailureSummary(mailDeniedCall, en)).toBeNull();
  });

  it('surfaces not_found reason + next step for mail, calendar, and reminders in zh and en', () => {
    for (const [toolName, domain] of [
      ['mail', 'mail'],
      ['calendar', 'calendar'],
      ['reminders_create', 'reminders'],
    ] as const) {
      const call = makeToolCall({
        name: toolName,
        result: {
          toolCallId: `${toolName}-not-found`,
          success: false,
          error: `${toolName} not found`,
          metadata: { code: 'not_found' },
        },
      });
      expect(humanizeToolFailureReason(call, zh), toolName)
        .toBe(zh.toolStepHumanize.connectorFailureCodes.not_found[domain].folded);
      expect(humanizeToolFailureReason(call, en), toolName)
        .toBe(en.toolStepHumanize.connectorFailureCodes.not_found[domain].folded);
      expect(humanizeToolFailureReason(call, en), toolName).not.toMatch(/[\u4e00-\u9fff]/);
      expect(humanizeToolError(call.result?.error, toolName, zh, call.result?.metadata)).toEqual({
        summary: zh.toolStepHumanize.connectorFailureCodes.not_found[domain].summary,
        detail: zh.toolStepHumanize.connectorFailureCodes.not_found[domain].detail,
      });
    }
  });

  it('surfaces concrete reason for reminders_create unknown list (both structured code and legacy rows without code)', () => {
    const legacyUnknownList = makeToolCall({
      name: 'reminders_create',
      result: {
        toolCallId: 'rem-unknown-legacy',
        success: false,
        error: 'Reminders create failed: No reminder list named "不存在的清单". Available lists: Reminders. Omit list to use the default list.',
        metadata: { action: 'create_reminder', connector: 'reminders', list: '不存在的清单' },
      },
    });
    expect(humanizeToolFailureReason(legacyUnknownList, zh))
      .toBe(zh.toolStepHumanize.connectorFailureCodes.not_found.reminders.folded);
    expect(humanizeToolFailureReason(legacyUnknownList, en))
      .toBe(en.toolStepHumanize.connectorFailureCodes.not_found.reminders.folded);
    expect(humanizeToolFailureReason(legacyUnknownList, en)).not.toMatch(/[\u4e00-\u9fff]/);
  });

  it('surfaces concrete reason for calendar/reminders not_authorized without disturbing reminders accessProbeDenied', () => {
    const calendarDenied = makeToolCall({
      name: 'calendar',
      result: {
        toolCallId: 'cal-denied',
        success: false,
        error: 'Calendar access has not been allowed yet.',
        metadata: { code: 'not_authorized' },
      },
    });
    expect(humanizeToolFailureReason(calendarDenied, zh))
      .toBe(zh.toolStepHumanize.connectorFailureCodes.not_authorized.calendar.folded);
    expect(humanizeToolFailureReason(calendarDenied, en))
      .toBe(en.toolStepHumanize.connectorFailureCodes.not_authorized.calendar.folded);

    const remindersCreateDenied = makeToolCall({
      name: 'reminders_create',
      result: {
        toolCallId: 'rem-create-denied',
        success: false,
        error: 'Reminders 未获授权 Do not work around this by running osascript',
        metadata: { code: 'not_authorized', connector: 'reminders' },
      },
    });
    expect(humanizeToolFailureReason(remindersCreateDenied, zh))
      .toBe(zh.toolStepHumanize.connectorFailureCodes.not_authorized.reminders.folded);
    expect(humanizeToolFailureReason(remindersCreateDenied, zh)).not.toContain('osascript');
  });
});

// 机器解除的审批不是拒绝（N-FIX-STEER-SUPERSEDED-STEP-SAYS-REJECTED）。夹具是 toolExecutor 拒绝出口
// 的真实形状（executionStarted/failureCode/denialSource/hostReason），落库的取代步骤另带 staleIntent。
describe('humanizeToolFailureReason — 机器取消的审批说取代 / 取消，不说审批被拒绝', () => {
  const cancelledModelText = 'Bash 被自动拒绝：本次运行已被取消（或有新消息到达），挂起的审批被统一解除。';
  function deniedBash(
    id: string,
    denialSource: 'cancelled' | 'user' | 'timeout',
    hostCode: HostReasonCode,
    extra: Record<string, unknown> = {},
  ): ToolCall {
    return makeToolCall({
      id,
      name: 'Bash',
      arguments: { command: 'rm old-draft-2.txt' },
      result: {
        toolCallId: id,
        success: false,
        error: cancelledModelText,
        duration: 1406,
        metadata: {
          executionStarted: false,
          failureCode: AgentFailureCode.PermissionDenied,
          denialSource,
          hostReason: { code: hostCode, metadata: { toolName: 'Bash' }, modelText: cancelledModelText },
          ...extra,
        },
      },
    });
  }
  function recordDecision(toolCallId: string, decision: NonNullable<PermissionRequest['decision']>, sessionId = 'session-steer'): void {
    const request: PermissionRequest = {
      id: `perm-${sessionId}-${toolCallId}`,
      type: 'command',
      tool: 'Bash',
      details: { command: 'rm old-draft-2.txt' },
      timestamp: 1,
      sessionId,
      parentToolUseId: toolCallId,
    };
    useAppStore.getState().recordPermissionDecision(request, decision, sessionId);
  }
  beforeEach(() => {
    useSessionStore.setState({ currentSessionId: 'session-steer' });
  });
  afterEach(() => {
    useAppStore.setState({ resolvedPermissionRequests: {} });
    useSessionStore.setState({ currentSessionId: null });
  });

  it.each([['zh', zh], ['en', en]] as const)('落库的取代步骤（staleIntent）原因行说被新消息取代（%s）', (_language, translations) => {
    const call = deniedBash('call-persisted', 'cancelled', HostReasonCode.PermissionDeniedCancelled, { staleIntent: true });
    const reason = humanizeToolFailureReason(call, translations);
    expect(reason).toBe(translations.decisionCard.permission.settledSuperseded);
    expect(reason).not.toBe(translations.outcomeWords['failed-approval-denied'].timeline.reason);
    // 展开卡：标题是「未执行」，原因放 detail（缺 detail 时卡片会补「可以重试一次」）。
    expect(humanizeToolError(call.result?.error, 'Bash', translations, call.result?.metadata)).toEqual({
      summary: translations.toolStepHumanize.notRunPrefix,
      detail: translations.decisionCard.permission.settledSuperseded,
    });
    expect(resolveCollapsedFailureSummary(call, translations)).toBeNull();
  });

  it.each([['zh', zh], ['en', en]] as const)('直播的取代步骤（结果不带 staleIntent，已决存证 decision superseded）也说被新消息取代（%s）', (_language, translations) => {
    const call = deniedBash('call-live', 'cancelled', HostReasonCode.PermissionDeniedCancelled);
    expect(humanizeToolFailureReason(call, translations)).toBe(translations.toolStepHumanize.cancelledWhileAwaitingApproval);
    recordDecision('call-live', 'superseded');
    const reason = humanizeToolFailureReason(call, translations);
    expect(reason).toBe(translations.decisionCard.permission.settledSuperseded);
    expect(reason).not.toBe(translations.outcomeWords['failed-approval-denied'].timeline.reason);
    // 展开卡带上调用 id 也认得直播取代；不带 id 时只能说这一步取消了。
    expect(humanizeToolError(call.result?.error, 'Bash', translations, call.result?.metadata, 'call-live')?.detail)
      .toBe(translations.decisionCard.permission.settledSuperseded);
    expect(humanizeToolError(call.result?.error, 'Bash', translations, call.result?.metadata)?.detail)
      .toBe(translations.toolStepHumanize.cancelledWhileAwaitingApproval);
  });

  it('别的会话里同名调用被取代，不会把正在看的会话里被取消的这一步说成取代', () => {
    // 宿主只在会话内保证 toolCallId 唯一；弱模型每轮都叫 call_1 时，跨会话会重名。
    const call = deniedBash('call_1', 'cancelled', HostReasonCode.PermissionDeniedCancelled);
    recordDecision('call_1', 'superseded', 'session-other');
    expect(humanizeToolFailureReason(call, zh)).toBe(zh.toolStepHumanize.cancelledWhileAwaitingApproval);
    expect(humanizeToolError(call.result?.error, 'Bash', en, call.result?.metadata, 'call_1')?.detail)
      .toBe(en.toolStepHumanize.cancelledWhileAwaitingApproval);
    useSessionStore.setState({ currentSessionId: 'session-other' });
    expect(humanizeToolFailureReason(call, zh)).toBe(zh.decisionCard.permission.settledSuperseded);
  });

  it('取代文案中英各自成句：已被你的新消息取代 / Superseded by your new message', () => {
    const call = deniedBash('call-copy', 'cancelled', HostReasonCode.PermissionDeniedCancelled, { staleIntent: true });
    expect(humanizeToolFailureReason(call, zh)).toBe('已被你的新消息取代');
    expect(humanizeToolFailureReason(call, en)).toBe('Superseded by your new message');
  });

  it.each([['zh', zh], ['en', en]] as const)('分不出子类的机器取消（Stop / 整岛解除 / 连接器放弃）说这一步取消了，不说拒绝也不说整次运行取消（%s）', (_language, translations) => {
    const call = deniedBash('call-drained', 'cancelled', HostReasonCode.PermissionDeniedCancelled);
    const reason = humanizeToolFailureReason(call, translations);
    expect(reason).toBe(translations.toolStepHumanize.cancelledWhileAwaitingApproval);
    expect(reason).not.toBe(translations.outcomeWords['failed-approval-denied'].timeline.reason);
    expect(reason).not.toContain(translations.agentError.hostReasons[HostReasonCode.PermissionDeniedCancelled].summary.split('{toolName}')[0]);
    expect(humanizeToolError(call.result?.error, 'Bash', translations, call.result?.metadata, 'call-drained'))
      .toEqual({ summary: translations.toolStepHumanize.notRunPrefix, detail: reason });
    expect(resolveCollapsedFailureSummary(call, translations)).toBeNull();
    // 只读探索档被取消也是机器取消：hostReason 是确认档位，denialSource 才是取消来源。
    const readOnly = deniedBash('call-read-only', 'cancelled', HostReasonCode.PermissionReadOnlyConfirmationRequired);
    expect(humanizeToolFailureReason(readOnly, translations)).toBe(translations.toolStepHumanize.cancelledWhileAwaitingApproval);
  });

  it('取消文案中英对齐：这一步在等你确认时已取消 / This step was cancelled while it waited for your approval', () => {
    const call = deniedBash('call-drained-copy', 'cancelled', HostReasonCode.PermissionDeniedCancelled);
    expect(humanizeToolFailureReason(call, zh)).toBe('这一步在等你确认时已取消');
    expect(humanizeToolFailureReason(call, en)).toBe('This step was cancelled while it waited for your approval');
  });

  it('真人点拒绝仍是原来那句具体文案（取代存证不会把拒绝改写）', () => {
    const call = deniedBash('call-user-denied', 'user', HostReasonCode.PermissionDeniedByUser);
    recordDecision('call-user-denied', 'deny');
    expect(humanizeToolFailureReason(call, zh))
      .toBe('审批被拒绝，没有执行。你刚才拒绝了这类操作。请在新消息里再告诉 Neo 要做什么，确认卡片就会重新出现。');
    expect(humanizeToolFailureReason(call, en))
      .toBe('The approval was denied, so nothing ran. You declined this kind of action. Tell Neo what you want in a new message to bring the approval card back.');
  });

  it('审批超时仍是超时文案', () => {
    const call = deniedBash('call-timeout', 'timeout', HostReasonCode.PermissionDeniedTimeout);
    expect(humanizeToolFailureReason(call, zh)).toBe('等待回答或权限确认超时');
    expect(humanizeToolFailureReason(call, en)).toBe('Waiting for an answer or permission timed out');
    expect(humanizeToolFailureReason(call, zh)).toBe(zh.outcomeWords['failed-timeout'].timeline.reason);
  });
});
