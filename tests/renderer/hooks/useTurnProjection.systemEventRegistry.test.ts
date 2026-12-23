// ============================================================================
// 用户可见 system 事件登记制（P0-2）契约测试
//
// 守的是 #908 那道缺口的泛化修复：role:'system' 消息「谁该给用户看」由写入侧
// 登记表（shared/contract/systemEventRegistry）决定，投影层只查表。
//
// - 表驱动用例：登记表每一项自动生成一条用例，加一项自动多一条（本文件的
//   SAMPLE_PAYLOADS 是登记键的全量映射，加了登记项没补样本 = 编译期报错）。
// - 底线用例：裸 role:'system'（无 metadata）仍被总闸跳过——真库 635 条内部
//   指令不外泄，这是本工单不可回归的底线。
// - 哨兵用例：带未登记「事件性」metadata 键的 system 消息，开发档 console.error
//   （生产档维持现状跳过，线上行为不变）。
//
// 变异验证（摘登记表项 → 红）由事件级测试兜底：摘掉 voiceCallFailure 后
// useTurnProjection.voiceCallFailure.test.ts 转红（双向结果见施工报告）。
// ============================================================================
import { describe, expect, it, vi } from 'vitest';
import type { Message, MessageMetadata } from '../../../src/shared/contract';
import {
  USER_VISIBLE_SYSTEM_EVENT_REGISTRY,
  type UserVisibleSystemEventKey,
  type UserVisibleSystemEventSpec,
} from '../../../src/shared/contract/systemEventRegistry';
import { buildTurnRailItems } from '../../../src/renderer/utils/turnRailItems';
import { languages } from '../../../src/renderer/i18n';
import { buildRunUiState } from '../../../src/renderer/utils/runWorkbenchProjection';
import { applyStreamingMessageDeltasToProjection } from '../../../src/renderer/utils/streamingProjectionOverlay';
import { applyVoicePartialsToProjection } from '../../../src/renderer/utils/voicePartialOverlay';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { buildGoalNoticeMessage } from '../../../src/renderer/components/features/chat/goalNotice';

const SESSION_ID = 'session-1';
const WORK_ITEM_ID = 'wi-1';

/**
 * 每个登记键一份合法样本 payload。类型是「登记键 ⇒ MessageMetadata 对应值」的
 * 全量映射：登记表加一项而这里没补样本 = 编译期报错；键拼错同样编译期报错。
 */
const SAMPLE_PAYLOADS: { [K in UserVisibleSystemEventKey]: NonNullable<MessageMetadata[K]> } = {
  voiceCallSummary: {
    durationSec: 61,
    provider: 'openai-realtime',
    conversationModel: 'gpt-realtime',
    workItemCount: 1,
    startedAt: 1_000,
    endedAt: 2_000,
    transcriptCount: 4,
  },
  voiceCallFailure: {
    code: 'UPSTREAM_SOCKET',
    phase: 'upstream',
    timestamp: 9_000,
    neoSessionId: SESSION_ID,
  },
  voiceWorkFailure: { workItemId: WORK_ITEM_ID, title: '买菜' },
  voiceWorkSettled: { workItemId: WORK_ITEM_ID, title: '买菜', outcome: 'done' },
  agentRecoveryNotice: { kind: 'vision_tool_unsupported' },
  roleFlowStalled: { skillName: 'create-role' },
  roleEditReceipt: { roleId: '研究员', addedTools: ['calendar'], removedTools: [], descriptionChanged: false, promptChanged: false },
  backgroundTaskStopped: { taskId: 'task-stop', kind: 'step_cap' },
  backgroundWakeFailed: { taskId: 'session-work-1', reason: 'wake_failed' },
  backgroundWakeDeferred: { taskId: 'session-work-1', outcome: 'completed' },
  mailForwardReplyWithheld: true,
  cronSourceChatUnavailable: true,
  goalNotice: { kind: 'met', goal: '把项目周报整理成三条要点', turns: 3, tokensUsed: 1234, durationMs: 65_000 },
  backgroundTaskInterrupted: { taskId: 'session-work-1' },
  turnCheckoutNote: {
    operation: 'checkout',
    state: 'success',
    done: ['workspace', 'conversation', 'manifest', 'evidence'],
    failed: [],
    skippedFiles: [],
    changedFileCount: 2,
    externalSideEffectsWarning: 'Changes caused by external commands are not rolled back.',
  },
};

