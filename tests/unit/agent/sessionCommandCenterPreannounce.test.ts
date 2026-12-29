import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BACKGROUND_TASK_PREANNOUNCE } from '../../../src/shared/constants/backgroundTaskPreannounce';
import { emitCommandCenterToolStart, finishCommandCenterPreannounce } from '../../../src/host/agent/runtime/contextAssembly/sessionCommandCenterPreannounce';

describe('session command center renderer-visible preannounce', () => {
  it('emits non-empty task-bound assistant text before the delegate_task row', async () => {
    const userMessage = '<session_command_center>internal</session_command_center>\n<user_request>研究 React 的最新版本</user_request>';
    const events: Array<{ type: string; text?: string }> = [];
    const preview = emitCommandCenterToolStart({
      toolName: 'delegate_task',
      commandCenterEnabled: true,
      streamedContent: '',
      existingPreannounce: '',
      userMessage,
      emitPreview: (text) => events.push({ type: 'message_delta', text }),
      emitToolStart: () => events.push({ type: 'stream_tool_call_start' }),
    });

    expect(preview).toBe(BACKGROUND_TASK_PREANNOUNCE.zh.generic);
    expect(await metadataTitleFor(userMessage)).toBeUndefined();
    expect(events).toEqual([
      { type: 'message_delta', text: preview },
      { type: 'stream_tool_call_start' },
    ]);
    expect(events[0].text?.trim()).not.toBe('');
  });

  it('does not duplicate a model-provided preamble', () => {
    const emitPreview = vi.fn();
    const emitToolStart = vi.fn();
    const preview = emitCommandCenterToolStart({
      toolName: 'delegate_task',
      commandCenterEnabled: true,
      streamedContent: '我先去研究。',
      existingPreannounce: '',
      userMessage: '研究 React',
      emitPreview,
      emitToolStart,
    });
    expect(preview).toBe('');
    expect(emitPreview).not.toHaveBeenCalled();
    expect(emitToolStart).toHaveBeenCalledOnce();
  });
});

// ---------------------------------------------------------------------------
// N-FIX-DELEGATE-PREANNOUNCE-GARBLED（realrun35 / FB-596）端到端管线：
// 真实 buildCapabilityCandidateNotice（块内 prose 含行中 <user_request>）→
// wrapWithTurnSystemContext 包装 → emitCommandCenterToolStart。
// 修复前 preannounce 把「 里的用户原话。）统计内容：…」当用户任务转述。
// 候选数据按 capabilityCandidateNotice.test.ts 的方式喂真实 detector/store。
// ---------------------------------------------------------------------------

import * as os from 'os';
import * as path from 'path';

const tmpConfigDir = path.join(os.tmpdir(), `cap-notice-preannounce-${process.pid}`);
vi.mock('../../../src/host/config/configPaths', () => ({
  getUserConfigDir: () => tmpConfigDir,
}));

import { buildCapabilityCandidateNotice } from '../../../src/host/agent/capabilityCandidateNotice';
import { extractUserRequest, wrapWithTurnSystemContext } from '../../../src/shared/utils/turnScaffold';
import { getCapabilityCandidateStore } from '../../../src/host/services/skills/capabilityCandidateStore';
import { observeTurn } from '../../../src/host/services/skills/capabilityGapDetector';

const T0 = Date.now();

function step(toolName: string, command?: string) {
  return {
    toolCallId: `${toolName}-${Math.random()}`,
    toolName,
    args: command ? { command } : {},
    success: true,
    outputPreview: '',
    duration: 10,
    timestamp: T0,
  };
}

/** 攒一条真的进首屏的候选（与 capabilityCandidateNotice.test.ts 同款夹具）。 */
function seedAboveFoldCandidate(): void {
  const steps = [
    step('bash', 'screencapture -x a.png'),
    step('bash', 'tesseract a.png out'),
    step('write_file'),
  ];
  observeTurn({ userMessage: '把截图里的表格转成 Excel', steps, tokens: 30_000 }, T0);
  observeTurn({ userMessage: '再转一批', steps, tokens: 30_000 }, T0 + 1000);
}

