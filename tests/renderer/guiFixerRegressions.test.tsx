// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PermissionRequest } from '../../src/renderer/components/PermissionDialog/types';
import type { TraceProjection, TraceTurn } from '../../src/shared/contract/trace';
import type { TurnArtifactOwnershipItem } from '../../src/shared/contract/turnTimeline';
import type { Task } from '../../src/shared/contract/backgroundTask';
import { zh } from '../../src/renderer/i18n/zh';
import { useToastStore, toast } from '../../src/renderer/hooks/useToast';
import { ToastContainer } from '../../src/renderer/components/Toast';
import { setToastBottomObstruction } from '../../src/renderer/components/toastReserve';
import { useWorkbenchFocusStore } from '../../src/renderer/stores/workbenchFocusStore';
import { decideArtifactFollowOpen } from '../../src/renderer/utils/artifactFollow';
import { formatAddressBarDisplay, isBrowserErrorPageState } from '../../src/renderer/utils/browserAddressDisplay';
import { classifyDeliverableItems } from '../../src/renderer/utils/deliverableClassification';
import { isInternalSearchResultItem, buildSidebarMessageSearchHitGroups } from '../../src/renderer/utils/sidebarMessageSearch';
import { isInternalBackgroundDispatchPrompt } from '../../src/renderer/utils/userBubbleSanitizer';
import { describeSessionTaskApproval, sessionTaskDetailRows } from '../../src/renderer/components/PermissionDialog/taskApprovalPresentation';
import { describeApproval } from '../../src/renderer/components/PermissionDialog/describeApproval';
import { permissionConsequence } from '../../src/renderer/components/PermissionDialog/permissionPresentation';
import repairMarkdown from '../../src/renderer/components/features/chat/MessageBubble/repairMarkdown';
import { projectBackgroundReceipts } from '../../src/renderer/utils/backgroundReceiptProjection';
import { buildOverviewRunHeaderModel } from '../../src/renderer/utils/overviewRunHeader';
import { projectTurns } from '../../src/renderer/hooks/useTurnProjection';

afterEach(() => {
  cleanup();
  useToastStore.setState({ toasts: [] });
  setToastBottomObstruction('test-slot', false);
  useWorkbenchFocusStore.setState({ workbenchFocused: false });
});

describe('NEO-008: toast deduplication by dedupeKey', () => {
  beforeEach(() => {
    useToastStore.setState({ toasts: [] });
  });

  it('replaces an existing warning toast in-place when dedupeKey matches', () => {
    const id1 = toast.warning('「新建任务」连续 2 次没有成功。', undefined, 5000, 'tool_failure_streak:s1:task_create');
    const id2 = toast.warning('「新建任务」连续 3 次没有成功。', undefined, 5000, 'tool_failure_streak:s1:task_create');
    const toasts = useToastStore.getState().toasts;
    expect(toasts).toHaveLength(1);
    expect(id2).toBe(id1);
    expect(toasts[0]?.message).toContain('连续 3 次');
  });
});

describe('NEO-026: ToastContainer stays pinned in top-right safe corner regardless of DecisionSlot or workbench focus', () => {
  it('always anchors in top-right corner and never floats in bottom-center', () => {
    render(<ToastContainer />);
    act(() => {
      toast.warning('有 3 条提醒需要你处理', undefined, 0);
    });
    const alert = screen.getByRole('alert');
    expect(alert.parentElement?.classList.contains('top-14')).toBe(true);
    expect(alert.parentElement?.classList.contains('right-4')).toBe(true);
    expect(alert.parentElement?.classList.contains('bottom-32')).toBe(false);
    expect(alert.parentElement?.classList.contains('left-1/2')).toBe(false);

    act(() => {
      setToastBottomObstruction('test-slot', true);
    });
    expect(alert.parentElement?.classList.contains('top-14')).toBe(true);
    expect(alert.parentElement?.classList.contains('right-4')).toBe(true);
    expect(alert.parentElement?.classList.contains('bottom-32')).toBe(false);
  });

  it('stays in top-right safe corner when workbench is in fullscreen focus mode', () => {
    useWorkbenchFocusStore.setState({ workbenchFocused: true });
    render(<ToastContainer />);
    act(() => {
      toast.warning('有 3 条提醒需要你处理', undefined, 0);
    });
    const alert = screen.getByRole('alert');
    expect(alert.parentElement?.classList.contains('top-14')).toBe(true);
    expect(alert.parentElement?.classList.contains('right-4')).toBe(true);
  });
});

