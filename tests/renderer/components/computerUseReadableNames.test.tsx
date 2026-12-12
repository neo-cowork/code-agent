// @vitest-environment jsdom
// N-FIX-CU-PANEL-INTERNAL-NAMES-LEAK：电脑操作的执行面板、步骤行与截图卡上屏的是人话名，
// 不漏 Surface / list_roots / execute_goal / unknown / computer_use- 这类内部名。
// 数据两种来源都测：① 线上同形（用生产投影函数现场生成的事件 / 工具参数）；
// ② 存量（N-JEV-CU-STEP-FOCUS A4/A5/A6 落库的事件与工具结果原样摘录，路径换成中性目录）。
import React from 'react';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolCall } from '../../../src/shared/contract';
import type {
  SurfaceEvidenceCardV1,
  SurfaceExecutionEventV1,
} from '../../../src/shared/contract/surfaceExecution';
import type { TraceTurn } from '../../../src/shared/contract/trace';
import { projectLegacyBrowserComputerResultToSurfaceEventV1 } from '../../../src/shared/utils/surfaceExecutionProjection';
import { SurfaceExecutionConversationPanel } from '../../../src/renderer/components/features/surfaceExecution/SurfaceExecutionConversationPanel';
import { ToolCallDisplay } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay';
import { ToolDetails } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/ToolDetails';
import { FileArtifactCard } from '../../../src/renderer/components/features/chat/MessageBubble/FileArtifactCard';
import { AttachmentDisplay } from '../../../src/renderer/components/features/chat/MessageBubble/AttachmentPreview';
import { MediaAssetLightbox } from '../../../src/renderer/components/features/chat/MessageBubble/MediaAssetControls';
import { FileResultDisplay } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/ToolResultMediaDisplays';
import { PreviewPanel } from '../../../src/renderer/components/PreviewPanel';
import { WorkbenchTabs } from '../../../src/renderer/components/WorkbenchTabs';
import { ArtifactThumbStrip } from '../../../src/renderer/components/TaskPanel/OutputArtifactRows';
import { buildArtifactOwnershipItems } from '../../../src/renderer/utils/artifactOwnership';
import { buildSurfaceExecutionProjectionV1 } from '../../../src/renderer/utils/surfaceExecutionProjection';
import { formatPathForDisplay } from '../../../src/renderer/utils/formatPathForDisplay';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';
import { surfaceSession } from './surfaceExecution/fixtures';

type Lang = 'zh' | 'en';

const CONVERSATION_ID = 'conversation-cu-names';

// 屏幕上不许出现的内部名与英文内部状态（大小写敏感地按词匹配，避免误伤 action / Screenshot 这类正常词）。
const INTERNAL_TERMS: readonly RegExp[] = [
  /\bSurface\b/,
  /list_roots/,
  /execute_goal/,
  /\bunknown\b/,
  /\bact\b/,
  /computer_use/,
  /browser_action/,
  /\bproof\b/,
  /Computer action: /,
  /电脑动作: /,
  /\bObserved\b/,
  /ownership/,
  /Action delivery|Evidence redaction/,
  /observe the target before claiming the outcome|no outcome expectation was requested/,
];

function expectNoInternalNames(text: string | null | undefined): void {
  const value = text ?? '';
  for (const term of INTERNAL_TERMS) expect(value, `rendered text leaks ${term}`).not.toMatch(term);
}

// 步骤行里的动作预览行（BrowserComputerActionPreviewLine）：「操作 / Action」标签 + 动作名 + 目标 + 风险。
function actionPreviewLine(container: HTMLElement, lang: Lang): HTMLElement {
  const actionLabel = (lang === 'en' ? en : zh).toolDisplay.action;
  const line = Array.from(container.querySelectorAll<HTMLElement>('div')).find((element) => (
    element.firstElementChild?.textContent === actionLabel && element.children.length >= 3
  ));
  if (!line) throw new Error('action preview line is not rendered');
  return line;
}