function systemEventMessage<K extends UserVisibleSystemEventKey>(key: K): Message {
  return {
    id: `sys-${key}`,
    role: 'system',
    content: `事件 ${key} 的用户可见正文`,
    timestamp: 9_000,
    metadata: {
      source: 'voice',
      [key]: SAMPLE_PAYLOADS[key],
      ...(key === 'backgroundTaskInterrupted' ? {
        backgroundTaskResult: {
          source: 'agent-result', taskId: 'session-work-1', shortName: '任务', status: 'failed',
          summary: `事件 ${key} 的用户可见正文`,
        },
      } : {}),
    },
  } as Message;
}

/** 一条 voiceDispatch 派活轮 + 之后另开的一轮——matched-turn 事件必须盖回/挂回派活轮。 */
function dispatchThenLaterTurn(): Message[] {
  return [
    {
      id: 'u-dispatch',
      role: 'user',
      content: '帮我买菜',
      timestamp: 1_000,
      isMeta: true,
      metadata: { voiceDispatch: { title: '买菜', workItemId: WORK_ITEM_ID } },
    } as Message,
    { id: 'a-dispatch', role: 'assistant', content: '好，已派出', timestamp: 2_000 },
    { id: 'u-later', role: 'user', content: '另外说个事', timestamp: 5_000 },
  ];
}

function plainTurn(): Message[] {
  return [
    { id: 'u1', role: 'user', content: '在忙', timestamp: 1_000 },
    { id: 'a1', role: 'assistant', content: '嗯', timestamp: 2_000 },
  ];
}

function railItems(turns: Parameters<typeof buildTurnRailItems>[0]) {
  return buildTurnRailItems(turns, languages.zh.roleEditReceipt.userPrompt, undefined, 'zh');
}

function project(messages: Message[]) {
  return projectTurns(messages, SESSION_ID, false).turns;
}