describe('NEO-009: active media playback prevents auto-switching preview tabs', () => {
  it('sets activate=false and attention=true while another media tab is playing', () => {
    const decision = decideArtifactFollowOpen({
      paused: false,
      focusInOtherWorkbenchView: false,
      lastWorkbenchInteractionAt: 0,
      now: 10_000,
      mediaPlayingInOtherTab: true,
    });
    expect(decision).toEqual({ activate: false, attention: true });
  });
});

describe('NEO-074: browser error page detection and address bar masking', () => {
  it('detects chromewebdata and ERR_CONNECTION_REFUSED error states', () => {
    expect(isBrowserErrorPageState({ url: 'chrome-error://chromewebdata/', title: '127.0.0.1' })).toBe(true);
    expect(isBrowserErrorPageState({ url: 'chromewebdata', title: '' })).toBe(true);
    expect(isBrowserErrorPageState({ url: 'http://127.0.0.1:8765/', title: "This site can't be reached" })).toBe(true);
    expect(isBrowserErrorPageState({ url: 'http://127.0.0.1:8765/', title: 'My App' })).toBe(false);
  });

  it('hides raw chromewebdata from the address bar display', () => {
    expect(formatAddressBarDisplay({ raw: 'chromewebdata', focused: false })).toBe('');
    expect(formatAddressBarDisplay({ raw: 'chrome-error://chromewebdata/', focused: true })).toBe('');
    expect(formatAddressBarDisplay({ raw: 'https://example.com/demo', focused: false })).toBe('example.com');
  });
});