describe('delegate_task preannounce 端到端管线（真实候选能力块 + 真实包装）', () => {
  beforeEach(() => {
    getCapabilityCandidateStore().resetForTests();
  });

  it.each([
    { userRequest: '帮我研究 React 的最新版本', title: undefined },
    { userRequest: '帮我整理三份会议纪要', title: '帮我整理三份会议纪要' },
  ])('preannounce 只取用户原话 $userRequest，不是候选能力块的残句', async ({ userRequest, title }) => {
    seedAboveFoldCandidate();
    const notice = buildCapabilityCandidateNotice(`s-preannounce-pipeline-${userRequest}`);
    expect(notice).not.toBeNull();
    expect(notice).toContain('<user_request>'); // 块内 prose 确实带同名标签（病灶来源）

    const wrapped = wrapWithTurnSystemContext([notice as string], userRequest);
    expect(extractUserRequest(wrapped)).toBe(userRequest);

    const preview = emitCommandCenterToolStart({
      toolName: 'delegate_task',
      commandCenterEnabled: true,
      streamedContent: '',
      existingPreannounce: '',
      userMessage: wrapped,
      emitPreview: () => {},
      emitToolStart: () => {},
    });

    // 证据 ③：直接把 preview 打进测试输出
    console.log('[preannounce-pipeline-preview]', preview);

    expect(preview).toBe(title
      ? BACKGROUND_TASK_PREANNOUNCE.zh.named.replace('{title}', title)
      : BACKGROUND_TASK_PREANNOUNCE.zh.generic);
    expect(await metadataTitleFor(wrapped)).toBe(title);
    expect(preview).not.toContain('统计内容');
    expect(preview).not.toContain('里的用户原话');
    expect(preview).not.toContain('background_capability_stats');
  });

  it.each([
    { userRequest: '研究 React 的最新版本', title: undefined },
    { userRequest: '整理三份会议纪要', title: '整理三份会议纪要' },
  ])('对照：同一管线在无候选（无注入块）时 $userRequest 走同一规则', async ({ userRequest, title }) => {
    const wrapped = wrapWithTurnSystemContext([], userRequest);
    const preview = emitCommandCenterToolStart({
      toolName: 'delegate_task',
      commandCenterEnabled: true,
      streamedContent: '',
      existingPreannounce: '',
      userMessage: wrapped,
      emitPreview: () => {},
      emitToolStart: () => {},
    });
    expect(preview).toBe(title
      ? BACKGROUND_TASK_PREANNOUNCE.zh.named.replace('{title}', title)
      : BACKGROUND_TASK_PREANNOUNCE.zh.generic);
    expect(await metadataTitleFor(wrapped)).toBe(title);
  });

  // 台账②三种形状（rework r2）：extractUserRequest 取不出可靠原话时，preannounce
  // 只能说固定句，不得拿脚手架片段凑数。三个形状都走真实 notice + 真实包装管线。
  const FIXED_SENTENCE = '我先把这项任务交给后台执行，完成后回到这里交付结果。';

  // 纯中文那条不含拉丁字母，只有脚手架判别能拦住它。
  const SHAPE_REQUESTS = ['帮我研究 React 的最新版本', '帮我整理三份会议纪要'];

  function expectNoScaffoldFragment(preview: string): void {
    expect(preview).not.toContain('统计内容');
    expect(preview).not.toContain('里的用户原话');
    expect(preview).not.toContain('background_capability_stats');
  }

  it.each(SHAPE_REQUESTS)('形状a：</user_request> 结束标签后还带内容（%s）→ 固定句，不引用脚手架', (userRequest) => {
    seedAboveFoldCandidate();
    const notice = buildCapabilityCandidateNotice(`s-shape-trailing-${userRequest}`);
    expect(notice).not.toBeNull();
    const wrapped = wrapWithTurnSystemContext([notice as string], userRequest);
    // 生产面不会产出这种形状（所有生产者都把包装体放在最末），这是防御形状：
    // 结束标签之后又被拼了一段脚手架内容。
    const withTrailing = `${wrapped}\n\n<turn_workbench_context>工作台偏好原文</turn_workbench_context>`;

    const preview = emitCommandCenterToolStart({
      toolName: 'delegate_task',
      commandCenterEnabled: true,
      streamedContent: '',
      existingPreannounce: '',
      userMessage: withTrailing,
      emitPreview: () => {},
      emitToolStart: () => {},
    });
    console.log('[preannounce-shape-a-trailing]', preview);
    expect(preview).toBe(FIXED_SENTENCE);
    expectNoScaffoldFragment(preview);
  });

  it.each(SHAPE_REQUESTS)('形状b：嵌套包装（%s 已包装再被整条包一层）→ 固定句', (userRequest) => {
    seedAboveFoldCandidate();
    const notice = buildCapabilityCandidateNotice(`s-shape-nested-${userRequest}`);
    expect(notice).not.toBeNull();
    const once = wrapWithTurnSystemContext([notice as string], userRequest);
    const twice = wrapWithTurnSystemContext(['<turn_workbench_context>工作台偏好原文</turn_workbench_context>'], once);

    const preview = emitCommandCenterToolStart({
      toolName: 'delegate_task',
      commandCenterEnabled: true,
      streamedContent: '',
      existingPreannounce: '',
      userMessage: twice,
      emitPreview: () => {},
      emitToolStart: () => {},
    });
    console.log('[preannounce-shape-b-nested]', preview);
    expect(preview).toBe(FIXED_SENTENCE);
    expectNoScaffoldFragment(preview);
  });

  it.each(SHAPE_REQUESTS)('形状c：没有包装但脚手架块在（%s）→ 固定句', (userRequest) => {
    seedAboveFoldCandidate();
    const notice = buildCapabilityCandidateNotice(`s-shape-unwrapped-${userRequest}`);
    expect(notice).not.toBeNull();
    // 块直接拼在原话前、没有 <user_request> 包装（未走 wrap 的防御形状）
    const bare = `${notice}\n\n${userRequest}`;

    const preview = emitCommandCenterToolStart({
      toolName: 'delegate_task',
      commandCenterEnabled: true,
      streamedContent: '',
      existingPreannounce: '',
      userMessage: bare,
      emitPreview: () => {},
      emitToolStart: () => {},
    });
    console.log('[preannounce-shape-c-unwrapped]', preview);
    expect(preview).toBe(FIXED_SENTENCE);
    expectNoScaffoldFragment(preview);
  });
});

