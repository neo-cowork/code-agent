// @vitest-environment jsdom
// 回放弹层不得把内部代码画给用户：中英各渲一次真组件，可见文字和 title 都不含这些词。
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionReplaySummaryDialog } from '../../../src/renderer/components/features/sidebar/SessionReplaySummaryDialog';
import { sidebarEn, sidebarZh } from '../../../src/renderer/i18n/sidebar';
import { sessionReplayEn, sessionReplayZh } from '../../../src/renderer/i18n/sessionReplay';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import type { AgentTrajectoryGateFailure, AgentTrajectorySessionQualitySummary } from '../../../src/shared/contract/agentTrajectory';
import type { RealAgentRunGateFailure, StructuredReplay } from '../../../src/shared/contract/evaluation';

const LEAK_RE = /REPLAY|transcript_fallback|missing_|tool_call|tool_result/;
const UNKNOWN_CODE = 'made_up_gap';
const RAW_CODES = [
  'missing_session_id',
  'missing_replay_key',
  'missing_telemetry_completeness',
  'missing_telemetry_data_source',
  'transcript_fallback_replay',
  'missing_real_agent_trace',
  'missing_turns',
  'missing_model_decisions',
  'missing_tool_calls',
  'missing_event_trace',
  'missing_tool_schemas',
  'missing_replay_explanation',
  'missing_tool_args',
  'missing_tool_result',
  'missing_structured_replay',
  'missing_assistant_final_answer',
  'missing_tool_definition',
  'missing_tool_call_id',
  'missing_model_provenance',
  'ordinary_chat_no_tool',
  'pending_tool_result',
  'unpaired_tool_call_result',
  'telemetry',
  'transcript_fallback',
  UNKNOWN_CODE,
] as const;

const EMPTY_TOOLS = {
  Read: 0, Edit: 0, Write: 1, Bash: 0, Search: 0, Web: 0, Agent: 0, Skill: 0, Other: 0,
};

function replay(): StructuredReplay {
  return {
    sessionId: 'weekly-mail',
    traceSource: 'session_replay',
    traceIdentity: {
      traceId: 'weekly-mail',
      traceSource: 'session_replay',
      source: 'session_replay',
      sessionId: 'weekly-mail',
      replayKey: 'weekly-mail-report',
    },
    dataSource: 'transcript_fallback',
    turns: [{
      turnNumber: 1,
      turnType: 'user',
      blocks: [
        { type: 'user', content: '帮我把本周邮件整理成周报', timestamp: 1 },
        { type: 'text', content: '周报写好了', timestamp: 2 },
        {
          type: 'tool_call',
          content: '写入周报',
          timestamp: 3,
          toolCall: {
            id: 'write-report',
            name: 'Write',
            args: {},
            success: true,
            duration: 10,
            category: 'Write',
          },
        },
        { type: 'tool_result', content: '已写入周报', timestamp: 4 },
      ],
      inputTokens: 0,
      outputTokens: 0,
      durationMs: 30_000,
      startTime: 1,
    }],
    summary: {
      totalTurns: 1,
      toolDistribution: EMPTY_TOOLS,
      thinkingRatio: 0,
      selfRepairChains: 0,
      totalDurationMs: 30_000,
      telemetryCompleteness: {
        turnCount: 1,
        modelCallCount: 0,
        toolCallCount: 1,
        eventCount: 0,
        hasModelDecisions: false,
        hasToolSchemas: false,
        hasPermissionTrace: false,
        hasContextCompressionEvents: false,
        hasSubagentTelemetry: false,
        incompleteReasons: [...RAW_CODES] as unknown as RealAgentRunGateFailure[],
      },
    },
  };
}

function trajectory(): AgentTrajectorySessionQualitySummary {
  return {
    sessionId: 'weekly-mail',
    quality: {
      tier: 'G0',
      passed: false,
      exportReady: false,
      failures: [...RAW_CODES] as unknown as AgentTrajectoryGateFailure[],
      warnings: [],
      classification: {
        taskKind: 'ordinary_chat',
        datasetRole: 'excluded',
        reason: 'record gap',
        labels: [],
      },
      metrics: {
        turnCount: 1,
        modelCallCount: 0,
        toolCallCount: 1,
        toolResultCount: 1,
        eventCount: 0,
        toolDefinitionCount: 0,
        finalAnswerPresent: true,
        pendingToolResultCount: 0,
      },
    },
    collection: {
      schemaVersion: 1,
      intent: 'excluded',
      taskKind: 'ordinary_chat',
      datasetRole: 'excluded',
      datasetVersion: 'v1',
      source: 'manual_review',
      reason: 'record gap',
      failureTags: [],
      labels: [],
      createdAt: 1,
      updatedAt: 2,
    },
  };
}