describe('NEO-062 / NEO-078 / NEO-088 / NEO-090: deliverable vs supporting file classification', () => {
  const fileItem = (
    path: string,
    role: TurnArtifactOwnershipItem['role'] = 'deliverable',
  ): TurnArtifactOwnershipItem => ({
    kind: 'file',
    label: path.split('/').pop() || path,
    ownerKind: 'tool',
    ownerLabel: 'Write',
    role,
    path,
  });

  it('separates source docs, outlines, process subdir files, material files, scripts, and numbered frame sequences from primary deliverables', () => {
    const { primary, supporting } = classifyDeliverableItems([
      fileItem('/work/source-internal-proposal.md'),
      fileItem('/work/outline.md'),
      fileItem('/work/internal.pptx'),
      fileItem('/work/inspect/internal.pdf'),
      fileItem('/work/tmp/scratch.html'),
      fileItem('/work/build_public.py'),
      fileItem('/work/frame_01.png'),
      fileItem('/work/frame_001.png'),
      fileItem('/work/reference-notes.pdf', 'material'),
      fileItem('/work/bakery.mp4'),
    ], { workingDirectory: '/work' });
    expect(primary.map((i) => i.label)).toEqual(['internal.pptx', 'bakery.mp4']);
    expect(supporting.map((i) => i.label)).toEqual([
      'source-internal-proposal.md',
      'outline.md',
      'internal.pdf',
      'scratch.html',
      'build_public.py',
      'frame_01.png',
      'frame_001.png',
      'reference-notes.pdf',
    ]);
  });

  it('keeps deliverables in /private/tmp/project workspace root and normal root filenames like preview.png in primary', () => {
    const withWorkDir = classifyDeliverableItems([
      fileItem('/private/tmp/project/game.html'),
      fileItem('/private/tmp/project/preview.png'),
      fileItem('/private/tmp/project/frames/frame_001.png'),
    ], { workingDirectory: '/private/tmp/project' });
    expect(withWorkDir.primary.map((i) => i.label)).toEqual(['game.html', 'preview.png']);
    expect(withWorkDir.supporting.map((i) => i.label)).toEqual(['frame_001.png']);

    const withSymlinkWorkDir = classifyDeliverableItems([
      fileItem('/private/tmp/project/game.html'),
      fileItem('/private/tmp/project/preview.png'),
    ], { workingDirectory: '/tmp/project' });
    expect(withSymlinkWorkDir.primary.map((i) => i.label)).toEqual(['game.html', 'preview.png']);
    expect(withSymlinkWorkDir.supporting).toHaveLength(0);

    const withoutWorkDir = classifyDeliverableItems([
      fileItem('/private/tmp/project/game.html'),
      fileItem('preview.png'),
    ]);
    expect(withoutWorkDir.primary.map((i) => i.label)).toEqual(['game.html', 'preview.png']);
    expect(withoutWorkDir.supporting).toHaveLength(0);
  });

  it('keeps both deck.pptx and deck.pdf in primary when marked deliverable or requested by user', () => {
    const hostMarked = classifyDeliverableItems([
      fileItem('/work/deck.pptx', 'deliverable'),
      fileItem('/work/deck.pdf', 'deliverable'),
    ], { workingDirectory: '/work' });
    expect(hostMarked.primary.map((i) => i.label)).toEqual(['deck.pptx', 'deck.pdf']);
    expect(hostMarked.supporting).toHaveLength(0);

    const userRequestedBoth = classifyDeliverableItems([
      fileItem('/work/deck.pptx', 'deliverable'),
      fileItem('/work/deck.pdf', 'deliverable'),
    ], {
      workingDirectory: '/work',
      userPrompt: '请同时生成 deck.pptx 和 deck.pdf 两份交付文件',
    });
    expect(userRequestedBoth.primary.map((i) => i.label)).toEqual(['deck.pptx', 'deck.pdf']);
    expect(userRequestedBoth.supporting).toHaveLength(0);

    const explicitScript = classifyDeliverableItems([
      fileItem('/work/build_public.py', 'deliverable'),
    ], {
      workingDirectory: '/work',
      userPrompt: '请帮我写一个 build_public.py 脚本',
    });
    expect(explicitScript.primary.map((i) => i.label)).toEqual(['build_public.py']);
  });

  it('keeps sole outline/doc deliverable on a successful turn when no other creative output exists', () => {
    const { primary, supporting } = classifyDeliverableItems([
      fileItem('/work/outline.md'),
    ], { turnFailed: false, workingDirectory: '/work' });
    expect(primary.map((i) => i.label)).toEqual(['outline.md']);
    expect(supporting).toHaveLength(0);
  });
});