describe('session command center renderer-visible preannounce', () => {
  it('emits non-empty task-bound assistant text before the delegate_task row', async () => {
    const userMessage = '<session_command_center>internal</session_command_center>\n<user_request>研究 React 的最新版本</user_request>';
    const events: Array<{ type: string; text?: string }> = [];
    const preview = emitCommandCenterToolStart({
      toolName: 'delegate_task',
      commandCenterEnabled: true,
      streamedContent: '',
      existingPreannounce: '',
      userMessage,
      emitPreview: (text) => events.push({ type: 'message_delta', text }),
      emitToolStart: () => events.push({ type: 'stream_tool_call_start' }),
    });

    expect(preview).toBe(BACKGROUND_TASK_PREANNOUNCE.zh.generic);
    expect(await metadataTitleFor(userMessage)).toBeUndefined();
    expect(events).toEqual([
      { type: 'message_delta', text: preview },
      { type: 'stream_tool_call_start' },
    ]);
    expect(events[0].text?.trim()).not.toBe('');
  });

  it('does not duplicate a model-provided preamble', () => {
    const emitPreview = vi.fn();
    const emitToolStart = vi.fn();
    const preview = emitCommandCenterToolStart({
      toolName: 'delegate_task',
      commandCenterEnabled: true,
      streamedContent: '我先去研究。',
      existingPreannounce: '',
      userMessage: '研究 React',
      emitPreview,
      emitToolStart,
    });
    expect(preview).toBe('');
    expect(emitPreview).not.toHaveBeenCalled();
    expect(emitToolStart).toHaveBeenCalledOnce();
  });
});


describe('generic scaffold rejection through emitCommandCenterToolStart', () => {
  it.each(['repeated_workarounds', 'other_tag', 'SYSTEM-context', 'tag42'])('rejects <%s> anywhere in extracted requests', (tag) => {
    for (const locale of ['zh', 'en'] as const) {
      for (const request of [`<${tag}>system context</${tag}>`, `整理周报 </${tag}>`, `整理周报 <${tag}>`]) {
        const preview = emitCommandCenterToolStart({
          toolName: 'delegate_task', locale, commandCenterEnabled: true,
          streamedContent: '', existingPreannounce: '',
          userMessage: wrapWithTurnSystemContext([], request),
          emitPreview: () => {}, emitToolStart: () => {},
        });
        expect(preview).toBe(BACKGROUND_TASK_PREANNOUNCE[locale].generic);
      }
    }
  });

  it.each(['zh', 'en'] as const)('keeps the named sentence for a plain request in %s', (locale) => {
    const preview = emitCommandCenterToolStart({
      toolName: 'delegate_task', locale, commandCenterEnabled: true,
      streamedContent: '', existingPreannounce: '', userMessage: '整理周报',
      emitPreview: () => {}, emitToolStart: () => {},
    });
    expect(preview).toBe(BACKGROUND_TASK_PREANNOUNCE[locale].named.replace('{title}', '整理周报'));
  });
});

// ---------------------------------------------------------------------------
// 转述标题：只有含 CJK 且不含拉丁字母的完整短标题可以带引号。命令、路径、参数、产品名，
// 以及任何需要截断的标题，都回落现成的固定句，不再把片段放进引号（FB-3688）。
// 全部通过生产入口 emitCommandCenterToolStart（预览文案）与
// finishCommandCenterPreannounce（backgroundTaskPreannounce.title 元数据）验证。
// ---------------------------------------------------------------------------

function unpublishedTurn() {
  return {
    submissionCommandCenterPreannouncePublished: false,
    markSubmissionCommandCenterPreannouncePublished() {},
  };
}