describe('用户可见 system 事件登记制（P0-2）', () => {
  it('keeps persisted input redirect receipts internal to inspector data', () => {
    const messages: Message[] = [
      ...plainTurn(),
      {
        id: 'sys-input-redirect',
        role: 'system',
        content: '已按你的纠正改了方向',
        timestamp: 9_000,
        metadata: {
          inputRedirectReceipt: {
            receiptId: 'sys-input-redirect',
            originalContent: '改用更简洁的结构',
            expectedTurnId: 'turn-1',
            partial: { charCount: 88, trailingText: '写到这里' },
            interruptedTools: ['Bash'],
          },
        },
      },
    ];

    const nodes = project(messages).flatMap((turn) => turn.nodes);
    expect(nodes.some((node) => node.id === 'sys-input-redirect')).toBe(false);
  });

  it('生产落库形状的 isMeta voiceDispatch 成卡且不冒充用户消息', () => {
    const turns = project(dispatchThenLaterTurn());
    const dispatchNode = turns
      .flatMap((turn) => turn.nodes)
      .find((node) => node.metadata?.voiceDispatch?.workItemId === WORK_ITEM_ID);

    expect(dispatchNode).toMatchObject({ id: 'u-dispatch', type: 'assistant_text' });
  });

  // 表驱动：登记表里的每一项自动生成一条用例——新增登记项自动多一条覆盖，
  // 不许写成四条手抄用例。
  const entries = Object.entries(USER_VISIBLE_SYSTEM_EVENT_REGISTRY) as [
    UserVisibleSystemEventKey,
    UserVisibleSystemEventSpec,
  ][];
  for (const [key, spec] of entries) {
    it(`登记项 ${key}（presentation=${spec.presentation}, attach=${spec.attach}）按表投影`, () => {
      const messages: Message[] = [
        ...(spec.attach === 'matched-turn' ? dispatchThenLaterTurn() : plainTurn()),
        systemEventMessage(key),
      ];
      const turns = project(messages);
      const allNodes = turns.flatMap((turn) => turn.nodes);

      if (spec.presentation === 'settle') {
        // settle 不成节点：消息本身不投出任何节点，只把结局盖到派活轮上。
        expect(allNodes.some((node) => node.id === `sys-${key}`)).toBe(false);
        const dispatchTurn = turns.find((turn) => (
          turn.nodes.some((node) => node.metadata?.voiceDispatch?.workItemId === WORK_ITEM_ID)
        ));
        expect(dispatchTurn?.voiceWorkOutcome).toBe('done');
        return;
      }

      const node = allNodes.find((n) => n.id === `sys-${key}`);
      expect(node, `登记项 ${key} 必须投出节点`).toBeDefined();
      expect(node?.type).toBe('system');
      // subtype 由登记表给出——失败要看得出是失败（error），摘要要是摘要。
      expect(node?.subtype).toBe(spec.subtype);
      expect(node?.content).toBe(`事件 ${key} 的用户可见正文`);
      expect(node?.metadata?.[key]).toEqual(SAMPLE_PAYLOADS[key]);

      if (spec.attach === 'standalone') {
        expect(turns).toHaveLength(2);
        expect(turns[0]).toEqual(project(plainTurn())[0]);
        expect(turns[1]).toMatchObject({ standalone: true, status: 'completed', nodes: [node] });
      }
      if (spec.attach === 'matched-turn') {
        // 派活轮之后另开过一轮，事件仍要挂回派活轮，不挂到最新轮上。
        const hostTurn = turns.find((turn) => turn.nodes.some((n) => n.id === `sys-${key}`));
        expect(
          hostTurn?.nodes.some((n) => n.metadata?.voiceDispatch?.workItemId === WORK_ITEM_ID),
        ).toBe(true);
      }
    });
  }

  it('appends an edit receipt after the completed answer without changing that turn', () => {
    const before = project(plainTurn());
    const turns = project([...plainTurn(), systemEventMessage('roleEditReceipt')]);
    expect(turns).toHaveLength(2);
    expect(turns[0]).toEqual(before[0]);
    expect(turns[1]).toMatchObject({ standalone: true, nodes: [{ id: 'sys-roleEditReceipt' }] });
    expect(railItems(turns)).toEqual(railItems(before));
  });

  it('starts the next user turn after the receipt and keeps it active', () => {
    const messages: Message[] = [...plainTurn(), systemEventMessage('roleEditReceipt'),
      { id: 'u2', role: 'user', content: 'Summarize the industry headlines', timestamp: 10_000 }];
    const projection = projectTurns(messages, SESSION_ID, true);
    expect(projection.turns.map((turn) => turn.nodes[0].id)).toEqual(['u1', 'sys-roleEditReceipt', 'u2']);
    expect(projection.activeTurnIndex).toBe(2);
    expect(railItems(projection.turns).map((turn) => turn.turnId)).toEqual(['turn-1', 'turn-3']);
  });

  it('projects a receipt with no earlier turn as an inactive standalone entry', () => {
    const projection = projectTurns([systemEventMessage('roleEditReceipt')], SESSION_ID, true);
    expect(projection.turns).toHaveLength(1);
    expect(projection.turns[0]).toMatchObject({ standalone: true, status: 'completed' });
    expect(projection.activeTurnIndex).toBe(-1);
    expect(railItems(projection.turns)).toEqual([]);
  });

  it('keeps later assistant messages and current-turn events on the conversational turn', () => {
    const turns = project([...plainTurn(), systemEventMessage('roleEditReceipt'),
      systemEventMessage('roleFlowStalled'),
      { id: 'a2', role: 'assistant', content: 'Your draft is ready.', timestamp: 10_000 }]);
    expect(turns).toHaveLength(2);
    expect(turns[0].nodes.map((node) => node.id)).toEqual(['u1', 'a1-text', 'sys-roleFlowStalled', 'a2-text']);
    expect(turns[1].nodes.map((node) => node.id)).toEqual(['sys-roleEditReceipt']);
  });

  it('keeps workbench, streaming fallback and voice overlays off the receipt', () => {
    const messages = [...plainTurn(), systemEventMessage('roleEditReceipt')];
    const idle = projectTurns(messages, SESSION_ID, false);
    const active = projectTurns(messages, SESSION_ID, true);
    expect(active.activeTurnIndex).toBe(0);
    expect(active.turns[1].status).toBe('completed');
    expect(buildRunUiState({ projection: idle, sessionId: SESSION_ID })).toEqual(
      buildRunUiState({ projection: projectTurns(plainTurn(), SESSION_ID, false), sessionId: SESSION_ID }),
    );
    const overlaid = applyStreamingMessageDeltasToProjection(idle, [
      ...messages, { id: 'pending', role: 'assistant', content: '', timestamp: 10_000 },
    ], { pending: { contentDelta: 'More details', reasoningDelta: '', updatedAt: 10_000 } });
    expect(overlaid.turns[0].nodes.at(-1)?.content).toBe('More details');
    expect(overlaid.turns[1]).toEqual(idle.turns[1]);
    const voice = applyVoicePartialsToProjection(idle, { live: true, user: 'Next topic', assistant: '', startedAt: 10_000 });
    expect(voice.activeTurnIndex).toBe(2);
    expect(voice.turns[1]).toEqual(idle.turns[1]);
  });

  it.each(['done', 'unverified', 'failed', 'cancelled'] as const)(
    '生产落库形状的 settlement %s 按 workItemId 对回同一张卡',
    (outcome) => {
      const messages = [
        ...dispatchThenLaterTurn(),
        {
          id: `settlement-${outcome}`,
          role: 'system',
          content: `任务终态 ${outcome}`,
          timestamp: 9_000,
          metadata: {
            source: 'voice',
            voiceWorkSettled: { workItemId: WORK_ITEM_ID, title: '买菜', outcome },
          },
        } as Message,
      ];

      const turns = project(messages);
      const dispatchTurn = turns.find((turn) => (
        turn.nodes.some((node) => node.metadata?.voiceDispatch?.workItemId === WORK_ITEM_ID)
      ));
      expect(dispatchTurn?.voiceWorkOutcome).toBe(outcome);
      expect(turns.flatMap((turn) => turn.nodes).some((node) => node.id === `settlement-${outcome}`)).toBe(false);
    },
  );

  it('backgroundTaskStopped 在前台轮结束后到达 → 独立成末尾轮，不并进已完成轮的折叠区', () => {
    const turns = project([...plainTurn(), systemEventMessage('backgroundTaskStopped')]);
    const last = turns[turns.length - 1];
    expect(last.nodes.map((n) => n.id)).toEqual(['sys-backgroundTaskStopped']);
    expect(turns.slice(0, -1).flatMap((t) => t.nodes).some((n) => n.id === 'sys-backgroundTaskStopped')).toBe(false);
  });

  it('同一条登记事件消息（同 id）被送达两次 → 只投一个节点', () => {
    const sys = systemEventMessage('roleFlowStalled');
    const nodes = project([...plainTurn(), sys, { ...sys }]).flatMap((turn) => turn.nodes);
    expect(nodes.filter((node) => node.id === 'sys-roleFlowStalled')).toHaveLength(1);
  });

  it('backgroundWakeFailed 所有原因都投出平实 system 节点，不生成 agentError 失败卡', () => {
    const spec: UserVisibleSystemEventSpec = USER_VISIBLE_SYSTEM_EVENT_REGISTRY.backgroundWakeFailed;
    for (const reason of ['wake_failed', 'owner_missing', 'rate_limited', 'max_iterations', 'turn_error'] as const) {
      const turns = project([
        ...plainTurn(),
        {
          id: `wake-note-${reason}`,
          role: 'system',
          content: '后台任务「报告」已结束，结果见上方的任务结果；自动汇报这一步没能完成，需要的话可以直接问我。',
          timestamp: 9_000,
          metadata: { backgroundWakeFailed: { taskId: 'task-1', reason } },
        } satisfies Message,
      ]);
      const allNodes = turns.flatMap((turn) => turn.nodes);
      const note = allNodes.find((n) => n.id === `wake-note-${reason}`);
      expect(note).toMatchObject({
        type: 'system',
        subtype: spec.subtype,
        metadata: { backgroundWakeFailed: { taskId: 'task-1', reason } },
      });
      expect(note?.subtype).not.toBe('error');
      expect(allNodes.some((n) => Boolean(n.metadata?.agentError))).toBe(false);
    }
  });

  it.each([
    '应用重启时这个后台任务还没做完，已被中断，结果没能送回这里。需要的话请重新发起。',
    'The app restarted while this background task was still running, so it was interrupted and its result could not be delivered. Please start it again if you still need it.',
  ])('projects only the readable interruption sentence: %s', (summary) => {
    const content = `[任务结果] 网页标题｜failed｜${summary}`;
    const message = {
      id: 'session-task-result-interrupted-task-1', role: 'system', content, timestamp: 9_000,
      metadata: {
        backgroundTaskInterrupted: { taskId: 'task-1' },
        backgroundTaskResult: { source: 'agent-result', taskId: 'task-1', shortName: '网页标题', status: 'failed', summary },
      },
    } satisfies Message;
    const turns = project([...plainTurn(), message, message]);
    expect(turns).toHaveLength(2);
    const note = turns[1].nodes[0];
    expect(note.content).not.toMatch(/failed|\[任务结果\]|｜/);
    expect(turns[1]).toMatchObject({ standalone: true, nodes: [{ id: message.id, type: 'system', content: summary }] });
    expect(message.content).toBe(content);
  });

  it('底线：裸 role:system（无 metadata）仍被总闸跳过——内部指令不外泄', () => {
    const turns = project([
      ...plainTurn(),
      {
        id: 'sys-internal',
        role: 'system',
        content: '<failed-run-continuation-context>只给模型看的内部指令</failed-run-continuation-context>',
        timestamp: 3_000,
      },
    ]);

    expect(turns.flatMap((turn) => turn.nodes).some((node) => node.id === 'sys-internal')).toBe(false);
  });

  it('只带通用标注（source）的 system 消息：不报错也不投影', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const turns = project([
        ...plainTurn(),
        {
          id: 'sys-annotation-only',
          role: 'system',
          content: '只带标注的系统消息',
          timestamp: 3_000,
          metadata: { source: 'voice' },
        } as Message,
      ]);

      expect(spy).not.toHaveBeenCalled();
      expect(turns.flatMap((turn) => turn.nodes).some((node) => node.id === 'sys-annotation-only')).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it('登记为内部投影的键（backgroundTaskResult）：不报错也不投影', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const turns = project([
        ...plainTurn(),
        {
          id: 'sys-internal-key',
          role: 'system',
          content: '[任务结果] 买菜｜completed｜买好了',
          timestamp: 3_000,
          metadata: {
            source: 'voice',
            backgroundTaskResult: {
              source: 'agent-result',
              taskId: 'task-1',
              shortName: '买菜',
              status: 'completed',
              summary: '买好了',
            },
          },
        } as Message,
      ]);

      expect(spy).not.toHaveBeenCalled();
      expect(turns.flatMap((turn) => turn.nodes).some((node) => node.id === 'sys-internal-key')).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it('带未登记 metadata 键的 system 消息：开发档 console.error 报错，且仍不投影（生产行为不变）', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const turns = project([
        ...plainTurn(),
        {
          id: 'sys-unregistered',
          role: 'system',
          content: '有人新写的事件，忘了登记',
          timestamp: 3_000,
          metadata: { source: 'voice', voiceFutureEvent: { detail: 'x' } },
        } as unknown as Message,
      ]);

      expect(spy).toHaveBeenCalledTimes(1);
      expect(String(spy.mock.calls[0]?.[0])).toContain('voiceFutureEvent');
      expect(turns.flatMap((turn) => turn.nodes).some((node) => node.id === 'sys-unregistered')).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});

// N-FIX-GOAL-RECEIPT-NOT-PERSISTED：目标开始卡与回执是宿主落库的 role:'system' 行
// （metadata.goalNotice，正文恒空），按登记表投影；渲染端的乐观开始卡与之同 id。
describe('目标开始卡与回执按登记表投影', () => {
  const GOAL = '把项目周报整理成三条要点';
  const startRow = (id = 'goal-start:u-goal', timestamp = 999) => ({
    id, role: 'system', content: '', timestamp,
    metadata: { goalNotice: { kind: 'start', goal: GOAL } },
  }) as Message;
  const receiptRow = (id = 'goal-end:u-goal', timestamp = 2_700) => ({
    id, role: 'system', content: '', timestamp,
    metadata: {
      goalNotice: {
        kind: 'met', goal: GOAL, turns: 2, tokensUsed: 1234, durationMs: 700,
        verificationCard: { status: 'passed', summary: 'Command exited 0.', counts: { passed: 1, failed: 0, notRun: 0, total: 1 }, requiredStatus: 'passed', commands: [], evidenceRefIds: ['evidence_1'], skippedChecks: [] },
      },
    },
  }) as Message;
  const earlierTurn = () => [
    { id: 'u1', role: 'user', content: '上一轮的提问', timestamp: 1_000 },
    { id: 'a1', role: 'assistant', content: '上一轮的回答', timestamp: 1_500 },
  ] as Message[];
  const goalTurn = () => [
    { id: 'u-goal', role: 'user', content: `/goal ${GOAL}`, timestamp: 2_000 },
    { id: 'a2', role: 'assistant', content: '', timestamp: 2_600, toolCalls: [{ id: 'tc-1', name: 'Write', arguments: {} }] },
    { id: 'a3', role: 'assistant', content: '要点已写进 weekly-summary.md。', timestamp: 2_800 },
  ] as Message[];
  const nodeIds = (messages: Message[], sessionId = SESSION_ID) => (
    projectTurns(messages, sessionId, false).turns.map((turn) => turn.nodes.map((node) => node.id))
  );
  const nodes = (messages: Message[]) => projectTurns(messages, SESSION_ID, false).turns.flatMap((turn) => turn.nodes);

  it('开始卡排在开启话上方，回执落在目标结束的那一轮、收尾正文之前', () => {
    const turns = [...earlierTurn(), startRow(), ...goalTurn().slice(0, 2), receiptRow(), ...goalTurn().slice(2)];
    expect(nodeIds(turns)).toEqual([
      ['u1', 'a1-text'],
      ['goal-start:u-goal'],
      ['u-goal', 'a2-tc-tc-1', 'goal-end:u-goal', 'a3-text'],
    ]);
  });

  it('开始卡是紧挨着开启话的独立一条，不算对话轮', () => {
    const projection = projectTurns([...earlierTurn(), startRow(), ...goalTurn()], SESSION_ID, false);
    const [cardTurn, goalTurnProjected] = projection.turns.slice(1);
    expect(cardTurn).toMatchObject({
      standalone: true, status: 'completed', startTime: 999, endTime: 999,
      nodes: [{ id: 'goal-start:u-goal', type: 'system', subtype: 'goal_notice' }],
    });
    expect(goalTurnProjected?.standalone).toBeUndefined();
    expect(goalTurnProjected?.nodes.map((node) => node.id)).toEqual(['u-goal', 'a2-tc-tc-1', 'a3-text']);
  });

  it('行的先后不固定（冷库按时间戳、会话缓存按写入先后），两种顺序画面相同', () => {
    const coldDatabaseOrder = [...earlierTurn(), startRow(), ...goalTurn(), receiptRow()];
    const sessionCacheOrder = [...earlierTurn(), goalTurn()[0], startRow(), ...goalTurn().slice(1), receiptRow()];
    expect(nodeIds(coldDatabaseOrder)).toEqual([
      ['u1', 'a1-text'],
      ['goal-start:u-goal'],
      ['u-goal', 'a2-tc-tc-1', 'goal-end:u-goal', 'a3-text'],
    ]);
    expect(nodeIds(sessionCacheOrder)).toEqual(nodeIds(coldDatabaseOrder));
  });

  it('回执钉在结论上方：直播时它晚于结论到达，重载后行的先后不同，落点不变', () => {
    const reloaded = [...goalTurn(), receiptRow()];
    const live = [...goalTurn().slice(0, 2), receiptRow(), ...goalTurn().slice(2)];
    expect(nodeIds(reloaded)).toEqual([['u-goal', 'a2-tc-tc-1', 'goal-end:u-goal', 'a3-text']]);
    expect(nodeIds(live)).toEqual(nodeIds(reloaded));
  });

  it('回执这一行排在结论前面时（降级放行：宿主先发回执、再让模型写收尾），回执钉在收尾上方，不钉到过程说明上方', () => {
    const processNote = { id: 'a-process', role: 'assistant', content: '要点已经整理好，正在收尾。', timestamp: 2_500 } as Message;
    const closing = { id: 'a-final', role: 'assistant', content: '本次没有可用的校验命令，请你自己过一遍。', timestamp: 2_900 } as Message;
    // 会话缓存按写入先后、冷库按时间戳，这里都是「过程说明、回执、收尾」。
    expect(nodeIds([goalTurn()[0], processNote, receiptRow(), closing])).toEqual([
      ['u-goal', 'a-process-text', 'goal-end:u-goal', 'a-final-text'],
    ]);
  });

  it('开启话已不在列表里（回撤到目标那句之前）时，开始卡留在原位置', () => {
    expect(nodeIds([...earlierTurn(), startRow()])).toEqual([['u1', 'a1-text'], ['goal-start:u-goal']]);
  });

  it('新会话的第一张卡独立成一条不进轨道的条目，开启话所在轮照常是当前轮', () => {
    const projection = projectTurns([startRow(), ...goalTurn().slice(0, 1)], SESSION_ID, true);
    expect(nodeIds([startRow(), ...goalTurn().slice(0, 1)])).toEqual([['goal-start:u-goal'], ['u-goal']]);
    expect(projection.activeTurnIndex).toBe(1);
    expect(projection.turns[0]).toMatchObject({ standalone: true, status: 'completed', nodes: [{ subtype: 'goal_notice' }] });
  });

  it('节点带着落库的卡片内容，界面语言切换后仍按当前语言出文案', () => {
    const node = nodes([...goalTurn().slice(0, 1), receiptRow()]).find((candidate) => candidate.id === 'goal-end:u-goal');
    expect(node).toMatchObject({ type: 'system', subtype: 'goal_notice', content: '' });
    expect(node?.metadata?.goalNotice).toEqual(receiptRow().metadata?.goalNotice);
  });

  it('乐观开始卡与落库的开始行同 id：先后到达只投一张', () => {
    const live = buildGoalNoticeMessage({ kind: 'start', goal: GOAL }, 'u-goal');
    expect(live).toMatchObject({ id: 'goal-start:u-goal', role: 'system', content: '' });
    expect(nodes([...earlierTurn(), live, startRow(), ...goalTurn().slice(0, 1)])
      .filter((node) => node.subtype === 'goal_notice')).toHaveLength(1);
  });

  it('同一条回执被送达两次（直播 + 重载）只投一个节点', () => {
    expect(nodes([...goalTurn(), receiptRow(), receiptRow()]).filter((node) => node.subtype === 'goal_notice')).toHaveLength(1);
  });

  it('上一版写在正文里的回执（isMeta 的 system 行）读成同一张卡：钉在结论上方，节点带着读出的卡片内容', () => {
    const legacy = {
      id: 'goal-receipt:run-1', role: 'system', isMeta: true, timestamp: 2_700,
      content: JSON.stringify({ __goalNotice: { kind: 'met', goal: GOAL, turns: 2, verificationCard: { status: 'not_run' } } }),
    } as Message;
    expect(nodeIds([...goalTurn(), legacy])).toEqual([['u-goal', 'a2-tc-tc-1', 'goal-receipt:run-1', 'a3-text']]);
    expect(nodes([...goalTurn(), legacy]).find((node) => node.id === 'goal-receipt:run-1')).toMatchObject({
      type: 'system', subtype: 'goal_notice', content: '',
      metadata: { goalNotice: { kind: 'met', goal: GOAL, turns: 2, verificationCard: { status: 'not_run' } } },
    });
  });

  it('同一段 JSON 正文出现在用户行、或不是完成回执的形状时，不成卡也不留兜底', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const pasted = {
        id: 'user-paste', role: 'user', timestamp: 2_750,
        content: JSON.stringify({ __goalNotice: { kind: 'met', goal: GOAL } }),
      } as Message;
      const localOnly = {
        id: 'goal-local', role: 'system', source: 'goal', timestamp: 2_700,
        content: JSON.stringify({ __goalNotice: { kind: 'start', goal: GOAL } }),
      } as Message;
      const projected = nodes([...goalTurn(), pasted, localOnly]);
      expect(projected.filter((node) => node.subtype === 'goal_notice')).toHaveLength(0);
      expect(projected.some((node) => node.type === 'user' && node.content === pasted.content)).toBe(true);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});