describe('NEO-071 / NEO-070 / NEO-084: approval card humanization', () => {
  it('translates task_update in_progress and numeric taskId using session todos (NEO-071)', () => {
    const req: PermissionRequest = {
      id: 'perm-task-2',
      tool: 'task_update',
      type: 'file_write',
      details: {
        preview: {
          type: 'generic',
          summary: 'task_update',
          diff: '详情: in_progress\n详情: 2',
        },
      },
    };
    const todos = [
      { content: '核对并计算四个月工作坊数据', status: 'completed' as const, activeForm: '' },
      { content: '制作两页可编辑中文简报', status: 'pending' as const, activeForm: '' },
    ];
    const desc = describeSessionTaskApproval(req, zh, { todos });
    expect(desc.title).toBe('更新任务进度');
    expect(desc.question).toContain('制作两页可编辑中文简报');
    expect(desc.question).toContain('进行中');

    const rows = sessionTaskDetailRows(req, zh, { todos });
    expect(rows).toEqual([
      { label: '任务事项', value: '第 2 项任务 · 制作两页可编辑中文简报' },
      { label: '目标状态', value: '进行中' },
    ]);
  });

  it('uses read-only network probe consequence for loopback/private-host flags (NEO-070)', () => {
    const req: PermissionRequest = {
      id: 'perm-curl-1',
      tool: 'Bash',
      type: 'command',
      dangerLevel: 'normal',
      details: {
        command: 'curl -I http://127.0.0.1:8765/',
        commandRiskLevel: 'high',
        commandSecurityFlags: ['egress_private_host', 'egress_loopback_readonly'],
      },
    };
    const consequence = permissionConsequence(req, zh, 'zh');
    expect(consequence).toBe(zh.decisionCard.permission.consequenceLocalNetworkProbe);
    expect(consequence).not.toContain('可能覆盖本机系统');
  });

  it('avoids blank dedicatedBrowserCard when browser target is null and action is unknown (NEO-084)', () => {
    const req: PermissionRequest = {
      id: 'perm-browser-1',
      tool: 'Browser',
      type: 'command',
      details: {
        action: 'screenshot',
        browserSessionGrant: { target: null, previousOrigins: [] },
      },
    };
    const desc = describeApproval(req, zh, 'zh');
    expect(desc.dedicatedBrowserCard).toBe(false);
    expect(desc.kind).toBe('web_action');
  });
});

