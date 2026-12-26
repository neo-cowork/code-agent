import { describe, expect, it } from 'vitest';
import { buildSessionSearchText, getSessionStatusPresentation, getDisplaySessionTitle, getLocalizedSessionTitle, splitCronSessionTitleParts } from '../../../src/renderer/utils/sessionPresentation';
import { buildOverviewRunHeaderModel } from '../../../src/renderer/utils/overviewRunHeader';
import { stripCronPromptDecoration } from '../../../src/shared/cronRunMessage';
import { buildSessionTitle, resolveSessionTitle, sessionTitleSource } from '../../../src/shared/sessionTitlePlaceholder';
import { useRoleLabelsStore } from '../../../src/renderer/stores/roleLabelsStore';
import type { SessionWithMeta } from '../../../src/renderer/stores/sessionStore';

describe('sessionPresentation', () => {
  it('explains background sessions before generic running state', () => {
    const status = getSessionStatusPresentation({
      backgroundSession: {
        sessionId: 'session-1',
        title: '后台任务',
        startedAt: Date.now() - 1_000,
        backgroundedAt: Date.now() - 500,
        status: 'running',
      },
      runtime: {
        sessionId: 'session-1',
        status: 'running',
        activeAgentCount: 1,
        contextHealth: null,
        lastActivityAt: Date.now(),
      },
      taskState: { status: 'running' },
    });

    expect(status.kind).toBe('background');
    expect(status.label).toBe('执行中');
    expect(status.showBadge).toBe(true);
  });

  it('labels prompt-only sessions as needing attention', () => {
    const status = getSessionStatusPresentation({
      messageCount: 1,
      turnCount: 1,
      sessionStatus: 'idle',
    });

    expect(status.kind).toBe('incomplete');
    expect(status.label).toBe('未完成');
    expect(status.showBadge).toBe(true);
  });

  it('keeps sessions with assistant output in the completed bucket without a sidebar badge', () => {
    const status = getSessionStatusPresentation({
      messageCount: 2,
      turnCount: 1,
      sessionStatus: 'idle',
    });

    expect(status.kind).toBe('done');
    expect(status.label).toBe('已完成');
    expect(status.showBadge).toBe(false);
  });

  it('prioritizes pending approvals over generic running state', () => {
    const status = getSessionStatusPresentation({
      hasPendingApproval: true,
      runtime: {
        sessionId: 'session-1',
        status: 'running',
        activeAgentCount: 1,
        contextHealth: null,
        lastActivityAt: Date.now(),
      },
    });

    expect(status.kind).toBe('approval');
    expect(status.label).toBe('待确认');
    expect(status.showBadge).toBe(true);
  });

  it('indexes snapshot and working directory into session search text', () => {
    const session: SessionWithMeta = {
      id: 'session-1',
      title: '修复浏览器上下文',
      modelConfig: { provider: 'openai', model: 'gpt-5.4' },
      createdAt: 1,
      updatedAt: 2,
      workingDirectory: '/repo/code-agent',
      messageCount: 8,
      turnCount: 3,
      workbenchSnapshot: {
        summary: '工作区 · Browser',
        labels: ['工作区', 'Browser'],
        recentToolNames: ['browser_action'],
      },
    };

    const text = buildSessionSearchText({
      session,
      language: 'zh',
      snapshot: session.workbenchSnapshot,
      status: {
        kind: 'live',
        label: '执行中',
        toneClassName: '',
        showBadge: true,
      },
    });

    expect(text).toContain('修复浏览器上下文');
    expect(text).toContain('/repo/code-agent');
    expect(text).toContain('browser');
    expect(text).toContain('执行中');
    const internalFolderText = buildSessionSearchText({
      session: { ...session, workingDirectory: '/Neo/Task_1212_Weekly/generated-out' },
      language: 'zh',
      status: { kind: 'live', label: '执行中', toneClassName: '', showBadge: true },
    });
    expect(internalFolderText).not.toMatch(/task_1212|generated-out/);
    expect(internalFolderText).toContain('修复浏览器上下文');
  });
});