async function metadataTitleFor(userMessage: string): Promise<string | undefined> {
  const response = await finishCommandCenterPreannounce(
    { type: 'tool_use', content: '', toolCalls: [{ id: 'call-1', name: 'delegate_task', arguments: {} }] },
    'preface',
    userMessage,
    unpublishedTurn(),
    [],
  );
  return response.backgroundTaskPreannounce?.title;
}

describe('preannounce title boundary truncation', () => {
  function previewFor(userMessage: string, locale: 'zh' | 'en' = 'zh'): string {
    return emitCommandCenterToolStart({
      toolName: 'delegate_task', locale, commandCenterEnabled: true,
      streamedContent: '', existingPreannounce: '', userMessage,
      emitPreview: () => {}, emitToolStart: () => {},
    });
  }

  describe('recovery notice handling', () => {
    const legacyNotice = '【历史恢复提示】原始 user 消息缺失；以下内容由脱敏后的 telemetry 重建，不是用户原话。路径、标识符、数字和敏感值可能已被缩写或替换，不要将它们当作可直接执行的精确文件或命令目标。';
    const newNotice = '【历史恢复提示】这条用户消息是根据 App 的运行记录还原的，措辞、路径和数字可能被缩短或写错，不要把缩短的路径当作确切目标。用户问起这条消息时，只对用户说「这条消息是根据运行记录还原的，路径可能不完整」，并请用户给出完整路径，或把文件直接发给你。不要为了找这个缩短的路径去搜索整台电脑或用户的个人文件夹。回复里不要出现 telemetry、重建、脱敏、home、shell、Glob 这些词，也不要提任何工具名。';
    const request = '帮我把本周会议纪要整理成三条要点';
    const residue = legacyNotice.slice(0, 40);

    it.each([
      { name: '(a) full legacy prefix', message: `${legacyNotice}\n\n${request}`, title: request },
      { name: '(b) full new prefix', message: `${newNotice}\n\n${request}`, title: request },
      { name: '(c) truncated residue', message: residue, title: undefined },
      { name: '(d) wrapped truncated residue', message: `<user_request>${residue}</user_request>`, title: undefined },
      { name: '(e) plain request', message: request, title: request },
    ])('$name', async ({ message, title }) => {
      for (const locale of ['zh', 'en'] as const) {
        const copy = BACKGROUND_TASK_PREANNOUNCE[locale];
        expect(previewFor(message, locale)).toBe(title ? copy.named.replace('{title}', title) : copy.generic);
      }
      expect(await metadataTitleFor(message)).toBe(title);
    });
  });

  it.each([
    {
      name: 'Chinese',
      request: '帮我研究一下 Tauri 2 和 Electron 在体积和启动速度上的差别并整理成一页对比',
      fragment: '帮我研究一下 Tauri 2 和 Electron 在…',
    },
    {
      name: 'English',
      request: 'Research the differences between Tauri 2 and Electron in bundle size and startup speed',
      fragment: 'Research the differences…',
    },
    {
      name: 'mixed Chinese-English',
      request: '帮我对比 Tauri 2 和 Electron 在 installer size、startup time 上的差别并整理',
      fragment: '帮我对比 Tauri 2 和 Electron 在…',
    },
  ])('uses generic copy instead of quoting a cut $name request', async ({ request, fragment }) => {
    for (const locale of ['zh', 'en'] as const) {
      const preview = previewFor(request, locale);
      expect(preview).toBe(BACKGROUND_TASK_PREANNOUNCE[locale].generic);
      expect(preview).not.toContain(fragment);
      expect(preview).not.toContain('…');
    }
    expect(await metadataTitleFor(request)).toBeUndefined();
  });

  it('does not quote a clause cut inside the old budget', async () => {
    const request = 'Compare Tauri and Electron, then write a one-page summary for me';
    const fragment = 'Compare Tauri and Electron…';
    expect(previewFor(request, 'en')).toBe(BACKGROUND_TASK_PREANNOUNCE.en.generic);
    expect(previewFor(request, 'en')).not.toContain(fragment);
    expect(await metadataTitleFor(request)).toBeUndefined();
  });

  it.each([
    { locale: 'zh' as const, request: '帮我用 Bash 跑一段 osascript，十分钟后弹窗提醒我喝水' },
    { locale: 'en' as const, request: 'use bash to run a multi-line osascript reminder for me please' },
  ])('falls back to generic copy when the request names tools ($locale)', async ({ locale, request }) => {
    const preview = previewFor(request, locale);
    expect(preview).toBe(BACKGROUND_TASK_PREANNOUNCE[locale].generic);
    expect(preview).not.toMatch(/bash|zsh|shell|terminal|osascript|applescript|powershell|curl|sudo/i);
    expect(await metadataTitleFor(request)).toBeUndefined();
  });

  it.each([
    'run delegate_task for this and report back here when it finishes',
    '请运行 `npm test` 然后把失败用例整理给我',
    'run this script\n$ ls -la /tmp 然后把输出整理成表格',
  ])('falls back to generic copy for command-like request: %j', async (request) => {
    for (const locale of ['zh', 'en'] as const) {
      expect(previewFor(request, locale)).toBe(BACKGROUND_TASK_PREANNOUNCE[locale].generic);
      expect(await metadataTitleFor(request)).toBeUndefined();
    }
  });

  it('a ≤30-code-point request with product names uses generic copy', async () => {
    const request = '研究 Tauri 和 Electron 的体积差别';
    for (const locale of ['zh', 'en'] as const) {
      expect(previewFor(request, locale)).toBe(BACKGROUND_TASK_PREANNOUNCE[locale].generic);
    }
    expect(await metadataTitleFor(request)).toBeUndefined();
  });

  it('a Chinese request is quoted whole at 30 code points and never cut at 31', async () => {
    const atBudget = '帮我把本周三次会议的纪要整理成一页周五交接说明并列出待办事项';
    const overBudget = `请${atBudget}`;
    expect(Array.from(atBudget)).toHaveLength(30);
    for (const locale of ['zh', 'en'] as const) {
      const copy = BACKGROUND_TASK_PREANNOUNCE[locale];
      expect(previewFor(atBudget, locale)).toBe(copy.named.replace('{title}', atBudget));
      expect(previewFor(overBudget, locale)).toBe(copy.generic);
    }
    expect(await metadataTitleFor(atBudget)).toBe(atBudget);
    expect(await metadataTitleFor(overBudget)).toBeUndefined();
  });

  it('a >30-code-point clean request uses generic copy instead of one ellipsis', async () => {
    const request = '帮我研究一下 Tauri 2 和 Electron 在体积和启动速度上的差别并整理成一页对比';
    const preview = previewFor(request);
    expect(preview).toBe(BACKGROUND_TASK_PREANNOUNCE.zh.generic);
    expect(preview).not.toContain('…');
    expect(preview).not.toContain('帮我研究一下 Tauri 2 和 Electron 在');
    expect(await metadataTitleFor(request)).toBeUndefined();
  });

  it('a request that is one unbroken token has nothing to quote → generic copy', async () => {
    const request = 'a'.repeat(29);
    expect(previewFor(request)).toBe(BACKGROUND_TASK_PREANNOUNCE.zh.generic);
    expect(await metadataTitleFor(request)).toBeUndefined();
  });
});