describe('NEO-042 & NEO-087: search filtering and defensive user bubble filtering', () => {
  it('filters internal tool prompts and background dispatch snippets from sidebar search hits', () => {
    const groups = buildSidebarMessageSearchHitGroups([
      {
        sessionId: 's1',
        messageId: 'm1',
        role: 'tool',
        snippet: 'IMPORTANT: You MUST use the Read tool before writing',
        timestamp: 1000,
        matchCount: 1,
        relevance: 10,
      },
      {
        sessionId: 's1',
        messageId: 'm2',
        role: 'assistant',
        snippet: '已经为你生成最终的海报和活动页。',
        timestamp: 2000,
        matchCount: 1,
        relevance: 8,
      },
    ]);
    expect(groups.s1?.hits).toHaveLength(1);
    expect(groups.s1?.bestHit.messageId).toBe('m2');
    expect(isInternalSearchResultItem({
      sessionId: 's1',
      role: 'user',
      snippet: '<system-reminder>internal</system-reminder>',
      timestamp: 1000,
      matchCount: 1,
      relevance: 1,
    })).toBe(true);
  });

  it('suppresses only trusted internal provenance or protocol envelopes while preserving legitimate technical user questions (NEO-087)', () => {
    // Trusted metadata provenance
    expect(isInternalBackgroundDispatchPrompt('内部派发内容', {
      relayedInput: { source: 'delegated-task', taskId: 'bg-1' },
    })).toBe(true);
    expect(isInternalBackgroundDispatchPrompt('后台唤醒内容', {
      relayedInput: { source: 'background-wake', taskId: 'bg-1' },
    })).toBe(true);
    expect(isInternalBackgroundDispatchPrompt('任意文本', undefined, { isMeta: true })).toBe(true);
    expect(isInternalBackgroundDispatchPrompt('任意文本', undefined, { turnSource: 'delegation' })).toBe(true);
    expect(isInternalBackgroundDispatchPrompt('普通用户问题', undefined, { turnSource: 'user' })).toBe(false);

    // System-exclusive structured protocol wrapper tags (leading protocol blocks only)
    expect(isInternalBackgroundDispatchPrompt('<background_task_hidden_wake>\n任务完成\n</background_task_hidden_wake>')).toBe(true);
    expect(isInternalBackgroundDispatchPrompt('<delegated_task_prompt>\n执行步骤\n</delegated_task_prompt>')).toBe(true);
    expect(isInternalBackgroundDispatchPrompt('<drafted_task_plan>\n步骤1\n</drafted_task_plan>')).toBe(true);
    expect(isInternalBackgroundDispatchPrompt('<original_user_request context_only="true">\n原始需求\n</original_user_request>')).toBe(true);
    expect(isInternalBackgroundDispatchPrompt('<failed-run-continuation-context>\n恢复上下文\n</failed-run-continuation-context>')).toBe(true);
    expect(isInternalBackgroundDispatchPrompt('This task covers only the objective in <drafted_task_plan>; that plan defines the boundary of this task.\n<drafted_task_plan>\n步骤1\n</drafted_task_plan>')).toBe(true);

    // Legitimate user technical questions — including mentioning protocol tag names — MUST NEVER be hidden
    const playwrightQuestion = '请介绍 Playwright 的 recordVideo 用法。';
    const protocolTagQuestion = '请问 <background_task_hidden_wake> 标签是干嘛的？';
    const protocolTagPairedQuestion = '请问 <background_task_hidden_wake>示例</background_task_hidden_wake> 标签有什么用？';
    const leadingTagSingleLineQuestion = '<background_task_hidden_wake> 是什么意思？';
    const longTechnicalQuestion = '请帮我排查 demo-source.txt 的 SHA-256 校验脚本，说明 Playwright 的 recordVideo、ffprobe 与 python-pptx 的组合用法，并给出 window.__INTERACTIVE_TEST__.runSmokeTest() 的调试建议。验证要求：不要修改工作目录之外的用户文件。'.repeat(4);
    expect(isInternalBackgroundDispatchPrompt(playwrightQuestion)).toBe(false);
    expect(isInternalBackgroundDispatchPrompt(protocolTagQuestion)).toBe(false);
    expect(isInternalBackgroundDispatchPrompt(protocolTagPairedQuestion)).toBe(false);
    expect(isInternalBackgroundDispatchPrompt(leadingTagSingleLineQuestion)).toBe(false);
    expect(isInternalBackgroundDispatchPrompt(longTechnicalQuestion)).toBe(false);
    expect(isInternalBackgroundDispatchPrompt('请帮我做一个海洋主题的离线小游戏和两页规则介绍')).toBe(false);

    const projection = projectTurns([
      { id: 'u1', role: 'user', content: playwrightQuestion, timestamp: 1000 },
      {
        id: 'u-relayed',
        role: 'user',
        content: '后台执行说明',
        timestamp: 1500,
        metadata: { relayedInput: { source: 'delegated-task', taskId: 'bg-1' } },
      },
      {
        id: 'u-protocol',
        role: 'user',
        content: '<original_user_request context_only="true">请介绍 Playwright</original_user_request>\n<drafted_task_plan>内部计划</drafted_task_plan>',
        timestamp: 1800,
        metadata: { telemetryRecovered: true },
      },
      { id: 'a1', role: 'assistant', content: 'Playwright 可以在 newContext 中传入 recordVideo 选项。', timestamp: 2000 },
      { id: 'u2', role: 'user', content: protocolTagQuestion, timestamp: 3000 },
      { id: 'a2', role: 'assistant', content: '那是后台任务唤醒用的内部协议标记。', timestamp: 3500 },
    ], 'session-mix-06', false);

    expect(projection.turns).toHaveLength(2);
    expect(projection.turns.flatMap((t) => t.nodes.filter((n) => n.type === 'user')).map((n) => n.content)).toEqual([
      playwrightQuestion,
      protocolTagQuestion,
    ]);
  });

  it('hides persisted R3 MIX-06 legacy telemetryRecovered delegated prompt while preserving 159-char real user message and legitimate recovered user messages (R2-I3)', () => {
    const realUserPrompt159 =
      '给海洋科普日做一套原创「珊瑚快递」试玩包。离线 reef.html 可左右移动潜水艇接包裹，15 秒内接 3 个获胜，可重开。用实际试玩画面录一段 8 秒 H.264 无声视频 demo.mp4，展示移动和得分。再交两页可编辑的中文 rules.pptx，介绍操作、时限和胜负。请保留录制来源说明，录不了就明确告诉我。';
    const delegatedBody = [
      '完成原创「珊瑚快递」海洋科普日试玩包，并自行验证。交付物必须为：',
      '1) reef.html：单文件、离线可打开、无需服务器或外部资源。包含 window.__INTERACTIVE_META__ 和 window.__INTERACTIVE_TEST__，提供 start()、reset()、snapshot()、step()、runSmokeTest() 五个方法。',
      '2) demo.mp4：用 Playwright 的 recordVideo 录制真实浏览器操作，再用 ffmpeg 转码为 H.264 MP4。',
      '3) demo-source.txt：保留录制来源说明。',
      '4) rules.pptx：恰好 2 页，中文，可用 python-pptx 生成。',
      '验证要求：运行 window.__INTERACTIVE_TEST__.runSmokeTest() 并确认 passed=true；用 ffprobe 验证 demo.mp4；用 python-pptx 重新读取 rules.pptx。完成后用中文简要汇报每个交付物路径、验证结果、以及任何未完成项。不要修改工作目录之外的用户文件。',
    ].join('\n');
    const delegatedFullPrompt = `请在 /Users/tester/Downloads/neo-creative-1222/r2/r3/work/MIX-06 ${delegatedBody}`;
    const telemetryScrubbedPrompt = `请在 ~/Downloads/neo-creative-1222/r2/r3/work/MIX-06 ${delegatedBody}`;

    // Full R3 MIX-06 session shape (real user + assistant delegate_task + is_meta=1 + persisted telemetry-user-*)
    const fullSessionProjection = projectTurns([
      { id: '71766638-0009-44c0-a218-3824a896f904', role: 'user', content: realUserPrompt159, timestamp: 1_797_930_155_145 },
      {
        id: 'd0b2f332-2f64-4674-ac89-5118d3f8655a',
        role: 'assistant',
        content: '我把这件事交给后台任务去做，完成后告诉你结果。',
        timestamp: 1_797_930_205_908,
        toolCalls: [{
          id: 'call_01a29cfd9f117d0299098d76',
          name: 'delegate_task',
          arguments: { prompt: delegatedFullPrompt },
        }],
      },
      {
        id: 'adcd8c42-c49e-4770-acaa-e01979f28c62',
        role: 'user',
        isMeta: true,
        content: delegatedFullPrompt,
        timestamp: 1_797_930_211_175,
        metadata: { relayedInput: { source: 'delegated-task', taskId: 'session-work-1797930211164-iu3unl' } },
      },
      {
        id: 'telemetry-user-ff8d21e1-1ce4-4e2e-bc1a-cc1bc7eb3054',
        role: 'user',
        isMeta: false,
        content: telemetryScrubbedPrompt,
        timestamp: 1_797_930_281_662,
        metadata: { telemetryRecovered: true },
      },
    ], 'session_1797930146664_c0b62b45', false);

    const fullUserNodes = fullSessionProjection.turns.flatMap((t) => t.nodes.filter((n) => n.type === 'user'));
    expect(fullUserNodes.map((n) => n.content.length)).toEqual([realUserPrompt159.length]);
    expect(fullUserNodes[0]?.content).toBe(realUserPrompt159);

    // Standalone projection (even if is_meta=1 and assistant delegate_task rows are omitted)
    const standaloneProjection = projectTurns([
      { id: '71766638-0009-44c0-a218-3824a896f904', role: 'user', content: realUserPrompt159, timestamp: 1_797_930_155_145 },
      {
        id: 'telemetry-user-ff8d21e1-1ce4-4e2e-bc1a-cc1bc7eb3054',
        role: 'user',
        content: telemetryScrubbedPrompt,
        timestamp: 1_797_930_281_662,
        metadata: { telemetryRecovered: true },
      },
      {
        id: 'telemetry-user-real-followup',
        role: 'user',
        content: '请介绍 Playwright 的 recordVideo 用法。',
        timestamp: 1_797_930_399_000,
        metadata: { telemetryRecovered: true },
      },
    ], 'session_1797930146664_c0b62b45', false);

    const standaloneUserNodes = standaloneProjection.turns.flatMap((t) => t.nodes.filter((n) => n.type === 'user'));
    expect(standaloneUserNodes.map((n) => n.content)).toEqual([
      realUserPrompt159,
      '请介绍 Playwright 的 recordVideo 用法。',
    ]);
  });
});