describe('placeholder display uses the current UI language', () => {
  it.each(['新对话', 'New conversation', 'New Chat', '新会话', '', null, undefined])('localises %j without rewriting storage', (title) => {
    expect(getDisplaySessionTitle(title, 'en')).toBe('New conversation');
    expect(getDisplaySessionTitle(title, 'zh')).toBe('新对话');
  });
  it('preserves named conversations and localises appshot fallback', () => {
    expect(getDisplaySessionTitle('Trip planning', 'zh')).toBe('Trip planning');
    expect(getDisplaySessionTitle('Session Native Workspace', 'zh')).toBe('Session Native Workspace');
    expect(getDisplaySessionTitle('CLI Session notes', 'en')).toBe('CLI Session notes');
    expect(getDisplaySessionTitle('<appshot>capture</appshot>', 'en')).toBe('Appshot conversation');
    expect(getDisplaySessionTitle('<appshot>capture</appshot>', 'zh')).toBe('Appshot 会话');
  });
});


describe('display-only automatic-session prefixes', () => {
  it.each([
    ['[Schedule]', '[定时]', '[Schedule] Morning notes'],
    ['[Cron]', '[定时]', '[Schedule] Morning notes'],
    ['[Heartbeat]', '[心跳]', '[Heartbeat] Morning notes'],
  ])('localizes %s in zh and keeps en canonical prefixes', (stored, localized, enTitle) => {
    const title = `${stored} Morning notes`;
    expect(getLocalizedSessionTitle(title, 'zh')).toBe(`${localized} Morning notes`);
    expect(getLocalizedSessionTitle(title, 'en')).toBe(enTitle);
    expect(getDisplaySessionTitle(title, 'zh')).toBe(`${localized} Morning notes`);
    expect(splitCronSessionTitleParts(title)).toEqual({ prefix: stored, name: 'Morning notes' });
    expect(getLocalizedSessionTitle('Manual task', 'zh')).toBe('Manual task');
  });
});

it('search indexes the visible cron prefix and the stored title', () => {
  const session = { title: '[Cron] 周报' } as Parameters<typeof buildSessionSearchText>[0]['session'];
  const status = getSessionStatusPresentation({});
  expect(buildSessionSearchText({ session, status, language: 'zh' })).toContain('[定时] 周报');
  expect(buildSessionSearchText({ session, status, language: 'zh' })).toContain('[cron] 周报');
  expect(buildSessionSearchText({ session, status, language: 'en' })).toContain('[schedule] 周报');
});