describe('command and path fragments stay out of the quoted preannounce', () => {
  function previewFor(userMessage: string, locale: 'zh' | 'en' = 'zh'): string {
    return emitCommandCenterToolStart({
      toolName: 'delegate_task', locale, commandCenterEnabled: true,
      streamedContent: '', existingPreannounce: '', userMessage,
      emitPreview: () => {}, emitToolStart: () => {},
    });
  }

  it.each([
    {
      name: 'short path',
      request: '打开 ./notes/a.md',
      absent: ['./notes', 'a.md'],
    },
    {
      name: 'long path',
      request: '整理 ./projects/team-planning/weekly-notes 里的三份笔记',
      absent: ['projects', 'weekly-notes', '…', './'],
    },
    {
      name: 'command with path and assignment',
      request: '请交给 coder 角色帮我执行 dd if=/dev/null of=./empty-probe.bin count=0',
      absent: ['dd', '/dev', 'empty-probe', 'if=', 'count=0', '…'],
    },
    {
      name: 'short command',
      request: '请执行 dd',
      absent: ['dd'],
    },
    {
      name: 'bare directory listing command in Chinese prose',
      request: '请在后台执行 ls',
      absent: ['ls'],
    },
    {
      name: 'bare remove command in English prose',
      request: 'Run rm in the background',
      absent: ['rm'],
    },
    {
      name: 'adjacent Chinese text and command',
      request: '后台执行pwd后告诉我',
      absent: ['pwd'],
    },
    {
      name: 'explicit command with an unfamiliar executable',
      request: 'Run the command mycli',
      absent: ['mycli'],
    },
    {
      name: 'flag argument',
      request: '请用 --dry-run 预演一遍',
      absent: ['--dry-run', 'dry-run'],
    },
  ])('generic copy for $name through emitCommandCenterToolStart', async ({ request, absent }) => {
    for (const locale of ['zh', 'en'] as const) {
      const preview = previewFor(request, locale);
      expect(preview).toBe(BACKGROUND_TASK_PREANNOUNCE[locale].generic);
      for (const piece of absent) expect(preview).not.toContain(piece);
    }
    expect(await metadataTitleFor(request)).toBeUndefined();
  });

  it.each([
    ['zh', '整理周报'],
  ] as const)('keeps a complete short %s title', async (locale, request) => {
    expect(previewFor(request, locale)).toBe(BACKGROUND_TASK_PREANNOUNCE[locale].named.replace('{title}', request));
    expect(await metadataTitleFor(request)).toBe(request);
  });

  it('uses generic copy for the complete short en title Review CRM notes', async () => {
    const request = 'Review CRM notes';
    expect(previewFor(request, 'en')).toBe(BACKGROUND_TASK_PREANNOUNCE.en.generic);
    expect(previewFor(request, 'en')).not.toContain(request);
    expect(await metadataTitleFor(request)).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Short command requests and complete safe titles.
// ---------------------------------------------------------------------------

describe('short command requests and safe titles', () => {
  function emit(userMessage: string, locale: 'zh' | 'en') {
    const emitted: string[] = [];
    const returned = emitCommandCenterToolStart({
      toolName: 'delegate_task', locale, commandCenterEnabled: true,
      streamedContent: '', existingPreannounce: '', userMessage,
      emitPreview: (text) => emitted.push(text), emitToolStart: () => {},
    });
    return { emitted, returned };
  }

  async function stored(userMessage: string, preview: string) {
    const response = await finishCommandCenterPreannounce(
      { type: 'tool_use', content: '', toolCalls: [{ id: 'call-1', name: 'delegate_task', arguments: {} }] },
      preview,
      userMessage,
      unpublishedTurn(),
      [],
    );
    return response.backgroundTaskPreannounce;
  }

  it.each([
    { language: 'zh', request: '请后台执行 npm test 并做报告网页', command: 'npm test' },
    { language: 'zh', request: '请后台执行 npm test', command: 'npm test' },
    { language: 'en', request: 'Please review notes', command: 'review notes' },
    { language: 'en', request: 'Review notes', command: 'Review notes' },
    { language: 'en', request: 'Could you sort files', command: 'sort files' },
    { language: 'en', request: 'Kindly check results', command: 'check results' },
    { language: 'en', request: 'Please compare notes', command: 'compare notes' },
    { language: 'en', request: 'Please update CRM notes', command: 'update CRM notes' },
    { language: 'en', request: 'Please list the files', command: 'list the files' },
    { language: 'en', request: 'Please review ABC notes', command: 'review ABC notes' },
    { language: 'en', request: 'Please make sample data', command: 'make sample data' },
    { language: 'en', request: 'Please make LINT', command: 'make LINT' },
    { language: 'en', request: 'Please MyCLI sync', command: 'MyCLI' },
    { language: 'en', request: 'Please make lint and report', command: 'make lint' },
    { language: 'en', request: 'MyCLI sync', command: 'MyCLI' },
    { language: 'en', request: 'Toolbox push', command: 'Toolbox' },
    { language: 'en', request: 'Kindly Toolbox push', command: 'Toolbox' },
    { language: 'en', request: 'Make @QA:fast+1', command: '@QA:fast+1' },
    { language: 'en', request: 'Make lint before lunch', command: 'Make lint' },
    { language: 'en', request: 'Review notes and MyCLI sync', command: 'MyCLI' },
    { language: 'en', request: 'Please make a list, Foo push', command: 'Foo push' },
    { language: 'en', request: 'Please review', command: 'review' },
    { language: 'en', request: 'Please make lint', command: 'make lint' },
    { language: 'en', request: 'Please make e2e-smoke', command: 'make e2e-smoke' },
    { language: 'en', request: 'Please make deploy then report', command: 'make deploy' },
    { language: 'en', request: 'Please mycli sync', command: 'mycli' },
    { language: 'en', request: 'Please make docs-site', command: 'make docs-site' },
    { language: 'en', request: 'Could you foo-cli push', command: 'foo-cli' },
    { language: 'en', request: 'Would you please zeta sync', command: 'zeta' },
    { language: 'en', request: 'Please make all', command: 'make all' },
    { language: 'en', request: 'Can you make clean?', command: 'make clean' },
    { language: 'en', request: 'Please make test then report', command: 'make test' },
    { language: 'en', request: 'Please make test data', command: 'make test data' },
    { language: 'en', request: 'Please make a list', command: 'make a list' },
    { language: 'en', request: 'can you please make a list', command: 'make a list' },
    { language: 'en', request: 'Please make a weekly plan', command: 'make a weekly plan' },
    { language: 'en', request: 'Please make all titles bold', command: 'make all titles bold' },
    { language: 'en', request: 'Make Test Data', command: 'Make Test Data' },
    { language: 'en', request: 'Please MAKE docs', command: 'MAKE docs' },
    { language: 'en', request: 'Please vitest run', command: 'vitest run' },
    { language: 'en', request: 'Please npm test', command: 'npm test' },
    { language: 'en', request: 'Can you pytest the api folder', command: 'pytest' },
    { language: 'en', request: 'Please git status then report', command: 'git status' },
    { language: 'en', request: 'Run npm test in background', command: 'npm test' },
    { language: 'zh', request: '帮我在后台跑 git status 看看', command: 'git status' },
    // Former named English list (#5088): each also reads as a same-named executable with arguments.
    ...[
      'Compare notes', 'Please compare digits', 'please compare digits', 'Please delete the test file',
      'Summarize my notes', 'Explain Git branching to me', 'Explain Python syntax', 'Review CRM notes',
      'Kindly Review CRM notes', 'Draft a short report',
      'COMPARE NOTES', 'compare notes', 'PLEASE DELETE THE TEST FILE', 'please delete the test file',
      'summarize my notes', 'Explain git branching to me', 'review crm notes', 'DRAFT A SHORT REPORT',
      'PLEASE MAKE LINT', 'please mycli sync',
    ].map((request) => ({ language: 'en', request, command: request })),
    { language: 'en', request: 'Please zeta digits', command: 'zeta' },
    { language: 'en', request: 'Please mycli the test file', command: 'mycli' },
    { language: 'en', request: 'Explain mycli syntax', command: 'mycli' },
    { language: 'en', request: 'Draft a short fooctl report', command: 'fooctl' },
  ])('$language request $request emits only generic copy without $command', async ({ request, command }) => {
    for (const locale of ['en', 'zh'] as const) {
      const generic = BACKGROUND_TASK_PREANNOUNCE[locale].generic;
      const { emitted, returned } = emit(request, locale);
      expect(emitted).toEqual([generic]);
      expect(emitted[0]).not.toContain(command);
      expect(returned).toBe(generic);
      expect(returned).not.toContain(command);
      const preannounce = await stored(request, returned);
      expect(preannounce?.text).toBe(generic);
      expect(preannounce?.title).toBeUndefined();
      expect(preannounce?.toolCallId).toBe('call-1');
      expect(JSON.stringify(preannounce)).not.toContain(command);
    }
  });

  it.each([
    ['后台帮我 yarn build 一下', 'yarn build'],
    ['用 python main.py 生成周报', 'main.py'],
    ['cargo run 之后把结果整理给我', 'cargo run'],
    ['make all 并汇总报错', 'make all'],
    ['npm run build in the background', 'npm run'],
    ['In the background, npm test', 'npm test'],
    ['pytest', 'pytest'],
    ['跑一下 pytest', 'pytest'],
    ['请后台执行 mycli', 'mycli'],
    ['整理日志 && 发给我', '&&'],
    ['把结果 > 报告', '>'],
    ['整理 ~ 下的笔记', '~'],
    ['设置 retries=3 后重跑', 'retries'],
    ['整理 notes.md', 'notes.md'],
    ['请用--dry-run预演', 'dry-run'],
  ])('generic copy for the command shape in %j', async (request, fragment) => {
    for (const locale of ['zh', 'en'] as const) {
      const { emitted, returned } = emit(request, locale);
      expect(emitted).toEqual([BACKGROUND_TASK_PREANNOUNCE[locale].generic]);
      expect(returned).not.toContain(fragment);
    }
    expect(await metadataTitleFor(request)).toBeUndefined();
  });

  it.each([
    '整理周报',
    '整理三份笔记',
    '帮我把本周会议纪要整理成三条要点',
  ])('keeps the complete safe title %j in the named sentence', async (request) => {
    for (const locale of ['zh', 'en'] as const) {
      const named = BACKGROUND_TASK_PREANNOUNCE[locale].named.replace('{title}', request);
      const { emitted, returned } = emit(request, locale);
      expect(emitted).toEqual([named]);
      expect(returned).toBe(named);
      const preannounce = await stored(request, returned);
      expect(preannounce).toEqual({ text: named, title: request, toolCallId: 'call-1' });
    }
  });

  it('uses generic copy for product names, which have the same shape as a command', async () => {
    expect(Array.from('对比 Apple Notes、Notion、Obsidian')).toHaveLength(30);
    for (const request of ['对比 Apple Notes、Notion、Obsidian', '比较 Figma、Sketch 和 Canva', '研究 iPhone 16 和 Pixel 9 的差别']) {
      for (const locale of ['zh', 'en'] as const) {
        const { emitted, returned } = emit(request, locale);
        expect(emitted).toEqual([BACKGROUND_TASK_PREANNOUNCE[locale].generic]);
        expect(await stored(request, returned)).toEqual({
          text: BACKGROUND_TASK_PREANNOUNCE[locale].generic, title: undefined, toolCallId: 'call-1',
        });
      }
    }
  });

  // One rule covers every row: a request with any Latin letter is never quoted.
  it.each([
    ['Please make lint', 'make lint'],
    ['Please mycli sync', 'mycli'],
    ['Please compare digits', 'compare digits'],
    ['请 make lint', 'make lint'],
    ['请 MAKE LINT', 'MAKE LINT'],
    ['请 Make Lint', 'Make Lint'],
    ['请后台执行 NPM TEST', 'NPM TEST'],
    ['请 pytest 一下', 'pytest'],
    ['用 pytest 测一下 api', 'pytest'],
    ['请 ＭＡＫＥ ＬＩＮＴ', 'ＭＡＫＥ ＬＩＮＴ'],
  ])('never quotes the Latin letters in %j', async (request, command) => {
    for (const locale of ['zh', 'en'] as const) {
      const generic = BACKGROUND_TASK_PREANNOUNCE[locale].generic;
      const { emitted, returned } = emit(request, locale);
      expect(emitted).toEqual([generic]);
      expect(returned).toBe(generic);
      expect(returned).not.toContain(command);
      const preannounce = await stored(request, returned);
      expect(preannounce).toEqual({ text: generic, title: undefined, toolCallId: 'call-1' });
      expect(JSON.stringify(preannounce)).not.toContain(command);
    }
  });

  // No Latin letter here, so only the syntax checks keep these out of the quotes.
  it.each([
    '处理 `周报` 并整理',
    '处理下面这行\n$ 整理',
    '整理 ./会议纪要/本周 里的笔记',
    '整理 会议纪要\\本周 里的笔记',
    '整理日志 | 发给我',
    '整理日志 && 发给我',
    '把结果 > 报告',
    '整理 ~ 下的笔记',
    '设置 次数=3 后重跑',
  ])('uses generic copy for letter-free command syntax in %j', async (request) => {
    for (const locale of ['zh', 'en'] as const) {
      expect(emit(request, locale).emitted).toEqual([BACKGROUND_TASK_PREANNOUNCE[locale].generic]);
    }
    expect(await metadataTitleFor(request)).toBeUndefined();
  });

  it('uses generic copy for an English title whose lowercase words sit inside the sentence', async () => {
    const request = 'Summarize my notes';
    expect(emit(request, 'en').returned).toBe(BACKGROUND_TASK_PREANNOUNCE.en.generic);
    expect(await metadataTitleFor(request)).toBeUndefined();
  });

  it('uses generic copy for a clean request one code point over the 30-code-point budget', async () => {
    const request = '请对比 Apple Notes、Notion、Obsidian';
    expect(Array.from(request)).toHaveLength(31);
    expect(emit(request, 'zh').returned).toBe(BACKGROUND_TASK_PREANNOUNCE.zh.generic);
    expect(await metadataTitleFor(request)).toBeUndefined();
  });

  it('appends the bring-app-to-front guidance when an empty-text native teaching delegation is preannounced', async () => {
    const teachingPrompt = 'Find Preview with list_windows, look with get_window_state, then use point_on_screen.';
    for (const { userMessage, locale } of [
      { userMessage: '教我在预览里裁剪图片', locale: 'zh' as const },
      { userMessage: 'Teach me how to crop an image in Preview', locale: 'en' as const },
    ]) {
      const { returned } = emit(userMessage, locale);
      const extraDeltas: string[] = [];
      const response = await finishCommandCenterPreannounce(
        {
          type: 'tool_use',
          content: '',
          toolCalls: [{ id: 'call-teach-1', name: 'delegate_task', arguments: { prompt: teachingPrompt } }],
        },
        returned,
        userMessage,
        unpublishedTurn(),
        [],
        undefined,
        { locale, emitExtra: (delta) => extraDeltas.push(delta) },
      );
      const bringFront = BACKGROUND_TASK_PREANNOUNCE[locale].screenTeachingBringFront;
      expect(response.content).toBe(`${returned}\n${bringFront}`);
      // Keep bring-to-front guidance outside backgroundTaskPreannounce.text so
      // TraceNodeRenderer's prefix replacement preserves it after message settle.
      expect(response.backgroundTaskPreannounce?.text).toBe(returned);
      expect(response.content?.slice(response.backgroundTaskPreannounce!.text.length)).toBe(`\n${bringFront}`);
      expect(extraDeltas).toEqual([`\n${bringFront}`]);
    }

    // Ordinary non-teaching delegations must keep the existing preannounce copy unchanged.
    const ordinaryExtras: string[] = [];
    const { returned: ordinaryPreview } = emit('整理项目周报', 'zh');
    const ordinary = await finishCommandCenterPreannounce(
      {
        type: 'tool_use',
        content: '',
        toolCalls: [{ id: 'call-other-1', name: 'delegate_task', arguments: { prompt: 'Summarize the weekly report.' } }],
      },
      ordinaryPreview,
      '整理项目周报',
      unpublishedTurn(),
      [],
      undefined,
      { locale: 'zh', emitExtra: (delta) => ordinaryExtras.push(delta) },
    );
    expect(ordinary.content).toBe(ordinaryPreview);
    expect(ordinaryExtras).toEqual([]);
  });
});