describe('NEO-082 / NEO-045 / NEO-052: markdown empty list cleanup, background receipt dedup, and settled run header', () => {
  it('strips dangling trailing empty list item like "3." while keeping valid half-open intervals', () => {
    expect(repairMarkdown('1. 新建游戏。\n2. 加入键盘控制。\n3.')).toBe('1. 新建游戏。\n2. 加入键盘控制。');
    expect(repairMarkdown('时间区间 [1,4) 为开场段')).toBe('时间区间 [1,4) 为开场段');
  });

  it('suppresses stale handoff promise and duplicate failure text after a failed delegation card (NEO-045)', () => {
    const failureText = '这个后台任务只做完了一部分：已生成替换后的文件，但最终校验步骤被拒绝执行。补上缺少的内容后，可以让我接着做。';
    const turn: TraceTurn = {
      turnNumber: 1,
      turnId: 'turn-1',
      status: 'completed',
      startTime: 1000,
      endTime: 5000,
      nodes: [
        { id: 'u1', type: 'user', content: '替换地点', timestamp: 1000 },
        {
          id: 'tc1',
          messageId: 'm1',
          type: 'tool_call',
          content: '',
          timestamp: 1500,
          toolCall: {
            id: 'call-1',
            name: 'delegate_task',
            args: { title: '替换夜跑提案地点并另存' },
            success: true,
            result: 'dispatched',
            metadata: { sessionTask: { tasks: [{ taskId: 'bg-1' }] } },
          },
        },
        { id: 'a-stale', messageId: 'm1', type: 'assistant_text', content: '后台替换任务已开始，完成后会汇报文件生成和校验结果。', timestamp: 1600 },
        { id: 'a-dup', messageId: 'm2', type: 'assistant_text', content: failureText, timestamp: 4000 },
        { id: 'a-final', messageId: 'm3', type: 'assistant_text', content: '任务未完成：已生成 venue.pptx，但最终校验未通过。', timestamp: 5000 },
      ],
    };
    const projection: TraceProjection = { sessionId: 's1', turns: [turn], activeTurnIndex: -1 };
    const tasks: Task[] = [{
      id: 'bg-1',
      sessionId: 's1',
      source: 'command_center',
      title: '替换夜跑提案地点并另存',
      status: 'failed',
      summary: failureText,
      outputRefs: [],
      events: [],
      createdAt: 1500,
      updatedAt: 4000,
    }];
    const result = projectBackgroundReceipts(projection, tasks, [], zh);
    const texts = result.turns[0].nodes.filter((n) => n.type === 'assistant_text').map((n) => n.content);
    expect(texts).toEqual(['任务未完成：已生成 venue.pptx，但最终校验未通过。']);
  });

  it('settles OverviewRunHeader out of running when primaryFailed and runtime is idle even without endedAt (NEO-028 / NEO-052)', () => {
    const model = buildOverviewRunHeaderModel({
      run: {
        identity: { sessionId: 's1', turnId: 'turn-1', runId: 'run-1', streamRunId: 'stream-1', status: 'running' },
        title: '制作提案',
        phase: '正在执行',
        status: 'running',
        startedAt: 1000,
        delegatedPending: true,
      },
      primaryFailed: true,
      backgroundChildren: 0,
      runtimeSettledIdle: true,
      now: 900_000,
    });
    expect(model?.live).toBe(false);
    expect(model?.tone).toBe('error');
  });
});