describe('automation titles stay localized at display time', () => {
  it.each([
    ['[Schedule] Weekly report', 'zh', '[定时] Weekly report'],
    ['[Heartbeat] 巡检', 'zh', '[心跳] 巡检'],
    ['[Cron] Old report', 'en', '[Schedule] Old report'],
    ['[Schedule] Weekly report', 'en', '[Schedule] Weekly report'],
    ['[Heartbeat] Check', 'en', '[Heartbeat] Check'],
  ] as const)('localizes %s in %s', (stored, language, expected) => {
    expect(getDisplaySessionTitle(stored, language)).toBe(expected);
    expect(splitCronSessionTitleParts(expected)?.name).toBe(stored.replace(/^\[\w+\] /, ''));
  });
  it.each([['zh', '[渠道]'], ['en', '[Channel]']] as const)('displays the channel group and keeps its prefix in %s', (language, prefix) => {
    const group = 'Design team · Weekly project updates';
    const stored = `[Channel] Work bot · ${group}`;
    expect(getDisplaySessionTitle(stored, language)).toBe(`${prefix} ${group}`);
    expect(getLocalizedSessionTitle(stored, language)).toBe(`${prefix} ${group}`);
    expect(splitCronSessionTitleParts(getDisplaySessionTitle(stored, language))).toEqual({ prefix, name: group });
  });

  it.each([['zh', '[渠道]'], ['en', '[Channel]']] as const)('preserves legacy channel fallbacks in %s', (language, prefix) => {
    expect(getDisplaySessionTitle('[Channel] Meeting notes channel', language)).toBe(`${prefix} Meeting notes channel`);
    for (const id of ['f3927c39-8924-43f1-86e4-8e5c9cc5086e', 'oc_1234abcd', 'ou_9876abcd', '1234567890', 'chat_abcdef123456']) {
      expect(getDisplaySessionTitle(`[Channel] Work · ${id}`, language)).toBe(`${prefix} Work`);
    }
    expect(getDisplaySessionTitle('[Channel] Work · EngineeringCommunicationChannel', language)).toBe(`${prefix} EngineeringCommunicationChannel`);
    expect(getLocalizedSessionTitle('[Channel] Work·oc_1234abcd', language)).toBe(`${prefix} Work`);
    expect(getLocalizedSessionTitle('[Channel] oc_1234abcd', language)).toBe(prefix);
    expect(getLocalizedSessionTitle('[Channel]', language)).toBe(prefix);
    expect(splitCronSessionTitleParts(prefix)).toEqual({ prefix, name: '' });
    expect(splitCronSessionTitleParts('[Team] Weekly notes')).toBeNull();
    expect(getDisplaySessionTitle('Ordinary · title', 'zh')).toBe('Ordinary · title');
  });

  it('displays legacy and new /init-memory titles unchanged without migrating stored text', () => {
    expect(getLocalizedSessionTitle('初始化项目记忆 · 家庭账本项目', 'zh')).toBe('初始化项目记忆 · 家庭账本项目');
    expect(getLocalizedSessionTitle('初始化项目记忆 · 家庭账本项目', 'en')).toBe('初始化项目记忆 · 家庭账本项目');
    expect(getLocalizedSessionTitle('家庭账本项目 · 初始化项目记忆', 'zh')).toBe('家庭账本项目 · 初始化项目记忆');
    expect(getLocalizedSessionTitle('Family Ledger · Set up project memory', 'en')).toBe('Family Ledger · Set up project memory');
  });

  it('heals stored pasted_content tags in getLocalizedSessionTitle without leaking markup', () => {
    const closedWithGoal = '<pasted_content id="ab4a">\nQ4 Sync Notes\n- Item 1\n</pasted_content id="ab4a">\nSummarize the notes above into 3 bullet points';
    expect(getLocalizedSessionTitle(closedWithGoal, 'zh')).toBe('Summarize the notes above into 3 bullet points');
    expect(getLocalizedSessionTitle(closedWithGoal, 'en')).toBe('Summarize the notes above into 3 bullet points');

    const closedBlockOnly = '<pasted_content id="ab4a">\n\n  Q4 Sync Notes  \n- Item 1\n</pasted_content id="ab4a">';
    expect(getLocalizedSessionTitle(closedBlockOnly, 'zh')).toBe('Q4 Sync Notes');

    const storedUnclosedRow = '<pasted_content id="ab4a"> Q4 Sync Notes - Onboarding completion rose from 61% to 68%';
    expect(getLocalizedSessionTitle(storedUnclosedRow, 'zh')).toBe('Q4 Sync Notes - Onboarding completion rose from 61% to 68%');
    expect(getLocalizedSessionTitle(storedUnclosedRow, 'en')).toBe('Q4 Sync Notes - Onboarding completion rose from 61% to 68%');

    const prefixPlusUnclosed = 'Read and summarize:\n<pasted_content id="ab4a"> Q4 Sync Notes without closing tag';
    expect(getLocalizedSessionTitle(prefixPlusUnclosed, 'en')).toBe('Read and summarize:');

    expect(getLocalizedSessionTitle('<pasted_content id="ab4', 'zh')).toBe('新对话');
    expect(getLocalizedSessionTitle('<pasted_content id="ab4a">   </pasted_content id="ab4a">', 'en')).toBe('New conversation');
  });

  it('strips leading internal-tool directives in rule-summary and provisional titles (FB-1794) in zh and en UI', async () => {
    const noopLog = { info: () => undefined, warn: () => undefined };
    const zhPrompt = '请用 spawn_agent 创建一个后台助手（run_in_background=true，只用 Read，不用 shell），读取 orders_oct.csv 和 orders_nov.csv 两份订单表，汇总各品类 10 月到 11 月的销售额变化。';
    const enPrompt = 'Please use spawn_agent to create a background helper (run_in_background=true, only Read, no shell), read orders_oct.csv and orders_nov.csv, and summarize monthly category sales changes.';
    const leakPattern = /spawn_agent|启动协作助手|Start helper|run_in_background/;

    for (const [prompt, titleLang] of [[zhPrompt, 'zh'], [enPrompt, 'en']] as const) {
      const source = sessionTitleSource(prompt, titleLang);
      const fromUnavailable = await resolveSessionTitle(
        source,
        titleLang,
        async () => ({ title: null, unavailable: true }),
        noopLog,
      );
      const echoReply = `${source.slice(0, 22)}...`;
      const fromEchoFallback = await resolveSessionTitle(
        source,
        titleLang,
        async () => ({ title: echoReply }),
        noopLog,
      );
      const draft = buildSessionTitle(prompt);

      for (const candidate of [fromUnavailable, fromEchoFallback, draft]) {
        expect(candidate.trim().length).toBeGreaterThan(0);
        expect(candidate).not.toMatch(leakPattern);
        for (const uiLang of ['zh', 'en'] as const) {
          const localized = getLocalizedSessionTitle(candidate, uiLang);
          expect(localized.trim().length).toBeGreaterThan(0);
          expect(localized).not.toMatch(leakPattern);
        }
      }
    }

    expect(getLocalizedSessionTitle(await resolveSessionTitle(
      sessionTitleSource('请用 spawn_agent 汇总各品类10月到11月的销售额变化', 'zh'),
      'zh',
      async () => ({ title: null, unavailable: true }),
      noopLog,
    ), 'zh')).toBe('汇总各品类10月到11月的销售额变化');
  });
});

