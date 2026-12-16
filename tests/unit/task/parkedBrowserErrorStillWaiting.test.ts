// 会话落成 error（模型超时 / 502）时，侧栏、右侧任务行、后台行和聊天卡仍显示等待用户，
// 不显示「执行失败 · 执行过程中发生错误」。文案走现有 outcome 词，不改字。
import { describe, expect, it } from 'vitest';
import { BACKGROUND_TASK_BROWSER_TAKEOVER } from '../../../src/shared/constants';
import type { Task } from '../../../src/shared/contract/backgroundTask';
import type { BackgroundSessionInfo } from '../../../src/shared/contract/sessionState';
import { languages } from '../../../src/renderer/i18n';
import { workbenchTabsEn, workbenchTabsZh } from '../../../src/renderer/i18n/workbenchTabs';
import { buildAgentRows } from '../../../src/renderer/utils/agentRows';
import { buildOverviewRunHeaderModel } from '../../../src/renderer/utils/overviewRunHeader';
import { getSessionStatusPresentation } from '../../../src/renderer/utils/sessionPresentation';
import { resolveBackgroundTerminalKey } from '../../../src/renderer/utils/terminalWord';
import type { RunUiState } from '../../../src/renderer/types/runWorkbench';

const FAILED_ZH = languages.zh.outcomeWords['failed-unknown'];
const WAITING_ZH = languages.zh.outcomeWords['waiting-user-action'];
const WAITING_EN = languages.en.outcomeWords['waiting-user-action'];

function parkedRow(status: BackgroundSessionInfo['status']): BackgroundSessionInfo {
  return {
    sessionId: 'parked-session',
    status,
    completionMessage: BACKGROUND_TASK_BROWSER_TAKEOVER,
  } as BackgroundSessionInfo;
}

function sidebarWhenSessionIsError(parked: boolean) {
  const parkedBackground = parked;
  const terminalFailure = true;
  return getSessionStatusPresentation(terminalFailure && !parkedBackground
    ? { sessionStatus: 'error', language: 'zh' }
    : {
      backgroundSession: parkedRow('completed'),
      taskState: { status: 'error' } as never,
      sessionStatus: 'error',
      language: 'zh',
    });
}

describe('session error does not hide a live browser takeover', () => {
  it('sidebar, task row, background row and chat card stay on the waiting copy', () => {
    const sidebar = sidebarWhenSessionIsError(true);
    expect(sidebar).toMatchObject({ kind: 'approval', outcomeKey: 'waiting-user-action', label: WAITING_ZH.badge.label });
    expect(sidebar.label).not.toBe(FAILED_ZH.timeline.label);
    expect(sidebar.label).not.toBe('出错');

    const bareError = sidebarWhenSessionIsError(false);
    expect(bareError.kind).toBe('error');
    expect(bareError.outcomeKey).toBeUndefined();

    expect(resolveBackgroundTerminalKey(parkedRow('completed'))).toBe('waiting-user-action');
    expect(resolveBackgroundTerminalKey({ status: 'failed', completionMessage: 'Provider API first-byte timeout (30000ms)' })).toBe('failed-unknown');
    expect(WAITING_ZH.timeline).toEqual({ label: '等待你操作', reason: '浏览器已交给你，完成后点「继续」' });
    expect(WAITING_EN.badge.label).toBe('Waiting for you');
    expect(FAILED_ZH.timeline).toEqual({ label: '执行失败', reason: '执行过程中发生错误' });

    const task = {
      id: 'task-1', sessionId: 'parked-session', source: 'session_command_center', title: '登录',
      status: 'failed', createdAt: 1, updatedAt: 2, events: [], outputRefs: [],
      failure: { reason: BACKGROUND_TASK_BROWSER_TAKEOVER, message: 'Provider API HTTP 502' },
    } as Task;
    expect(buildAgentRows({ members: [], nodes: [], tasks: [task] })[0]).toMatchObject({
      status: 'waiting', outcomeKey: 'waiting-user-action', failureReason: undefined,
    });

    const run = { identity: { turnId: 'turn' }, status: 'completed', title: '登录', phase: '完成', startedAt: 1, endedAt: 5 } as RunUiState;
    for (const status of ['completed', 'blocked'] as const) {
      expect(buildOverviewRunHeaderModel({
        run: { ...run, status },
        primaryFailed: true,
        backgroundBrowserTakeover: true,
        now: 10,
        language: 'zh',
      })).toMatchObject({ tone: 'waiting', terminal: 'waiting-user-action' });
    }
    expect(buildOverviewRunHeaderModel({ run, primaryFailed: true, now: 10, language: 'zh' }))
      .toMatchObject({ tone: 'error', terminal: 'failed-unknown' });

    expect(workbenchTabsZh.workbenchTabs.agentWindow.takeoverPark.parkedTitle).toBe('浏览器已交给你');
    expect(workbenchTabsZh.workbenchTabs.agentWindow.takeoverPark.continueAction).toBe('继续');
    expect(workbenchTabsEn.workbenchTabs.agentWindow.takeoverPark.parkedTitle).toBe('The browser is yours');
    expect(workbenchTabsZh.workbenchTabs.agentWindow.takeoverPark.parkedTitle).not.toContain('执行失败');
  });
});