function renderedBlob(language: 'zh' | 'en'): { blob: string; headerClass: string } {
  useAppStore.setState({ language });
  render(
    <SessionReplaySummaryDialog
      sessionTitle={language === 'zh' ? '把本周邮件整理成周报' : 'Weekly mail report'}
      replay={replay()}
      trajectorySummary={trajectory()}
      onClose={() => {}}
    />,
  );
  const dialog = document.body.querySelector('[role="dialog"]');
  if (!dialog) throw new Error('dialog missing');
  const titles = [...dialog.querySelectorAll('[title]')].map((node) => node.getAttribute('title') ?? '');
  const aria = [...dialog.querySelectorAll('[aria-label]')].map((node) => node.getAttribute('aria-label') ?? '');
  const header = [...dialog.querySelectorAll('div')].find((node) => node.textContent === (language === 'zh' ? '回放过程' : 'Replay'));
  return {
    blob: [dialog.textContent ?? '', ...titles, ...aria].join('\n'),
    headerClass: header?.className ?? '',
  };
}

afterEach(() => {
  cleanup();
  useAppStore.setState({ language: 'zh' });
});

describe('SessionReplaySummaryDialog internal terms', () => {
  it('中文可见文字和 title 不含内部代码，未知代码走笼统说明', () => {
    const { blob, headerClass } = renderedBlob('zh');
    expect(blob).toContain(sessionReplayZh.dialog.header);
    expect(blob).toContain(sessionReplayZh.dialog.unknownRecordGap);
    expect(blob).toContain(sessionReplayZh.gateCodes.transcript_fallback);
    expect(blob).toContain(sessionReplayZh.gateCodes.telemetry);
    expect(blob).toContain(sidebarZh.sidebarFilters.failureMissingToolResult);
    expect(blob).toContain(sidebarZh.sidebarFilters.failureMissingToolSchemas);
    expect(blob).toContain(sidebarZh.sidebarFilters.failureMissingFinalAnswer);
    expect(blob).toContain(sidebarZh.sidebarFilters.failurePendingToolResult);
    expect(blob).toContain(sidebarZh.sidebarFilters.failureOrdinaryChat);
    expect(blob).toContain(sidebarZh.sidebarFilters.failureTranscriptFallback);
    expect(blob).toContain('用户');
    expect(blob).toContain('回复');
    expect(blob).toContain('工具 Write');
    expect(blob).toContain('工具结果');
    expect(headerClass).not.toContain('uppercase');
    expect(blob).not.toMatch(LEAK_RE);
    for (const code of RAW_CODES) expect(blob).not.toContain(code);
  });

  it('英文可见文字和 title 用对应的白话，不含内部代码', () => {
    const { blob, headerClass } = renderedBlob('en');
    expect(blob).toContain(sessionReplayEn.dialog.header);
    expect(blob).toContain(sessionReplayEn.dialog.unknownRecordGap);
    expect(blob).toContain(sessionReplayEn.gateCodes.transcript_fallback);
    expect(blob).toContain(sessionReplayEn.gateCodes.telemetry);
    expect(blob).toContain(sidebarEn.sidebarFilters.failureMissingToolResult);
    expect(blob).toContain(sidebarEn.sidebarFilters.failureMissingToolSchemas);
    expect(blob).toContain(sidebarEn.sidebarFilters.failureMissingFinalAnswer);
    expect(blob).toContain(sidebarEn.sidebarFilters.failurePendingToolResult);
    expect(blob).toContain(sidebarEn.sidebarFilters.failureOrdinaryChat);
    expect(blob).toContain(sidebarEn.sidebarFilters.failureTranscriptFallback);
    expect(blob).toContain('User');
    expect(blob).toContain('Reply');
    expect(blob).toContain('Tool Write');
    expect(blob).toContain('Tool result');
    expect(headerClass).not.toContain('uppercase');
    expect(blob).not.toMatch(LEAK_RE);
    for (const code of RAW_CODES) expect(blob).not.toContain(code);
  });
});