describe('automatic-session run titles', () => {
  const decorated = '读取 notes.txt\n\n【当前时间】2026-11-13T13:01:36.399Z（UTC）。Unix 秒；IM 策略\n<cron_summary> artifact: urgency:';
  it.each([['[Schedule]', '[定时]'], ['[Heartbeat]', '[心跳]']])('overview header shows the localized %s title instead of host instructions', (stored, shown) => {
    const model = buildOverviewRunHeaderModel({
      run: { identity: { sessionId: 's', turnId: 't', runId: 'r', streamRunId: null, status: 'completed' }, status: 'completed', title: decorated, phase: 'done' } as never,
      sessionTitle: `${stored} 晨间笔记汇总`,
      language: 'zh',
      now: 0,
    });
    expect(model?.title).toBe(`${shown} 晨间笔记汇总`);
    expect(model?.title).not.toMatch(/cron_summary|artifact:|urgency:|Unix 秒|当前时间|IM 策略/);
  });

  it('strips host decoration from the user instruction used as a run title', () => {
    expect(stripCronPromptDecoration(decorated).trim()).toBe('读取 notes.txt');
  });

  it('projects a raw /edit-role seed title to the expert display name', () => {
    const before = useRoleLabelsStore.getState().labels;
    useRoleLabelsStore.setState({ labels: { zh: { 'morning-briefing-helper': '晨间简报官' }, en: { 'morning-briefing-helper': 'Morning Briefer' } } });
    try {
      expect(getDisplaySessionTitle('/edit-role morning-briefing-helper', 'zh')).toBe('修改专家：晨间简报官');
      expect(getDisplaySessionTitle('/edit-role morning-briefing-helper', 'en')).toBe('Edit expert: Morning Briefer');
      // 旧版自动标题截断出来的种子（前缀唯一命中）
      expect(getDisplaySessionTitle('/edit-role morning-briefing-he...', 'zh')).toBe('修改专家：晨间简报官');
    } finally {
      useRoleLabelsStore.setState({ labels: before });
    }
  });

  it('uses the stored title language for file counts in an English UI', () => {
    expect(getDisplaySessionTitle('比较 /Users/example/a/x.pdf 和 ~/b/y.xlsx', 'en')).toBe('比较 2 个文件');
  });

  it('rewrites stored absolute paths in getDisplaySessionTitle for display only', () => {
    expect(getDisplaySessionTitle('分析文件 /Users/example/work/report.pdf', 'zh')).toBe('分析文件 report.pdf');
    expect(getDisplaySessionTitle('分析文件 /Users/…/report.pdf', 'zh')).toBe('分析文件 report.pdf');
    expect(getDisplaySessionTitle('Analyze file C:\\Users\\example\\work\\report.pdf', 'en')).toBe('Analyze file report.pdf');
    expect(getDisplaySessionTitle('比较 /Users/example/a/x.pdf 和 ~/Desktop/y.xlsx', 'zh')).toBe('比较 2 个文件');
    expect(getDisplaySessionTitle('Compare /Users/example/a/x.pdf and C:/Users/example/y.docx', 'en')).toBe('Compare 2 files');
  });
});