function clock(timestamp: number, lang: Lang): string {
  return new Intl.DateTimeFormat(lang === 'en' ? 'en-US' : 'zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(new Date(timestamp));
}

const COPY = {
  zh: {
    heading: '电脑操作',
    listRoots: '查看可操作的窗口',
    generic: '电脑操作',
    done: '查看可操作的窗口 · 已执行',
    unsupported: '电脑操作 · 暂不支持',
    executeGoalDone: '在应用里逐步完成任务 · 已执行',
    ended: '本次操作已结束，控制权已交还给你',
    ending: '正在结束本次操作并交还控制权',
    observed: '查看了 Calculator 窗口',
    lockReleased: '输入控制此前已交还',
    evidenceMissing: '没有采集到可用的证据；确认结果前需要先查看目标。',
    evidenceAnalyzed: '已查看证据；这一步没有设定预期结果。',
    delivery: '动作送达',
    output: '产物 1',
    screenshot: '屏幕截图',
  },
  en: {
    heading: 'Computer use',
    listRoots: 'Find windows Neo can use',
    generic: 'Computer action',
    done: 'Find windows Neo can use · done',
    unsupported: 'Computer action · not supported',
    executeGoalDone: 'Work through the task in the app · done',
    ended: 'Session ended and control was handed back to you',
    ending: 'Ending the session and handing control back',
    observed: 'Looked at the Calculator window',
    lockReleased: 'Input control was already handed back',
    evidenceMissing: 'No usable evidence was captured; look at the target before confirming the outcome.',
    evidenceAnalyzed: 'Evidence reviewed; this step had no expected outcome to check.',
    delivery: 'Action reached the target',
    output: 'Output 1',
    screenshot: 'Screenshot',
  },
} as const;

// ---------------------------------------------------------------------------
// 存量数据：N-JEV-CU-STEP-FOCUS A6 的 list_roots 结果（compat 投影，落库原样）
// ---------------------------------------------------------------------------
const A6_LIST_ROOTS_CHECKLIST = [
  { id: 'delivery', label: 'Action delivery', status: 'not_checked' as const },
  { id: 'verification', label: 'Expected outcome', status: 'not_checked' as const },
  { id: 'redaction', label: 'Evidence redaction', status: 'passed' as const },
];
const A6_LIST_ROOTS_EVENT: SurfaceExecutionEventV1 = {
  version: 1,
  eventId: 'surface-tool:call_45965ef7999145408180adcd',
  sequence: 1,
  sessionId: 'legacy-surface:call_45965ef7999145408180adcd',
  runId: 'run-85e3301a-65df-4ac9-93b0-3bc4131bcbb8',
  turnId: 'b6edcbc5-3a24-4276-98a0-78120e4cd964',
  agentId: 'default',
  surface: 'computer',
  phase: 'observe',
  status: 'succeeded',
  userSummary: '电脑操作 list_roots 已执行',
  operation: { action: 'list_roots', risk: 'read', approvalScope: 'tool_executor_read_only' },
  observation: { verdict: 'not_requested', findings: [] },
  evidenceRefs: ['surface-proof:d4fc033b5ad99508a91d'],
  artifactRefs: [],
  availableControls: ['end_session'],
  startedAt: 1795914690949,
  completedAt: 1795914690959,
  evidence: [{
    version: 1,
    evidenceId: 'surface-proof:d4fc033b5ad99508a91d',
    kind: 'ax',
    source: 'computer',
    title: 'Computer list_roots proof',
    summary: 'No usable evidence was captured; observe the target before claiming the outcome.',
    capturedAt: 1795914690959,
    redactionStatus: 'clean',
    inspection: {
      captureState: 'unavailable',
      analysisState: 'not_requested',
      verificationState: 'not_requested',
      supportsStepIds: ['call_45965ef7999145408180adcd'],
      checklist: A6_LIST_ROOTS_CHECKLIST,
    },
  }],
};

function compatProjection(toolCallId: string, events: SurfaceExecutionEventV1[]) {
  return buildSurfaceExecutionProjectionV1({
    conversationId: CONVERSATION_ID,
    compatibility: [{
      conversationId: CONVERSATION_ID,
      toolResults: [{
        toolCallId,
        success: true,
        output: '{"version":1,"operation":"list_roots","roots":[]}',
        metadata: {
          surfaceExecutionEventV1: events.at(-1),
          surfaceExecutionEventsV1: events,
          surfaceProjectionMode: 'compatibility',
          conversationId: CONVERSATION_ID,
        },
      }],
    }],
  });
}

// ---------------------------------------------------------------------------
// 存量数据：A4 的原生 Calculator 会话（观察 → 结束清理），事件与证据卡原样摘录
// ---------------------------------------------------------------------------
const CALCULATOR_TARGET = {
  kind: 'computer' as const,
  deviceId: 'local',
  appName: 'Calculator',
  pid: 611,
  windowRef: 'cua-window:6bb543da83b6132eef2bdb7d',
  windowRevision: 'd7ff9adbc0ecc48f9c174fbc68bc82e4',
  title: 'Calculator',
};

function a4Event(overrides: Partial<SurfaceExecutionEventV1> & Pick<SurfaceExecutionEventV1, 'eventId' | 'sequence'>): SurfaceExecutionEventV1 {
  return {
    version: 1,
    sessionId: 'surface-a4',
    conversationId: CONVERSATION_ID,
    runId: 'run-a4',
    agentId: 'agent-a4',
    surface: 'computer',
    provider: 'cua-driver',
    sessionState: 'running',
    phase: 'observe',
    status: 'succeeded',
    userSummary: '',
    evidenceRefs: [],
    artifactRefs: [],
    availableControls: [],
    startedAt: 1795914377162,
    ...overrides,
  };
}

const A4_EVENTS: SurfaceExecutionEventV1[] = [
  a4Event({
    eventId: 'surface_event_e106cc75-8db5-4fa0-a415-3bb305ea1fa2',
    sequence: 1,
    userSummary: 'Observed Calculator window',
    target: CALCULATOR_TARGET,
    observation: { verdict: 'inconclusive', findings: [] },
    evidenceRefs: ['shot_7e1bf94a6bf381ff2b446179'],
    availableControls: ['pause', 'takeover', 'stop', 'end_session'],
    completedAt: 1795914377161,
  }),
  a4Event({
    eventId: 'surface_event_60bc5c81-1e83-4970-92cf-669a885a6164',
    sequence: 3,
    phase: 'cleanup',
    status: 'running',
    userSummary: 'Ending Surface session and releasing control',
    target: CALCULATOR_TARGET,
    availableControls: ['stop'],
    startedAt: 1795914477837,
  }),
  a4Event({
    eventId: 'surface_event_57c4613b-8110-4658-92c0-cf1201d61540',
    sequence: 4,
    phase: 'cleanup',
    status: 'succeeded',
    sessionState: 'completed',
    userSummary: 'Computer input ownership was already released',
    operation: { action: 'computer_input_lock_release', risk: 'input', approvalScope: 'surface-session' },
    observation: { verdict: 'pass', findings: [] },
    startedAt: 1795914477854,
    completedAt: 1795914477854,
  }),
  a4Event({
    eventId: 'surface_event_c2838da0-1158-409e-be33-db5a2f70a91e',
    sequence: 5,
    phase: 'cleanup',
    status: 'succeeded',
    sessionState: 'completed',
    userSummary: 'Surface session ended and control was released',
    target: CALCULATOR_TARGET,
    startedAt: 1795914477856,
    completedAt: 1795914477856,
  }),
];

const A4_OBSERVE_PROOF: SurfaceEvidenceCardV1 = {
  version: 1,
  evidenceId: 'surface-proof:a4-observe',
  kind: 'screenshot',
  source: 'computer',
  title: 'Computer observe proof',
  summary: 'Evidence inspected; no outcome expectation was requested.',
  capturedAt: 1795914377161,
  captureContext: { target: CALCULATOR_TARGET },
  redactionStatus: 'redacted',
  inspection: {
    captureState: 'captured',
    analysisState: 'analyzed',
    verificationState: 'not_requested',
    inspectedBy: { kind: 'service', id: 'surface-proof-computer', method: 'ax' },
    inspectedAt: 1795914377161,
    supportsStepIds: ['call_a51534171f664380ac41340f'],
    checklist: A6_LIST_ROOTS_CHECKLIST,
  },
};

function a4StoredSession() {
  const session = surfaceSession({
    id: 'a4',
    conversationId: CONVERSATION_ID,
    title: 'Calculator',
    surface: 'computer',
    provider: 'cua-driver',
    state: 'running',
    source: 'persisted',
    writable: false,
    events: A4_EVENTS.map((event) => ({ ...event, sessionId: 'surface-a4', runId: 'run-a4', agentId: 'agent-a4' })),
    evidence: [A4_OBSERVE_PROOF],
    outputs: [{ ref: 'surface-output://ed2932a1-1748-4321-9584-a14be3f25115', kind: 'artifact', label: 'Output 1' }],
  });
  // 落库会话回读后只剩「从检查点续跑」（host normalizePersistedSnapshot 同口径）。
  return { ...session, availableControls: ['continue' as const] };
}

// ---------------------------------------------------------------------------
// 步骤行：A5 的三个 computer_use 调用（参数原样摘录）
// ---------------------------------------------------------------------------
const A5_LIST_ROOTS: ToolCall = {
  id: 'call_4e56924e6fb04d14a4a411fb',
  name: 'computer_use',
  arguments: { operation: 'list_roots' },
  result: { toolCallId: 'call_4e56924e6fb04d14a4a411fb', success: true, output: '{"version":1,"operation":"list_roots","roots":[]}' },
};
const A5_ACT_CANCELLED: ToolCall = {
  id: 'call_89370c059cb44aa4959a4b7b',
  name: 'computer_use',
  arguments: {
    operation: 'act',
    expect: { kind: 'text_present', text: '1' },
    mutation: { kind: 'click', elementRef: 'e14' },
    stateId: 'cua_bf3b8204-3803-422a-9ff9-55e97197b8ce',
    targetApp: 'Calculator',
  },
  result: {
    toolCallId: 'call_89370c059cb44aa4959a4b7b',
    success: false,
    error: '[no result: this tool call was cancelled before a result was recorded; do not assume it ran or succeeded]',
    duration: 0,
  },
};
const UNRECOGNIZED_ACTION: ToolCall = {
  id: 'call-unrecognized',
  name: 'computer_use',
  arguments: { action: 'teleport_window', targetApp: 'Calculator' },
  result: { toolCallId: 'call-unrecognized', success: true, output: 'ok' },
};
const MISSING_ACTION: ToolCall = {
  id: 'call-missing',
  name: 'computer_use',
  arguments: { targetApp: 'Calculator' },
  result: { toolCallId: 'call-missing', success: true, output: 'ok' },
};
// host 按 `action ?? operation` 取动作：给了空白 action 就不再借 operation 的名字。
const BLANK_ACTION: ToolCall = {
  id: 'call-blank',
  name: 'computer_use',
  arguments: { action: ' ', operation: 'list_roots', targetApp: 'Calculator' },
  result: { toolCallId: 'call-blank', success: true, output: 'ok' },
};

// ---------------------------------------------------------------------------
// 截图卡：A5 observe 结果自动保存的截图（文件名原样，目录换成中性路径）
// ---------------------------------------------------------------------------
const SCREENSHOT_STAMP = 1795914667701;
const SCREENSHOT_NAME = `computer_use-${SCREENSHOT_STAMP}.png`;
const SCREENSHOT_PATH = `/neo-dev/.code-agent/artifacts/images/${SCREENSHOT_NAME}`;

function screenshotTurn(name: string, path: string): TraceTurn {
  return {
    turnNumber: 1,
    turnId: 'turn-a5',
    status: 'completed',
    startTime: 1,
    endTime: 2,
    nodes: [{
      id: 'call_2bd840519e4248648b5d3b0d',
      type: 'tool_call',
      content: '',
      timestamp: 1,
      toolCall: {
        id: 'call_2bd840519e4248648b5d3b0d',
        name: 'computer_use',
        args: { operation: 'observe', targetApp: 'Calculator', target: { pid: 611, windowId: 38 } },
        result: '{"version":1,"operation":"observe"}',
        success: true,
        metadata: {
          artifacts: [{
            artifactId: 'artifact_c74f70b3da8cd808',
            kind: 'image',
            sourceTool: 'computer_use',
            createdAt: '2026-11-29T01:11:07.702Z',
            name,
            path,
            mimeType: 'image/png',
            sizeBytes: 25723,
            metadata: { autoPersisted: true, sourceMetadataKey: 'imageBase64', sourceBase64Length: 34322 },
          }],
          imagePath: path,
          outputPath: path,
        },
      },
    }],
  } satisfies TraceTurn;
}

afterEach(() => {
  cleanup();
  useAppStore.setState({ language: 'zh' });
});

describe.each(['zh', 'en'] as const)('computer use step rows read as plain actions (%s)', (lang) => {
  beforeEach(() => useAppStore.setState({ language: lang }));

  it('names list_roots "Find windows Neo can use" from the operation argument', () => {
    const { container } = render(<ToolCallDisplay toolCall={A5_LIST_ROOTS} index={0} total={1} />);
    expect(actionPreviewLine(container, lang).children[1]?.textContent).toBe(COPY[lang].listRoots);
    expectNoInternalNames(container.textContent);
  });

  it('uses the generic label for the A5 act call that has no action argument', () => {
    const { container } = render(<ToolCallDisplay toolCall={A5_ACT_CANCELLED} index={0} total={1} />);
    const line = actionPreviewLine(container, lang);
    expect(line.children[1]?.textContent).toBe(COPY[lang].generic);
    expect(line.textContent).toContain('Calculator');
    expectNoInternalNames(container.textContent);
  });

  it.each([
    ['unrecognized', UNRECOGNIZED_ACTION],
    ['missing', MISSING_ACTION],
    ['blank', BLANK_ACTION],
  ] as const)('falls back to the generic label for a %s action', (_kind, toolCall) => {
    const { container } = render(<ToolCallDisplay toolCall={toolCall} index={0} total={1} />);
    expect(actionPreviewLine(container, lang).children[1]?.textContent).toBe(COPY[lang].generic);
    expect(container.textContent).not.toContain('teleport_window');
    expectNoInternalNames(container.textContent);
  });
});

describe.each(['zh', 'en'] as const)('computer use execution panel (%s)', (lang) => {
  beforeEach(() => useAppStore.setState({ language: lang }));

  it('stored A6 list_roots compat record: heading, timeline and evidence use readable names', () => {
    const projection = compatProjection('call_45965ef7999145408180adcd', [A6_LIST_ROOTS_EVENT]);
    const { container, getByRole } = render(
      <SurfaceExecutionConversationPanel conversationId={CONVERSATION_ID} projection={projection} now={1795914706000} />,
    );
    const panel = getByRole('region', { name: COPY[lang].heading });
    expect(within(panel).getByRole('heading', { name: COPY[lang].heading })).toBeTruthy();
    const timeline = within(panel).getByTestId('surface-semantic-timeline');
    expect(timeline.textContent).toContain(COPY[lang].done);
    const evidence = within(panel).getByTestId('surface-evidence-card');
    expect(evidence.textContent).toContain(COPY[lang].listRoots);
    expect(evidence.textContent).toContain(COPY[lang].evidenceMissing);
    expect(evidence.textContent).toContain(COPY[lang].delivery);
    expectNoInternalNames(container.textContent);
  });

  it('live-shaped events from the production legacy projection read the same way', () => {
    const base = {
      sequence: 1,
      sessionId: 'legacy-surface:live',
      runId: 'run-live',
      agentId: 'default',
      toolName: 'computer_use' as const,
      startedAt: 1_000,
      completedAt: 2_000,
    };
    const listRoots = projectLegacyBrowserComputerResultToSurfaceEventV1({
      ...base,
      eventId: 'surface-tool:live-1',
      arguments: { operation: 'list_roots' },
      result: { success: true, output: 'ok' },
    });
    const executeGoal = projectLegacyBrowserComputerResultToSurfaceEventV1({
      ...base,
      eventId: 'surface-tool:live-2',
      sequence: 2,
      arguments: { operation: 'execute_goal', task: 'Add 128 and 256' },
      result: { success: true, output: 'ok' },
    });
    const unsupported = projectLegacyBrowserComputerResultToSurfaceEventV1({
      ...base,
      eventId: 'surface-tool:live-3',
      sequence: 3,
      arguments: { operation: 'teleport_window' },
      result: { success: true, output: 'ok' },
    });
    const projection = compatProjection('live-call', [listRoots, executeGoal, unsupported]);
    const { container } = render(
      <SurfaceExecutionConversationPanel conversationId={CONVERSATION_ID} projection={projection} now={10_000} />,
    );
    const text = container.textContent;
    expect(text).toContain(COPY[lang].heading);
    expect(text).toContain(COPY[lang].done);
    expect(text).toContain(COPY[lang].executeGoalDone);
    expect(text).toContain(COPY[lang].unsupported);
    expect(text).not.toContain('teleport_window');
    expectNoInternalNames(text);
  });

  it('action-ID-only labels stay neutral: no guessed click kind, no typed placeholder, delivery status localized', () => {
    const base = {
      sessionId: 'legacy-surface:neutral',
      runId: 'run-neutral',
      agentId: 'default',
      toolName: 'computer_use' as const,
      startedAt: 1_000,
      completedAt: 2_000,
    };
    const click = projectLegacyBrowserComputerResultToSurfaceEventV1({
      ...base,
      eventId: 'surface-tool:neutral-click',
      sequence: 1,
      arguments: { action: 'click', x: 10, y: 20 },
      result: { success: true, output: 'ok' },
    });
    const typed = projectLegacyBrowserComputerResultToSurfaceEventV1({
      ...base,
      eventId: 'surface-tool:neutral-type',
      sequence: 2,
      arguments: { action: 'type', text: 'meeting moved to 3pm' },
      result: { success: true, output: 'ok' },
    });
    // SurfaceOperationCoordinator 的原生动作事件：`${action} ${overall}`。
    const delivered: SurfaceExecutionEventV1 = {
      ...click,
      eventId: 'surface-operation:neutral-act',
      sequence: 3,
      phase: 'act',
      status: 'succeeded',
      userSummary: 'act delivered_unverified',
      operation: { action: 'act', risk: 'desktop_input', approvalScope: 'surface-session' },
    };
    const projection = compatProjection('neutral-call', [click, typed, delivered]);
    const { container } = render(
      <SurfaceExecutionConversationPanel conversationId={CONVERSATION_ID} projection={projection} now={10_000} />,
    );
    const text = container.textContent;
    expect(text).toContain(lang === 'en' ? 'Clicked · done' : '点击 · 已执行');
    expect(text).toContain(lang === 'en' ? 'Typed text · done' : '输入文字 · 已执行');
    expect(text).toContain(lang === 'en'
      ? 'Computer action · delivered, outcome not confirmed'
      : '电脑操作 · 已送达，结果未确认');
    for (const guessed of ['点击坐标', '桌面输入 文本', 'a screen position', 'Typed on the desktop text', 'meeting moved to 3pm', 'delivered_unverified']) {
      expect(text).not.toContain(guessed);
    }
    expectNoInternalNames(text);
  });

  it('observation after a cua input, checkpoint continuation and Relay tab observation read as plain sentences', () => {
    const computer = surfaceSession({
      id: 'cua-live',
      conversationId: CONVERSATION_ID,
      title: 'Calculator',
      surface: 'computer',
      provider: 'cua-driver',
      events: [
        // cuaStatefulComputerUse 在动作送达后记录的后继观察。
        a4Event({
          eventId: 'surface_event_cua-after-input',
          sequence: 1,
          userSummary: 'Observed the Computer target after input',
          target: CALCULATOR_TARGET,
          completedAt: 1795914380000,
        }),
        // surfaceContinuationRuntime：从只读记录续跑后的第一条事件。
        a4Event({
          eventId: 'surface_event_continued',
          sequence: 2,
          phase: 'recover',
          userSummary: 'Continued from a read-only Surface checkpoint; a fresh observation is required.',
          operation: { action: 'continue_from_checkpoint', risk: 'control' },
          completedAt: 1795914390000,
        }),
      ].map((event) => ({ ...event, sessionId: 'surface-cua-live', runId: 'run-cua-live', agentId: 'agent-cua-live' })),
    });
    // 浏览器会话只在需要你处理时展开成完整卡（否则是紧凑条，不列时间线）。
    const relay = surfaceSession({
      id: 'relay-live',
      conversationId: CONVERSATION_ID,
      title: 'Docs',
      surface: 'browser',
      provider: 'relay',
      state: 'waiting_permission',
      events: [{
        ...a4Event({
          eventId: 'surface_event_relay-after-click',
          sequence: 1,
          userSummary: 'Observed the Relay tab after click',
          completedAt: 1795914395000,
        }),
        surface: 'browser' as const,
        provider: 'relay',
        sessionId: 'surface-relay-live',
        runId: 'run-relay-live',
        agentId: 'agent-relay-live',
      }],
    });
    const { container } = render(
      <SurfaceExecutionConversationPanel conversationId={CONVERSATION_ID} sessions={[computer, relay]} now={1795914400000} />,
    );
    const timelines = within(container).getAllByTestId('surface-semantic-timeline').map((timeline) => timeline.textContent ?? '');
    const text = timelines.join('\n');
    expect(text).toContain(lang === 'en' ? 'Looked at the target app after input' : '输入后查看了目标应用');
    expect(text).toContain(lang === 'en'
      ? 'Continued from the read-only record; Neo needs to look at the target again first'
      : '已从只读记录续跑，需要先重新查看目标');
    expect(text).toContain(lang === 'en' ? 'Looked at the browser tab' : '查看了浏览器标签页');
    expect(text).not.toMatch(/Relay tab|checkpoint|fresh observation/);
    expectNoInternalNames(container.textContent);
  });

  it('stored A4 Calculator session: observe line, end-of-session and evidence are localized; app name kept', () => {
    const { container, getByRole } = render(
      <SurfaceExecutionConversationPanel
        conversationId={CONVERSATION_ID}
        sessions={[a4StoredSession()]}
        now={1795914977000}
        onControl={() => undefined}
      />,
    );
    const panel = getByRole('region', { name: COPY[lang].heading });
    const header = within(panel).getByTestId('surface-session-header');
    expect(header.textContent).toContain(COPY[lang].ended);
    expect(header.textContent).toContain('Calculator');
    const timeline = within(panel).getByTestId('surface-semantic-timeline');
    expect(timeline.textContent).toContain(COPY[lang].observed);
    expect(timeline.textContent).toContain(COPY[lang].ending);
    expect(timeline.textContent).toContain(COPY[lang].lockReleased);
    expect(timeline.textContent).toContain(COPY[lang].ended);
    const evidence = within(panel).getByTestId('surface-evidence-card');
    expect(evidence.textContent).toContain(COPY[lang].evidenceAnalyzed);
    expect(within(panel).getByTestId('surface-output-entry').textContent).toContain(COPY[lang].output);
    expectNoInternalNames(container.textContent);
    // 悬停提示 / 读屏名也算上屏文案：续跑按钮的说明不出现 Session 等内部词。
    const hover = Array.from(panel.querySelectorAll('[title], [aria-label]'))
      .flatMap((element) => [element.getAttribute('title'), element.getAttribute('aria-label')])
      .filter(Boolean)
      .join('\n');
    expect(hover).toContain(lang === 'en' ? 'Create a new controlled run' : '以这条只读记录为起点，新建一次受控执行');
    expectNoInternalNames(hover);
    if (lang === 'zh') expect(hover).not.toMatch(/Session/);
  });
});

describe.each(['zh', 'en'] as const)('auto-saved computer screenshots read "Screenshot · time" (%s)', (lang) => {
  beforeEach(() => useAppStore.setState({ language: lang }));
  const label = () => `${COPY[lang].screenshot} · ${clock(SCREENSHOT_STAMP, lang)}`;

  it('attachment card shows the time label while keeping the real file path', () => {
    const items = buildArtifactOwnershipItems(screenshotTurn(SCREENSHOT_NAME, SCREENSHOT_PATH));
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ label: SCREENSHOT_NAME, path: SCREENSHOT_PATH });
    const { container, getByText, getByRole } = render(<FileArtifactCard items={items} />);
    expect(getByText(label())).toBeTruthy();
    const image = getByRole('img', { name: label() });
    expect(decodeURIComponent(image.getAttribute('src') ?? '')).toContain(SCREENSHOT_PATH);
    expect(container.querySelector(`[title="${label()}"]`)).toBeTruthy();
    // 缩略图按钮的悬停提示同样跟随界面语言。
    expect(image.closest('button')?.getAttribute('title'))
      .toBe(lang === 'en' ? 'Open in the preview on the right' : '在右侧预览中查看');
    expectNoInternalNames(container.textContent);
    // 文件身份与路径不变：卡片数据里仍是原文件名与原路径。
    expect(items[0].label).toBe(SCREENSHOT_NAME);
  });

  it('a computer_use- image without a readable time is just "Screenshot"', () => {
    const items = buildArtifactOwnershipItems(
      screenshotTurn('computer_use-notes.png', '/neo-dev/.code-agent/artifacts/images/computer_use-notes.png'),
    );
    const { getByText } = render(<FileArtifactCard items={items} />);
    expect(getByText(COPY[lang].screenshot)).toBeTruthy();
  });

  it('ordinary image artifacts keep their own file name', () => {
    const items = buildArtifactOwnershipItems(screenshotTurn('trip-photo.png', '/neo-dev/photos/trip-photo.png'));
    const { getByText, getByRole } = render(<FileArtifactCard items={items} />);
    expect(getByText('trip-photo.png')).toBeTruthy();
    expect(getByRole('img', { name: 'trip-photo.png' })).toBeTruthy();
  });

  it('expanded tool result card and lightbox use the same label', () => {
    const { container } = render(
      <ToolDetails
        mediaContext={{ sessionId: 'session-a5', turnId: 'turn-a5', messageId: 'assistant-1' }}
        toolCall={{
          id: 'call_2bd840519e4248648b5d3b0d',
          name: 'computer_use',
          arguments: { operation: 'observe', targetApp: 'Calculator' },
          result: {
            toolCallId: 'call_2bd840519e4248648b5d3b0d',
            success: true,
            output: '{"version":1,"operation":"observe"}',
            outputPath: SCREENSHOT_PATH,
            metadata: { imagePath: SCREENSHOT_PATH, outputPath: SCREENSHOT_PATH },
          },
        }}
      />,
    );
    expect(container.textContent).toContain(label());
    expect(container.querySelector(`img[alt="${label()}"]`)).toBeTruthy();
    // 结果卡的来源行与放大按钮提示跟随界面语言（英文界面不出现「工具结果」「放大查看」）。
    expect(container.textContent).toContain(lang === 'en' ? 'Tool result' : '工具结果');
    expect(container.querySelector(`img[alt="${label()}"]`)?.closest('button')?.getAttribute('title'))
      .toBe(lang === 'en' ? 'Enlarge image' : '放大查看');
    if (lang === 'en') expect(container.textContent).not.toContain('工具结果');
    expectNoInternalNames(container.textContent);
    cleanup();

    const lightbox = render(
      <MediaAssetLightbox
        asset={{
          assetId: 'media-a5',
          source: 'artifact',
          role: 'output',
          sources: [{ source: 'artifact', role: 'output', artifactId: 'artifact_c74f70b3da8cd808', label: SCREENSHOT_NAME }],
          kind: 'image',
          state: 'ready',
          path: SCREENSHOT_PATH,
          filename: SCREENSHOT_NAME,
        }}
        onClose={() => {}}
      />,
    );
    const dialog = lightbox.getByRole('dialog', { name: label() });
    expect(decodeURIComponent(within(dialog).getByRole('img', { name: label() }).getAttribute('src') ?? ''))
      .toContain(SCREENSHOT_PATH);
    expectNoInternalNames(dialog.textContent);
  });

  it('shows a localized copy-path tooltip for generated screenshots and copies the exact original path', async () => {
    const readBinaryPaths: string[] = [];
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: { writeText } } }));
    (window as unknown as { domainAPI?: unknown }).domainAPI = {
      invoke: vi.fn(async (_domain: string, action: string, payload?: { filePath?: string }) => {
        if (action === 'readBinary') {
          if (payload?.filePath) readBinaryPaths.push(payload.filePath);
          return { success: true, data: { mimeType: 'image/png', base64: 'iVBORw0KGgo=' } };
        }
        if (action === 'getPublishInfo') {
          return { success: true, data: { publishState: { kind: 'draft' }, publishedVersions: [] } };
        }
        return { success: false, error: { message: 'not mocked in unit test' } };
      }),
    };
    try {
      useAppStore.setState({
        previewTabs: [],
        workbenchTabs: [],
        activeWorkbenchTab: null,
        activePreviewTabId: null,
        language: lang,
      } as never);

      // Click through from the real FileArtifactCard thumbnail to exercise the production openPreview path.
      const items = buildArtifactOwnershipItems(screenshotTurn(SCREENSHOT_NAME, SCREENSHOT_PATH));
      const card = render(<FileArtifactCard items={items} />);
      const thumbButton = card.getByRole('img', { name: label() }).closest('button');
      expect(thumbButton).toBeTruthy();
      fireEvent.click(thumbButton!);
      card.unmount();

      // Real on-disk path is preserved in store state and used for loading.
      expect(useAppStore.getState().previewTabs[0]?.path).toBe(SCREENSHOT_PATH);

      const { container, getByRole } = render(
        <WorkbenchTabs>
          <PreviewPanel />
        </WorkbenchTabs>,
      );

      await waitFor(() => {
        expect(readBinaryPaths).toContain(SCREENSHOT_PATH);
      });

      const tab = getByRole('tab', { name: label() });
      expect(tab.textContent).toContain(label());
      expectNoInternalNames(tab.textContent);

      const currentFileSuffix = lang === 'en' ? 'Current file' : '当前文件';
      const headerLabel = `${label()} · ${currentFileSuffix}`;
      expect(container.textContent).toContain(headerLabel);

      const copyPathLabel = lang === 'en' ? 'Copy file path' : '复制文件路径';
      const headerButton = getByRole('button', { name: copyPathLabel });
      expect(headerButton.textContent).toBe(headerLabel);
      expect(headerButton.getAttribute('title')).toBe(copyPathLabel);
      fireEvent.click(headerButton);
      expect(writeText).toHaveBeenLastCalledWith(SCREENSHOT_PATH);

      await waitFor(() => {
        const previewImg = container.querySelector(`img[alt="${label()}"]`);
        expect(previewImg).toBeTruthy();
        expect(previewImg?.getAttribute('src')).toContain('data:image/png;base64,');
      });

      expectNoInternalNames(container.textContent);
      const tabAttrs = Array.from(tab.querySelectorAll('[title], [aria-label]'))
        .flatMap((el) => [el.getAttribute('title'), el.getAttribute('aria-label')])
        .filter(Boolean)
        .join('\n');
      expectNoInternalNames(tabAttrs);

      // Ordinary image files keep their original filename in preview tab and header.
      cleanup();
      const ordinaryPath = '/neo-dev/photos/trip-photo.png';
      useAppStore.setState({
        previewTabs: [],
        workbenchTabs: [],
        activeWorkbenchTab: null,
        activePreviewTabId: null,
        language: lang,
      } as never);
      useAppStore.getState().openPreview(ordinaryPath);
      const ordinary = render(
        <WorkbenchTabs>
          <PreviewPanel />
        </WorkbenchTabs>,
      );
      expect(ordinary.getByRole('tab', { name: 'trip-photo.png' }).textContent).toContain('trip-photo.png');
      expect(ordinary.container.textContent).toContain(`trip-photo.png · ${currentFileSuffix}`);
      const ordinaryHeader = ordinary.getByRole('button', { name: copyPathLabel });
      expect(ordinaryHeader.getAttribute('title')).toBe(formatPathForDisplay(ordinaryPath));
      fireEvent.click(ordinaryHeader);
      expect(writeText).toHaveBeenLastCalledWith(ordinaryPath);
      await ordinary.findByRole('img', { name: ordinaryPath });
    } finally {
      vi.unstubAllGlobals();
      delete (window as unknown as { domainAPI?: unknown }).domainAPI;
      useAppStore.setState({
        previewTabs: [],
        workbenchTabs: [],
        activeWorkbenchTab: null,
        activePreviewTabId: null,
      } as never);
    }
  });

  it.each([SCREENSHOT_PATH, SCREENSHOT_NAME])(
    'uses the localized load-error tooltip when raw detail contains %s',
    async (fileRef) => {
      (window as unknown as { domainAPI?: unknown }).domainAPI = {
        invoke: vi.fn(async (_domain: string, action: string) => {
          if (action === 'readBinary') {
            return { success: false, error: { message: `ENOENT: ${fileRef}` } };
          }
          if (action === 'getPublishInfo') {
            return { success: true, data: { publishState: { kind: 'draft' }, publishedVersions: [] } };
          }
          return { success: false, error: { message: 'not mocked in unit test' } };
        }),
      };
      try {
        useAppStore.getState().openPreview(SCREENSHOT_PATH);
        const failed = render(<PreviewPanel />);
        const copy = lang === 'en' ? en : zh;
        const message = copy.previewWorkspace.preview.fileNotFoundNamed.replace('{name}', label());
        const error = await failed.findByText(message);
        expect(error.getAttribute('title')).toBe(message);
        expectNoInternalNames(failed.container.textContent);
      } finally {
        delete (window as unknown as { domainAPI?: unknown }).domainAPI;
        useAppStore.setState({
          previewTabs: [],
          workbenchTabs: [],
          activeWorkbenchTab: null,
          activePreviewTabId: null,
        } as never);
      }
    },
  );

  it('sibling overview artifact strip and file result card use the same readable screenshot label', () => {
    const openedPaths: string[] = [];
    const strip = render(
      <ArtifactThumbStrip
        items={[{ kind: 'file', label: SCREENSHOT_NAME, path: SCREENSHOT_PATH, ownerKind: 'tool', ownerLabel: 'computer_use', role: 'deliverable' }]}
        previewItems={[]}
        unnamedLabel={lang === 'en' ? 'Unnamed' : '未命名'}
        onOpenFile={(filePath) => openedPaths.push(filePath)}
      />,
    );
    expect(strip.getByText(label())).toBeTruthy();
    expectNoInternalNames(strip.container.textContent);
    const thumbBtn = strip.getByTestId('overview-artifact-thumb');
    expect(thumbBtn.getAttribute('title')).toBe(label());
    fireEvent.click(thumbBtn);
    expect(openedPaths).toEqual([SCREENSHOT_PATH]);
    strip.unmount();

    const fileCard = render(
      <FileResultDisplay filePath={SCREENSHOT_PATH} canPreview onPreview={() => {}} />,
    );
    expect(fileCard.getByText(label())).toBeTruthy();
    expectNoInternalNames(fileCard.container.textContent);
    fileCard.unmount();

    const attachment = render(
      <AttachmentDisplay
        attachments={[{
          id: 'att-cu-1',
          type: 'image',
          category: 'image',
          name: SCREENSHOT_NAME,
          path: SCREENSHOT_PATH,
          size: 1234,
          mimeType: 'image/png',
        }]}
      />,
    );
    expect(attachment.getByRole('img', { name: label() })).toBeTruthy();
    expectNoInternalNames(attachment.container.textContent);
  });
});
