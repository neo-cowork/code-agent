// ============================================================================
// Role First Wake Tests — 新角色首次醒来（入队幂等 / 工具面只读 / 提示词变体 /
// 建议解析容错 / 跳过封口 / 可见性 / 默认执行器两分支）
// ============================================================================

import { describe, it, expect, vi } from 'vitest';
import * as fs from 'fs/promises';
import * as path from 'path';

import {
  harness, mockSessionManager, mockSettings, connectedInventory, suggestionsBlock, statePath, readState, settle,
} from './roleFirstWakeHarness';

import {
  consumeFirstWakeSuggestion,
  enqueueFirstWake,
  skipFirstWake,
  retryFirstWake,
  getFirstWakeSnapshot,
} from '../../../../src/host/services/roleAssets/roleFirstWake';
import { toRoleBoundaryRunAllowlist } from '../../../../src/host/services/roleAssets/rolePersonalization';
import { isPlannedSessionWorkDirectory, planSessionWorkDirectory } from '../../../../src/host/config/sessionWorkDirectory';
import { ROLE_ASSETS } from '../../../../src/shared/constants';
import { capabilityHubEn, capabilityHubZh } from '../../../../src/renderer/i18n/capabilityHub';
import { sidebarEn, sidebarZh } from '../../../../src/renderer/i18n/sidebar';

/** none 变体指路文案必须逐字复用 UI 词条：侧栏「能力中心」+ hub 内「连接器」tab。 */
const CONNECT_LOCATION = `${sidebarZh.sidebar.capabilityZone.capabilityHub} → ${capabilityHubZh.capabilityHub.tabConnectors}`;

// ----------------------------------------------------------------------------
// 夹具
// ----------------------------------------------------------------------------

const DENY_ALL = toRoleBoundaryRunAllowlist([]);

// ----------------------------------------------------------------------------
// 入队 + 完整链路（fake runner）
// ----------------------------------------------------------------------------

describe('enqueueFirstWake → runFirstWake 完整链路', () => {
  it('gives two experts separate lazy folders even while the chat folder exists', async () => {
    const chatDirectory = await planSessionWorkDirectory({ sessionTitle: 'Planning chat', language: 'en' });
    await fs.mkdir(chatDirectory, { recursive: true });
    mockSessionManager.getCurrentSessionId.mockReturnValue('chat');
    mockSessionManager.getSession.mockResolvedValue({ workingDirectory: chatDirectory, modelConfig: {} });
    mockSettings.value = { ui: { language: 'en' } };
    const reserved = path.join(path.dirname(chatDirectory), path.basename(chatDirectory).replace(/Planning.chat$/, 'weekly-expert'));
    expect(reserved).not.toBe(chatDirectory);
    harness.listRecordedWorkingDirectories.mockReturnValue([chatDirectory, reserved]);
    const runner = async () => ({ finalOutput: 'Ready to help.' });

    expect(await enqueueFirstWake('daily-expert', { runner })).toEqual({ enqueued: true });
    expect(await enqueueFirstWake('weekly-expert', { runner })).toEqual({ enqueued: true });
    await vi.waitFor(async () => {
      await expect(readState('daily-expert')).resolves.toMatchObject({ state: 'completed' });
      await expect(readState('weekly-expert')).resolves.toMatchObject({ state: 'completed' });
    }, { timeout: 4000 });

    const directories = mockSessionManager.createSession.mock.calls.map(([options]) => options.workingDirectory as string);
    expect(directories).toHaveLength(2);
    expect(new Set([chatDirectory, ...directories]).size).toBe(3);
    expect(directories).not.toContain(reserved);
    expect(directories.map((directory) => path.basename(directory))).toEqual([
      expect.stringMatching(/^Task_\d{4}_daily-expert$/),
      expect.stringMatching(/^Task_\d{4}_weekly-expert-\d+$/),
    ]);
    for (const directory of directories) {
      expect(isPlannedSessionWorkDirectory(directory)).toBe(true);
      await expect(fs.stat(directory)).rejects.toMatchObject({ code: 'ENOENT' });
    }
    await expect(fs.readdir(chatDirectory)).resolves.toEqual([]);
  });

  it('passes through a folder selected by the user', async () => {
    const directory = path.join(harness.configDir, 'chosen-project');
    await fs.mkdir(directory);
    mockSessionManager.getCurrentSessionId.mockReturnValue('chat');
    mockSessionManager.getSession.mockResolvedValue({ workingDirectory: directory, modelConfig: {} });

    expect(await enqueueFirstWake('shared-folder-expert', {
      runner: async () => ({ finalOutput: 'Ready to help.' }),
    })).toEqual({ enqueued: true });
    await vi.waitFor(async () => {
      await expect(readState('shared-folder-expert')).resolves.toMatchObject({ state: 'completed' });
    });
    expect(mockSessionManager.createSession).toHaveBeenCalledWith(expect.objectContaining({ workingDirectory: directory }));
    expect(harness.listRecordedWorkingDirectories).not.toHaveBeenCalled();
  });

  it('connected first wake reads the current locale for each new expert', async () => {
    harness.listCapabilities.mockResolvedValue(connectedInventory());
    for (const language of ['zh', 'en']) {
      mockSettings.value = { ui: { language } };
      const roleId = 'watcher-' + language;
      await enqueueFirstWake(roleId, {
        runner: async (input) => {
          harness.runnerCalls.push(input);
          return { finalOutput: 'Ready.' };
        },
      });
      await vi.waitFor(async () => {
        await expect(readState(roleId)).resolves.toMatchObject({ state: 'completed' });
      }, { timeout: 4000 });
    }
    const [zh, en] = harness.runnerCalls;
    expect(zh!.prompt).toContain('判断不出用户语言时默认中文');
    expect(en!.prompt).toContain('Write the message body, suggestion titles and prompts in English.');
    expect(en!.prompt).not.toContain('默认中文');
  });

  it('connected first wake uses English for text and suggestions unless Settings override it', async () => {
    mockSettings.value = { ui: { language: 'en' } };
    harness.listCapabilities.mockResolvedValue(connectedInventory());
    await enqueueFirstWake('news-watcher', {
      runner: async (input) => {
        harness.runnerCalls.push(input);
        return { finalOutput: 'Ready.' };
      },
    });
    await vi.waitFor(async () => { await expect(readState('news-watcher')).resolves.toMatchObject({ state: 'completed' }); });
    const { prompt } = harness.runnerCalls[0]!;
    expect(prompt).toContain('Write the message body, suggestion titles and prompts in English.');
    expect(prompt).toContain('if the user saved a reply-language preference in Settings, use that preference');
    expect(prompt).not.toContain('默认中文');
    const sample = prompt.split('first_wake_suggestions\n')[1]!.split('\n')[0]!;
    expect(JSON.parse(sample)).toHaveLength(3);
    expect(sample).toContain('"title":"Check for conflicts","prompt":"Check my calendar');
    expect(sample).not.toMatch(/\p{Script=Han}/u);
  });

  it('connected 源在场：prompt 点名已连接源并要求建议块；状态机走完并落建议', async () => {
    mockSettings.value = { ui: { language: 'zh' } };
    harness.listCapabilities.mockResolvedValue(connectedInventory());
    harness.resolveAgent.mockImplementation((roleId: string) => (
      roleId === 'news-watcher' ? { id: roleId, tools: ['Read', 'Write', 'Bash', 'mail_send', 'WebSearch'] } : undefined
    ));

    const result = await enqueueFirstWake('news-watcher', {
      runner: async (input) => {
        harness.runnerCalls.push(input);
        return { finalOutput: suggestionsBlock([{ title: '总结本周日历', prompt: '帮我总结本周的日程安排' }]) };
      },
    });
    expect(result).toEqual({ enqueued: true });

    await vi.waitFor(() => { expect(harness.runnerCalls).toHaveLength(1); });
    const input = harness.runnerCalls[0]!;
    expect(input.roleId).toBe('news-watcher');
    expect(input.sessionId).toMatch(/^fw-\d+$/);
    // prompt：点名已连接源（只有真正 connected 的 connector/mcp），要求建议块，声明语言规则
    expect(input.prompt).toContain('日历');
    expect(input.prompt).toContain('Lark 文档');
    expect(input.prompt).not.toContain('ppt 技能');
    expect(input.prompt).not.toContain('未连接 mcp');
    expect(input.prompt).toContain('first_wake_suggestions');
    expect(input.prompt).toContain('用用户的语言回答');
    // Captured from origin/main e720f6fbe.
    expect(input.prompt).toBe(`你刚被用户创建为一位持久化专家，此刻是创建后的第一次巡览。这不是用户发来的消息，用户现在不在场。

用户已经确认创建了你这位专家；不要建议发送、查看或确认任何待处理的确认卡或草稿，只建议现在能做的事。
当前已连接的数据源：
- Lark 文档

你的任务：
1. 探查要快：最多做 3 次左右的只读探查（每次一个工具调用，看列表、文件、记录、最近活动这类概览就够），看完就停。不发送任何消息，不修改任何内容，也不把探查过程写进最终回复。
2. 结合你的职责与刚才实际看到的数据，想出恰好 3 件你能帮用户做的具体的事；某个源里没有有用数据时，就基于你的职责给通用建议，不许编造任务或数据。
3. 最终回复只有 1-2 句话：直接说你刚才实际看到了什么（数量、主体、最近活动这类具体事实），某个源读取失败也要如实说没看到。不要介绍你自己：用户刚在确认卡里看过你的名字和职责，不要再提你的名字，不要再复述你的职责，也不要写「首次巡览完成：」「工作区内只有一份…」这类过程前缀或把刚被创建、刚被唤醒当开场白。正文用纯文本，不要任何 Markdown 标记（不要 #、**、列表、表格），不要汇报「已完成/未完成」，不要提工具调用上限或轮数，正文里也不要罗列建议——建议只放进下面的建议块。
4. 回复末尾必须附上下面的建议块（fenced code block，语言标记 first_wake_suggestions），内容是 JSON 数组，恰好 3 项：
\`\`\`first_wake_suggestions
[{"title":"查本周冲突","prompt":"帮我检查本周日历里的会议冲突"},{"title":"每天早上发简报","prompt":"每天早上帮我整理当日日程简报"},{"title":"修邮件和提醒的连接","prompt":"帮我排查邮件和提醒事项读取报错的原因"}]
\`\`\`
   - title：一句话标题，用户扫一眼就懂；中文不超过 10 个字（英文不超过 6 个单词）
   - prompt：用户点这条建议时直接发给你的完整委托，用用户的口吻写
   - 每条都必须基于你刚才实际看到的数据或你的职责，不许编造数据

语言规则：用用户的语言回答；判断不出用户语言时默认中文。

预算约束：你最多有 6 轮工具调用，超出会被强制结束。3 次左右的探查就够，省下的轮数直接用来写最终回复，不要探查到被强制结束。`);
    // 工具面：声明 − 对外副作用（mail_send）− 非只读（Write/Bash/WebSearch）= 只剩 Read
    expect(input.allowedToolNames).toEqual(['Read']);

    await vi.waitFor(async () => { await expect(readState('news-watcher')).resolves.toMatchObject({ state: 'completed' }); });
    const state = await readState('news-watcher');
    expect(state.sourcesMode).toBe('connected');
    expect(state.sessionId).toBe(input.sessionId);
    expect(state.suggestions).toEqual([{ title: '总结本周日历', prompt: '帮我总结本周的日程安排' }]);
  });

  it('可见性：建 role_wake 自动化记录（trigger=first_wake，无 cadenceLabel），完成后 recordEvent 收尾', async () => {
    await enqueueFirstWake('visible-role', {
      runner: async (input) => {
        harness.runnerCalls.push(input);
        return { finalOutput: suggestionsBlock([]) };
      },
    });
    await vi.waitFor(() => { expect(harness.runnerCalls).toHaveLength(1); });

    expect(mockSessionManager.createSession).toHaveBeenCalledWith(expect.objectContaining({
      title: 'visible-role · 初次见面',
    }));
    expect(harness.automationRecordCreated).toHaveBeenCalledWith(expect.objectContaining({
      type: 'role_wake',
      status: 'running',
      title: 'visible-role · 初次见面',
      sourceRefId: harness.runnerCalls[0]!.sessionId,
      resultSessionId: harness.runnerCalls[0]!.sessionId,
      config: { roleId: 'visible-role', trigger: 'first_wake' },
    }));
    expect(harness.automationRecordCreated.mock.calls[0]![0]).not.toHaveProperty('cadenceLabel');

    await vi.waitFor(() => {
      expect(harness.automationRecordEvent).toHaveBeenCalledWith(expect.objectContaining({
        automationId: `role_wake:${harness.runnerCalls[0]!.sessionId}`,
        event: 'completed',
        status: 'completed',
      }));
    });
  });
});

// ----------------------------------------------------------------------------
// 入队幂等（并发 / 顺序 / 终态不重入）
// ----------------------------------------------------------------------------

describe('enqueueFirstWake 幂等', () => {
  it('并发 5 连发：只有一个 enqueued，其余 exists，runner 总共一次', async () => {
    const results = await Promise.all([
      enqueueFirstWake('conc-role', { runner: async (input) => { harness.runnerCalls.push(input); return { finalOutput: '介绍' }; } }),
      enqueueFirstWake('conc-role', { runner: async (input) => { harness.runnerCalls.push(input); return { finalOutput: '介绍' }; } }),
      enqueueFirstWake('conc-role', { runner: async (input) => { harness.runnerCalls.push(input); return { finalOutput: '介绍' }; } }),
      enqueueFirstWake('conc-role', { runner: async (input) => { harness.runnerCalls.push(input); return { finalOutput: '介绍' }; } }),
      enqueueFirstWake('conc-role', { runner: async (input) => { harness.runnerCalls.push(input); return { finalOutput: '介绍' }; } }),
    ]);
    expect(results.filter((r) => r.enqueued)).toHaveLength(1);
    expect(results.filter((r) => r.reason === 'exists')).toHaveLength(4);

    await vi.waitFor(() => { expect(harness.runnerCalls).toHaveLength(1); });
    await settle();
    expect(harness.runnerCalls).toHaveLength(1);
  });

  it('顺序二次入队（run 进行中）：返回 exists，runner 仍只有一次', async () => {
    let releaseRun: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => { releaseRun = resolve; });
    const first = await enqueueFirstWake('seq-role', {
      runner: async (input) => {
        harness.runnerCalls.push(input);
        await gate;
        return { finalOutput: suggestionsBlock([]) };
      },
    });
    expect(first).toEqual({ enqueued: true });
    // 等 run 进入 running（runner 已被调用 = 状态已翻 running）
    await vi.waitFor(() => { expect(harness.runnerCalls).toHaveLength(1); });
    expect(await readState('seq-role')).toMatchObject({ state: 'running' });

    const second = await enqueueFirstWake('seq-role', {
      runner: async (input) => {
        harness.runnerCalls.push(input);
        return { finalOutput: suggestionsBlock([]) };
      },
    });

    releaseRun!();
    await vi.waitFor(async () => { await expect(readState('seq-role')).resolves.toMatchObject({ state: 'completed' }); });
    // 二次入队必须被 exists 挡住，且不安排第二次 run（留时间让潜在的第二跑到达 runner）
    await settle(150);
    expect(harness.runnerCalls).toHaveLength(1);
    expect(second).toEqual({ enqueued: false, reason: 'exists' });
  });

  it('completed / skipped 终态文件永不重入（runner 零调用）', async () => {
    for (const [roleId, state] of [['done-role', 'completed'], ['skip-done-role', 'skipped']] as const) {
      const filePath = statePath(roleId);
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, JSON.stringify({ state, enqueuedAt: 1, sourcesMode: 'none', suggestions: [] }), 'utf-8');
      const result = await enqueueFirstWake(roleId, {
        runner: async () => { throw new Error('must not run'); },
      });
      expect(result).toEqual({ enqueued: false, reason: 'exists' });
    }
    await settle();
    expect(harness.runnerCalls).toHaveLength(0);
  });

  it('非法 roleId：不抛错、不建文件', async () => {
    const result = await enqueueFirstWake('../escape');
    expect(result).toEqual({ enqueued: false });
    await expect(fs.access(statePath('../escape'))).rejects.toThrow();
  });
});

// ----------------------------------------------------------------------------
// 工具面
// ----------------------------------------------------------------------------

describe('工具面：TOOLSCOPE 白名单 ∩ 只读档', () => {
  it('角色声明空交集（只声明写/执行工具）→ 拒绝全部哨兵', async () => {
    harness.resolveAgent.mockImplementation((roleId: string) => (
      roleId === 'writer-only' ? { id: roleId, tools: ['Write', 'Bash'] } : undefined
    ));
    await enqueueFirstWake('writer-only', {
      runner: async (input) => { harness.runnerCalls.push(input); return { finalOutput: '介绍' }; },
    });
    await vi.waitFor(() => { expect(harness.runnerCalls).toHaveLength(1); });
    expect(harness.runnerCalls[0]!.allowedToolNames).toEqual(DENY_ALL);
  });

  it('角色未声明工具：默认工具表 ∩ 只读（含只读 MCP，不含写/执行/网络，且不暴露 wake_noop）', async () => {
    await enqueueFirstWake('undeclared-role', {
      runner: async (input) => { harness.runnerCalls.push(input); return { finalOutput: '介绍' }; },
    });
    await vi.waitFor(() => { expect(harness.runnerCalls).toHaveLength(1); });
    const allowed = harness.runnerCalls[0]!.allowedToolNames!;
    expect(allowed).toContain('Read');
    expect(allowed).toContain('Grep');
    expect(allowed).toContain('Glob');
    expect(allowed).toContain('mcp__lark__docs.list');
    expect(allowed).not.toContain('wake_noop');
    expect(allowed).not.toContain('Write');
    expect(allowed).not.toContain('Bash');
    expect(allowed).not.toContain('WebSearch');
    expect(allowed).not.toContain('mail_send');
  });

  it('A：即使角色显式声明了 wake_noop，首次醒来工具面也剔除它，禁止静默无输出收尾', async () => {
    harness.resolveAgent.mockImplementation((roleId: string) => (
      roleId === 'wake-noop-role' ? { id: roleId, tools: ['Read', 'wake_noop'] } : undefined
    ));
    await enqueueFirstWake('wake-noop-role', {
      runner: async (input) => { harness.runnerCalls.push(input); return { finalOutput: '介绍' }; },
    });
    await vi.waitFor(() => { expect(harness.runnerCalls).toHaveLength(1); });
    expect(harness.runnerCalls[0]!.allowedToolNames).toEqual(['Read']);
  });
});

// ----------------------------------------------------------------------------
// 提示词变体与 none 硬闸
// ----------------------------------------------------------------------------

describe('提示词变体', () => {
  it('无已连接源：none 变体（引导连接、禁止编造、空建议块）', async () => {
    harness.listCapabilities.mockResolvedValue({ items: [] });
    await enqueueFirstWake('lonely-role', {
      runner: async (input) => { harness.runnerCalls.push(input); return { finalOutput: suggestionsBlock([]) } },
    });
    await vi.waitFor(() => { expect(harness.runnerCalls).toHaveLength(1); });
    const prompt = harness.runnerCalls[0]!.prompt;
    expect(prompt).toContain('没有任何已连接的数据源');
    expect(prompt).toContain('不要编造');
    expect(prompt).toContain(CONNECT_LOCATION);
    expect(prompt).not.toContain('设置 → 连接器');
    expect(prompt).toContain('first_wake_suggestions');
    await vi.waitFor(async () => { await expect(readState('lonely-role')).resolves.toMatchObject({ state: 'completed' }); });
    expect(await readState('lonely-role')).toMatchObject({ sourcesMode: 'none', suggestions: [] });
  });

  it('uses the English connector location for an English no-source introduction', async () => {
    mockSettings.value = { ui: { language: 'en' } };
    harness.listCapabilities.mockResolvedValue({ items: [] });
    await enqueueFirstWake('lonely-role-en', {
      runner: async (input) => { harness.runnerCalls.push(input); return { finalOutput: suggestionsBlock([]) } },
    });
    await vi.waitFor(async () => { await expect(readState('lonely-role-en')).resolves.toMatchObject({ state: 'completed', suggestions: [] }); });
    const prompt = harness.runnerCalls[0]!.prompt;
    expect(prompt).toContain(`${sidebarEn.sidebar.capabilityZone.capabilityHub} → ${capabilityHubEn.capabilityHub.tabConnectors}`);
    expect(prompt).not.toContain(CONNECT_LOCATION);
  });

  it('none 模式 host 硬闸：fake runner 给出 3 条建议也不采纳', async () => {
    harness.listCapabilities.mockResolvedValue({ items: [] });
    await enqueueFirstWake('no-invent-role', {
      runner: async (input) => {
        harness.runnerCalls.push(input);
        return {
          finalOutput: suggestionsBlock([
            { title: 'a', prompt: 'pa' },
            { title: 'b', prompt: 'pb' },
            { title: 'c', prompt: 'pc' },
          ]),
        };
      },
    });
    await vi.waitFor(() => { expect(harness.runnerCalls).toHaveLength(1); });
    await vi.waitFor(async () => { await expect(readState('no-invent-role')).resolves.toMatchObject({ state: 'completed' }); });
    expect(await readState('no-invent-role')).toMatchObject({ suggestions: [] });
  });

  it('用户期望原话进提示词（两个变体都带）', async () => {
    const { ensureRoleAssetDirs } = await import('../../../../src/host/services/roleAssets/roleAssetService');
    await ensureRoleAssetDirs('expect-role');
    const { writeRolePersonalization } = await import('../../../../src/host/services/roleAssets/rolePersonalization');
    writeRolePersonalization('expect-role', { userExpectation: '帮我盯竞品动态' });
    await enqueueFirstWake('expect-role', {
      runner: async (input) => { harness.runnerCalls.push(input); return { finalOutput: '介绍' }; },
    });
    await vi.waitFor(() => { expect(harness.runnerCalls).toHaveLength(1); });
    expect(harness.runnerCalls[0]!.prompt).toContain('帮我盯竞品动态');
  });

  it('产出形状（返修 r2 / 2026-11-05 owner）：只讲新发现，不复述名字职责、不提第一次醒来；建议标题限长', async () => {
    harness.listCapabilities.mockResolvedValue(connectedInventory());
    await enqueueFirstWake('prompt-shape', {
      runner: async (input) => { harness.runnerCalls.push(input); return { finalOutput: suggestionsBlock([{ title: 't', prompt: 'p' }]) }; },
    });
    await vi.waitFor(() => { expect(harness.runnerCalls).toHaveLength(1); });
    const prompt = harness.runnerCalls[0]!.prompt;
    expect(prompt).toContain('最多做 3 次左右的只读探查');
    expect(prompt).toContain('看完就停');
    expect(prompt).toContain('恰好 3 件');
    expect(prompt).toContain('恰好 3 项');
    expect(prompt).toContain('1-2 句话');
    expect(prompt).toContain('中文不超过 10 个字');
    expect(prompt).toContain('不要任何 Markdown 标记');
    expect(prompt).toContain('不要提工具调用上限或轮数');
    // owner 返修：确认卡已给过名字与职责，提示词禁止自报家门
    expect(prompt).toContain('不要再提你的名字');
    expect(prompt).toContain('不要再复述你的职责');
    expect(prompt).not.toContain('第一次醒来');
    expect(prompt).not.toContain('自我介绍');
    // 首次醒来用独立小预算，不许再借巡检醒来的 ROLE_PROACTIVITY.WAKE_MAX_ITERATIONS（r2 回归钉）
    expect(prompt).toContain(String(ROLE_ASSETS.FIRST_WAKE_MAX_ITERATIONS));

    harness.listCapabilities.mockResolvedValue({ items: [] });
    await enqueueFirstWake('prompt-shape-none', {
      runner: async (input) => { harness.runnerCalls.push(input); return { finalOutput: suggestionsBlock([]) }; },
    });
    await vi.waitFor(() => { expect(harness.runnerCalls).toHaveLength(2); });
    const promptNone = harness.runnerCalls[1]!.prompt;
    expect(promptNone).toContain('只有 1 句话');
    expect(promptNone).toContain('不要任何 Markdown 标记');
    expect(promptNone).toContain('不要做任何工具探查');
    expect(promptNone).not.toContain('第一次醒来');
    expect(promptNone).not.toContain('自我介绍');
  });

  it('输出侧防线（2026-11-05 owner）：模型仍以「我是<展示名>」开场时，含展示名的第一句整句丢弃', async () => {
    await fs.mkdir(path.join(harness.configDir, 'agents'), { recursive: true });
    await fs.writeFile(
      path.join(harness.configDir, 'agents', 'self-intro-role.md'),
      '---\ndisplay-name: 小满\n---\n\n你是日程管家。\n',
      'utf-8',
    );
    harness.listCapabilities.mockResolvedValue(connectedInventory());
    await enqueueFirstWake('self-intro-role', {
      runner: async (input) => {
        harness.runnerCalls.push(input);
        return {
          finalOutput: [
            '我是小满，擅长整理日程，这是我的第一次醒来。',
            '日历连上了，共 6 个。',
            '```first_wake_suggestions',
            '[]',
            '```',
          ].join('\n'),
        };
      },
    });
    await vi.waitFor(async () => {
      await expect(readState('self-intro-role')).resolves.toMatchObject({ state: 'completed' });
    });
    expect(await readState('self-intro-role')).toMatchObject({ intro: '日历连上了，共 6 个。' });
  });
});

// ----------------------------------------------------------------------------
// 解析
// ----------------------------------------------------------------------------

describe('建议解析（经完整 run 落盘观察；解析器私有，行为即契约）', () => {
  const items = (n: number) => Array.from({ length: n }, (_, i) => ({ title: `t${i}`, prompt: `p${i}` }));

  /** 入队 + connected 模式 + runner 回给定产出，等到 completed 后取落盘的建议 */
  async function parseViaRun(roleId: string, finalOutput: string): Promise<unknown> {
    harness.listCapabilities.mockResolvedValue(connectedInventory());
    await enqueueFirstWake(roleId, {
      runner: async (input) => {
        harness.runnerCalls.push(input);
        return { finalOutput };
      },
    });
    await vi.waitFor(async () => { await expect(readState(roleId)).resolves.toMatchObject({ state: 'completed' }); });
    return (await readState(roleId)).suggestions;
  }

  it('合法块 → 全量解析', async () => {
    expect(await parseViaRun('parse-ok', suggestionsBlock(items(3)))).toEqual(items(3));
  });

  it('5 条 → 截到 3 条', async () => {
    expect(await parseViaRun('parse-cap', suggestionsBlock(items(5)))).toEqual(items(3));
  });

  it('JSON 坏 / 无块 / 非数组 → 空表且状态仍 completed（有 intro 时不重试不重发）', async () => {
    expect(await parseViaRun('parse-bad-json', '这是介绍。\n```first_wake_suggestions\n{nope\n```')).toEqual([]);
    expect(await parseViaRun('parse-no-block', '没有块的回复')).toEqual([]);
    expect(await parseViaRun('parse-not-array', '这是介绍。\n```first_wake_suggestions\n{"a":1}\n```')).toEqual([]);
  });

  it('超长字段截断（title 80 / prompt 500）；空字段与重复项丢弃', async () => {
    const longTitle = '长'.repeat(120);
    const suggestions = await parseViaRun('parse-trim', suggestionsBlock([
      { title: longTitle, prompt: 'p'.repeat(600) },
      { title: '  ', prompt: 'p' },
      { title: 'ok', prompt: '' },
      { title: 't', prompt: 't'.repeat(600) },
      { title: 't', prompt: 't'.repeat(600) },
    ]));
    expect(suggestions).toEqual([
      { title: '长'.repeat(80), prompt: 'p'.repeat(500) },
      { title: 't', prompt: 't'.repeat(500) },
    ]);
  });

  it('none 模式：内容再好也丢弃', async () => {
    harness.listCapabilities.mockResolvedValue({ items: [] });
    await enqueueFirstWake('parse-none', {
      runner: async (input) => {
        harness.runnerCalls.push(input);
        return { finalOutput: suggestionsBlock(items(3)) };
      },
    });
    await vi.waitFor(async () => { await expect(readState('parse-none')).resolves.toMatchObject({ state: 'completed' }); });
    expect(await readState('parse-none')).toMatchObject({ sourcesMode: 'none', suggestions: [] });
  });
});

// ----------------------------------------------------------------------------
// 跳过
// ----------------------------------------------------------------------------

describe('skipFirstWake', () => {
  it('pending 时跳过：run 在能力查询闸前被拦，runner 从未被调用', async () => {
    let releaseGate: ((value: { items: unknown[] }) => void) | undefined;
    const gate = new Promise<{ items: unknown[] }>((resolve) => { releaseGate = resolve; });
    harness.listCapabilities.mockReturnValueOnce(gate);
    const runner = vi.fn(async () => ({ finalOutput: '介绍' }));
    await enqueueFirstWake('skip-pending', { runner });
    // run 已启动并停在能力查询上（此刻状态仍 pending）
    await vi.waitFor(() => { expect(harness.listCapabilities).toHaveBeenCalled(); });

    expect(await skipFirstWake('skip-pending')).toEqual({ success: true });
    expect(await readState('skip-pending')).toMatchObject({ state: 'skipped', suggestions: [] });

    releaseGate!({ items: [] });
    await settle(80);
    expect(runner).not.toHaveBeenCalled();
    expect(await readState('skip-pending')).toMatchObject({ state: 'skipped' });
  });

  it('running 时跳过：run 完成后状态仍是 skipped，建议不落盘', async () => {
    let releaseRun: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => { releaseRun = resolve; });
    await enqueueFirstWake('skip-running', {
      runner: async (input) => {
        harness.runnerCalls.push(input);
        await gate;
        return { finalOutput: suggestionsBlock([{ title: 't', prompt: 'p' }]) };
      },
    });
    await vi.waitFor(() => { expect(harness.runnerCalls).toHaveLength(1); });

    expect(await skipFirstWake('skip-running')).toEqual({ success: true });
    expect(await readState('skip-running')).toMatchObject({ state: 'skipped' });

    releaseRun!();
    await vi.waitFor(() => {
      expect(harness.automationRecordEvent).toHaveBeenCalledWith(expect.objectContaining({ event: 'skipped' }));
    });
    expect(await readState('skip-running')).toMatchObject({ state: 'skipped', suggestions: [] });
  });

  it('completed 后跳过：封成 skipped，建议清空', async () => {
    harness.listCapabilities.mockResolvedValue(connectedInventory());
    await enqueueFirstWake('skip-after', {
      runner: async (input) => {
        harness.runnerCalls.push(input);
        return { finalOutput: suggestionsBlock([{ title: 't', prompt: 'p' }]) };
      },
    });
    await vi.waitFor(async () => { await expect(readState('skip-after')).resolves.toMatchObject({ state: 'completed' }); });

    expect(await skipFirstWake('skip-after')).toEqual({ success: true });
    expect(await readState('skip-after')).toMatchObject({
      state: 'skipped',
      suggestions: [],
    });
  });

  it('无状态文件：no-op 成功；非法 roleId 拒绝', async () => {
    expect(await skipFirstWake('ghost-role')).toEqual({ success: true });
    expect(await skipFirstWake('../escape')).toEqual({ success: false });
  });
});

describe('consumeFirstWakeSuggestion', () => {
  it('只移除匹配标题，保留 completed 与其它建议；最后一条消费后封成 skipped', async () => {
    const filePath = statePath('consume-role');
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const base = { state: 'completed', enqueuedAt: 1, sourcesMode: 'connected', suggestions: [
      { title: '建议一', prompt: 'p1' },
      { title: '建议二', prompt: 'p2' },
      { title: '建议三', prompt: 'p3' },
    ] };
    await fs.writeFile(filePath, `${JSON.stringify(base)}\n`, 'utf-8');

    expect(await consumeFirstWakeSuggestion('consume-role', '建议一')).toEqual({ success: true });
    await expect(readState('consume-role')).resolves.toMatchObject({
      state: 'completed',
      suggestions: [
        { title: '建议二', prompt: 'p2' },
        { title: '建议三', prompt: 'p3' },
      ],
    });

    expect(await consumeFirstWakeSuggestion('consume-role', '建议二')).toEqual({ success: true });
    expect(await consumeFirstWakeSuggestion('consume-role', '建议三')).toEqual({ success: true });
    await expect(readState('consume-role')).resolves.toMatchObject({ state: 'skipped', suggestions: [] });
  });

  it('未知标题或缺失状态文件成功 no-op，不写入新状态', async () => {
    const filePath = statePath('consume-miss');
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const state = { state: 'completed', enqueuedAt: 1, sourcesMode: 'connected', suggestions: [{ title: '已存在', prompt: 'p' }] };
    await fs.writeFile(filePath, `${JSON.stringify(state)}\n`, 'utf-8');
    expect(await consumeFirstWakeSuggestion('consume-miss', '不存在')).toEqual({ success: true });
    expect(await readState('consume-miss')).toEqual(state);
    expect(await consumeFirstWakeSuggestion('missing-consume-role', '不存在')).toEqual({ success: true });
    await expect(fs.access(statePath('missing-consume-role'))).rejects.toThrow();
  });
});

// ----------------------------------------------------------------------------
// 失败终态（run 出错不得把状态永久卡在 running/pending）
// ----------------------------------------------------------------------------

describe('失败终态：runner 抛错 / 前置步骤抛错', () => {
  it('runner 抛错：状态落 failed（保留 sessionId、建议清空），自动化记 failed，终态不重入', async () => {
    harness.listCapabilities.mockResolvedValue(connectedInventory());
    await enqueueFirstWake('boom-role', {
      runner: async (input) => {
        harness.runnerCalls.push(input);
        throw new Error('model exploded');
      },
    });
    await vi.waitFor(() => { expect(harness.runnerCalls).toHaveLength(1); });

    await vi.waitFor(async () => { await expect(readState('boom-role')).resolves.toMatchObject({ state: 'failed' }); });
    expect(await readState('boom-role')).toMatchObject({
      sessionId: harness.runnerCalls[0]!.sessionId,
      sourcesMode: 'connected',
      suggestions: [],
    });
    await vi.waitFor(() => {
      expect(harness.automationRecordEvent).toHaveBeenCalledWith(expect.objectContaining({ event: 'failed' }));
    });
    // 快照（IPC 读路径）能区分失败与进行中
    expect(await getFirstWakeSnapshot('boom-role')).toMatchObject({
      state: 'failed',
      failureReason: 'model exploded',
    });
    expect((await readState('boom-role')).failureReason).not.toMatch(/\n\s+at /);
    // failed 是终态：二次入队被 exists 挡住；跳过把它封成 skipped
    expect(await enqueueFirstWake('boom-role', {
      runner: async () => { throw new Error('must not rerun'); },
    })).toEqual({ enqueued: false, reason: 'exists' });
    expect(await skipFirstWake('boom-role')).toEqual({ success: true });
    expect(await readState('boom-role')).toMatchObject({ state: 'skipped', suggestions: [] });
  });

  it('前置步骤抛错（建会话失败）：pending 也落 failed 终态，runner 从未被调用', async () => {
    mockSessionManager.createSession.mockRejectedValueOnce(new Error('no session'));
    await enqueueFirstWake('early-boom-role', {
      runner: async (input) => {
        harness.runnerCalls.push(input);
        return { finalOutput: '介绍' };
      },
    });
    await vi.waitFor(async () => { await expect(readState('early-boom-role')).resolves.toMatchObject({ state: 'failed' }); });
    await settle(50);
    expect(harness.runnerCalls).toHaveLength(0);
    expect(await getFirstWakeSnapshot('early-boom-role')).toMatchObject({
      state: 'failed',
      sourcesMode: 'none',
      failureReason: 'no session',
    });
    expect(await enqueueFirstWake('early-boom-role', {
      runner: async () => { throw new Error('must not rerun'); },
    })).toEqual({ enqueued: false, reason: 'exists' });
  });

  it('失败不覆盖用户跳过：running 中跳过后 runner 抛错 → 状态保持 skipped、建议不落盘', async () => {
    let releaseRun: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => { releaseRun = resolve; });
    await enqueueFirstWake('skip-fail-role', {
      runner: async (input) => {
        harness.runnerCalls.push(input);
        await gate;
        throw new Error('late failure');
      },
    });
    await vi.waitFor(() => { expect(harness.runnerCalls).toHaveLength(1); });

    expect(await skipFirstWake('skip-fail-role')).toEqual({ success: true });
    releaseRun!();
    await vi.waitFor(() => {
      expect(harness.automationRecordEvent).toHaveBeenCalledWith(expect.objectContaining({ event: 'failed' }));
    });
    expect(await readState('skip-fail-role')).toMatchObject({ state: 'skipped', suggestions: [] });
  });

  it('B：空产出守卫——首次醒来结束时既无 intro 又无建议，不得记为 completed，转落 failed 并支持 retryFirstWake 恢复', async () => {
    harness.listCapabilities.mockResolvedValue(connectedInventory());
    await enqueueFirstWake('empty-output-role', {
      runner: async (input) => {
        harness.runnerCalls.push(input);
        return { finalOutput: '   \n```first_wake_suggestions\n[]\n```\n' };
      },
    });
    await vi.waitFor(() => { expect(harness.runnerCalls).toHaveLength(1); });
    await vi.waitFor(async () => {
      await expect(readState('empty-output-role')).resolves.toMatchObject({ state: 'failed' });
    });
    const snap = await getFirstWakeSnapshot('empty-output-role');
    expect(snap).toMatchObject({
      state: 'failed',
      sourcesMode: 'connected',
      sources: ['日历', 'Lark 文档'],
      suggestions: [],
      failureReason: 'empty_first_wake_output',
    });
    await vi.waitFor(() => {
      expect(harness.automationRecordEvent).toHaveBeenCalledWith(expect.objectContaining({ event: 'failed' }));
    });

    // 失败态可走既有 retryFirstWake 恢复动作重看
    expect(await retryFirstWake('empty-output-role', {
      runner: async (input) => {
        harness.runnerCalls.push(input);
        return { finalOutput: suggestionsBlock([{ title: '查本周冲突', prompt: 'p' }]) };
      },
    })).toEqual({ retried: true });
    await vi.waitFor(async () => {
      await expect(readState('empty-output-role')).resolves.toMatchObject({ state: 'completed' });
    });
  });
});

// ----------------------------------------------------------------------------
// 重看（failed 复位 pending 重新排队；其余终态拒绝）
// ----------------------------------------------------------------------------

describe('retryFirstWake', () => {
  it('failed → 复位 pending 并重新排队跑完（runner 第二次真跑，状态 completed）', async () => {
    const chatDirectory = await planSessionWorkDirectory({ sessionTitle: 'retry-role' });
    mockSessionManager.getCurrentSessionId.mockReturnValue('chat');
    mockSessionManager.getSession.mockResolvedValue({ workingDirectory: chatDirectory, modelConfig: {} });
    harness.listRecordedWorkingDirectories.mockImplementation(() => { throw new Error('DB unavailable'); });
    harness.listCapabilities.mockResolvedValue(connectedInventory());
    await enqueueFirstWake('retry-role', {
      runner: async (input) => {
        harness.runnerCalls.push(input);
        if (harness.runnerCalls.length === 1) throw new Error('Invalid API key unauthorized');
        return { finalOutput: suggestionsBlock([{ title: '查本周冲突', prompt: 'p' }]) };
      },
    });
    await vi.waitFor(async () => { await expect(readState('retry-role')).resolves.toMatchObject({ state: 'failed' }); });

    expect(await retryFirstWake('retry-role', {
      runner: async (input) => {
        harness.runnerCalls.push(input);
        return { finalOutput: suggestionsBlock([{ title: '查本周冲突', prompt: 'p' }]) };
      },
    })).toEqual({ retried: true });
    await vi.waitFor(() => { expect(harness.runnerCalls).toHaveLength(2); });
    await vi.waitFor(async () => { await expect(readState('retry-role')).resolves.toMatchObject({ state: 'completed' }); });
    const directories = mockSessionManager.createSession.mock.calls.map(([options]) => options.workingDirectory as string);
    expect(new Set([chatDirectory, ...directories]).size).toBe(3);
    expect(harness.listRecordedWorkingDirectories).toHaveBeenCalledTimes(2);
    for (const directory of directories) {
      expect(isPlannedSessionWorkDirectory(directory)).toBe(true);
      await expect(fs.stat(directory)).rejects.toMatchObject({ code: 'ENOENT' });
    }
    expect((await readState('retry-role')).failureReason).toBeUndefined();
    // 重看清掉失败痕迹：快照不再带 failureReason
    expect(await getFirstWakeSnapshot('retry-role')).not.toHaveProperty('failureReason');
  });

  it('completed / skipped / 无文件 → 拒绝重看（终态不洗）', async () => {
    harness.listCapabilities.mockResolvedValue({ items: [] });
    await enqueueFirstWake('done-role', {
      runner: async (input) => { harness.runnerCalls.push(input); return { finalOutput: '看完了' }; },
    });
    await vi.waitFor(async () => { await expect(readState('done-role')).resolves.toMatchObject({ state: 'completed' }); });
    expect(await retryFirstWake('done-role')).toEqual({ retried: false, reason: 'not_failed' });
    expect(await retryFirstWake('never-role')).toEqual({ retried: false, reason: 'not_failed' });
    expect(await skipFirstWake('done-role')).toEqual({ success: true });
    expect(await retryFirstWake('done-role')).toEqual({ retried: false, reason: 'not_failed' });
    expect(await retryFirstWake('../escape')).toEqual({ retried: false, reason: 'invalid_role' });
  });
});

// ----------------------------------------------------------------------------
// 快照（IPC 读路径的数据源）
// ----------------------------------------------------------------------------

describe('getFirstWakeSnapshot', () => {
  it('无文件 → null；有状态 → 透传形状', async () => {
    harness.listCapabilities.mockResolvedValue(connectedInventory());
    expect(await getFirstWakeSnapshot('ghost-role')).toBeNull();

    await enqueueFirstWake('snap-role', {
      runner: async (input) => {
        harness.runnerCalls.push(input);
        return { finalOutput: suggestionsBlock([{ title: 't', prompt: 'p' }]) };
      },
    });
    await vi.waitFor(async () => { await expect(readState('snap-role')).resolves.toMatchObject({ state: 'completed' }); });
    const enqueuedAt = (await readState('snap-role')).enqueuedAt;
    expect(await getFirstWakeSnapshot('snap-role')).toEqual({
      state: 'completed',
      sessionId: harness.runnerCalls[0]!.sessionId,
      sourcesMode: 'connected',
      // 2026-11-05 返修：已连接源名字随快照透出（failed 卡区分「你的日历/你的数据」）
      sources: ['日历', 'Lark 文档'],
      suggestions: [{ title: 't', prompt: 'p' }],
      intro: '这是自我介绍，一共两三句。',
      startedAt: enqueuedAt,
    });
  });

  it('非法 roleId → null', async () => {
    expect(await getFirstWakeSnapshot('../escape')).toBeNull();
  });
});

// ----------------------------------------------------------------------------
// 自我介绍、失败原因、会话标题
// ----------------------------------------------------------------------------

describe('intro / 标题', () => {
  it('intro 去掉建议块并截到 1200 字', async () => {
    const body = '介'.repeat(1300);
    harness.listCapabilities.mockResolvedValue(connectedInventory());
    await enqueueFirstWake('intro-cap', {
      runner: async () => ({
        finalOutput: `${body}\n\`\`\`first_wake_suggestions\n[]\n\`\`\``,
      }),
    });
    await vi.waitFor(async () => { await expect(readState('intro-cap')).resolves.toMatchObject({ state: 'completed' }); });
    const intro = (await readState('intro-cap')).intro;
    expect(intro).toBe('介'.repeat(1200));
    expect(String(intro)).not.toContain('first_wake_suggestions');
  });

  it('intro 清洗（返修 r1）：** 标记 / 伪标题 / 汇报标签 / 列表 / 过程叙述行都不进卡片', async () => {
    const finalOutput = [
      '**自我介绍**',
      '已达本轮工具调用上限（15 轮），停止探查。',
      '**已完成的工作：**',
      '1. 查看了日历的本周安排',
      '- code-index 的具体索引状态未能成功读取（工具加载失败）',
      '**未完成：**',
      '我是小满，擅长整理日程和会议安排。我刚看过你本周的 5 个会议，可以帮你整理成周报。点下面的建议就能直接开始。',
      '```first_wake_suggestions',
      '[]',
      '```',
    ].join('\n');
    harness.listCapabilities.mockResolvedValue(connectedInventory());
    await enqueueFirstWake('intro-clean', {
      runner: async () => ({ finalOutput }),
    });
    await vi.waitFor(async () => { await expect(readState('intro-clean')).resolves.toMatchObject({ state: 'completed' }); });
    const intro = String((await readState('intro-clean')).intro);
    expect(intro).toBe('我是小满，擅长整理日程和会议安排。我刚看过你本周的 5 个会议，可以帮你整理成周报。点下面的建议就能直接开始。');
    expect(intro).not.toContain('**');
    expect(intro).not.toContain('探查');
    expect(intro).not.toContain('已完成');
    expect(intro).not.toContain('未完成');
    expect(intro).not.toContain('查看了日历');
    expect(intro).not.toContain('code-index');
  });

  it('intro 句数封顶（返修 r1）：超出 3 句只保留前 3 句', async () => {
    harness.listCapabilities.mockResolvedValue(connectedInventory());
    await enqueueFirstWake('intro-sentences', {
      runner: async () => ({
        finalOutput: '一。二。三。四。五。```first_wake_suggestions\n[]\n```',
      }),
    });
    await vi.waitFor(async () => { await expect(readState('intro-sentences')).resolves.toMatchObject({ state: 'completed' }); });
    expect(String((await readState('intro-sentences')).intro)).toBe('一。二。三。');
  });

  it('会话标题用专家面板同款展示名（agent.md display-name，否则 roleId）', async () => {
    const agentsDir = path.join(harness.configDir, 'agents');
    await fs.mkdir(agentsDir, { recursive: true });
    await fs.writeFile(
      path.join(agentsDir, 'named-role.md'),
      '---\ndisplay-name: 小满\n---\n你是小满。\n',
      'utf-8',
    );
    await enqueueFirstWake('named-role', {
      runner: async (input) => {
        harness.runnerCalls.push(input);
        return { finalOutput: '你好' };
      },
    });
    await vi.waitFor(() => { expect(harness.runnerCalls).toHaveLength(1); });
    expect(mockSessionManager.createSession).toHaveBeenCalledWith(expect.objectContaining({
      title: '小满 · 初次见面',
    }));
  });

  it('预设角色展示名优先于 roleId', async () => {
    await enqueueFirstWake('数据分析师', {
      runner: async (input) => {
        harness.runnerCalls.push(input);
        return { finalOutput: '你好' };
      },
    });
    await vi.waitFor(() => { expect(harness.runnerCalls).toHaveLength(1); });
    expect(mockSessionManager.createSession).toHaveBeenCalledWith(expect.objectContaining({
      title: '知微 · 初次见面',
    }));
  });

  it('界面语言 en 时标题后缀是 First meeting', async () => {
    mockSettings.value = { ui: { language: 'en' } };
    await enqueueFirstWake('en-role', {
      runner: async (input) => {
        harness.runnerCalls.push(input);
        return { finalOutput: 'hello' };
      },
    });
    await vi.waitFor(() => { expect(harness.runnerCalls).toHaveLength(1); });
    expect(mockSessionManager.createSession).toHaveBeenCalledWith(expect.objectContaining({
      title: 'en-role · First meeting',
    }));
  });
});

// ----------------------------------------------------------------------------
// 默认执行器（无注入 runner 时）：orchestrator / headless 两条分支
// ----------------------------------------------------------------------------

describe('默认执行器', () => {
  it('orchestrator 分支：allowedToolNames 进 sendMessage 选项，产出从会话尾读', async () => {
    harness.listCapabilities.mockResolvedValue(connectedInventory());
    harness.resolveAgent.mockImplementation((roleId: string) => (
      roleId === 'orch-role' ? { id: roleId, tools: ['Read'] } : undefined
    ));
    const finalOutput = suggestionsBlock([{ title: 't', prompt: 'p' }]);
    mockSessionManager.getSession.mockImplementation(async (id: string) => ({
      id,
      messages: [
        { id: 'm1', role: 'user', content: 'prompt' },
        { id: 'm2', role: 'assistant', content: '旧回复' },
        { id: 'm3', role: 'assistant', content: finalOutput },
      ],
    }));
    harness.sendMessage.mockResolvedValue(undefined);

    await enqueueFirstWake('orch-role');
    await vi.waitFor(() => { expect(harness.sendMessage).toHaveBeenCalledTimes(1); });

    const options = harness.sendMessage.mock.calls[0]![2] as {
      allowedToolNames?: string[];
      agentOverrideId?: string;
      inputSource?: string;
      maxIterations?: number;
    };
    expect(options.allowedToolNames).toEqual(['Read']);
    expect(options.agentOverrideId).toBe('orch-role');
    expect(options.inputSource).toBe('automation');
    // r2 回归钉：首次醒来用独立小预算（快探查），不是巡检醒来的 15 轮
    expect(options.maxIterations).toBe(ROLE_ASSETS.FIRST_WAKE_MAX_ITERATIONS);

    await vi.waitFor(async () => { await expect(readState('orch-role')).resolves.toMatchObject({ state: 'completed' }); });
    expect(await readState('orch-role')).toMatchObject({ suggestions: [{ title: 't', prompt: 'p' }] });
    expect(mockSessionManager.updateMessage).toHaveBeenCalledWith('m3', {
      content: '这是自我介绍，一共两三句。',
    });
  });

  it('headless 分支：allowedToolNames 进 CLI loop config', async () => {
    harness.orchestratorPresent = false;
    harness.resolveAgent.mockImplementation((roleId: string) => (
      roleId === 'cli-role' ? { id: roleId, tools: ['Read', 'Write'] } : undefined
    ));
    mockSessionManager.getSession.mockImplementation(async (id: string) => ({
      id,
      messages: [{ id: 'm1', role: 'assistant', content: 'headless 介绍' }],
    }));

    await enqueueFirstWake('cli-role');
    await vi.waitFor(() => { expect(harness.loops).toHaveLength(1); });
    expect(harness.loops[0]!.allowedToolNames).toEqual(['Read']);
    // r2 回归钉：headless 分支同样吃首次醒来独立预算
    expect(harness.loops[0]!.maxIterations).toBe(ROLE_ASSETS.FIRST_WAKE_MAX_ITERATIONS);

    await vi.waitFor(async () => { await expect(readState('cli-role')).resolves.toMatchObject({ state: 'completed' }); });
  });

  it('围栏解析与落库剥离同源一致：支持前导空白/大写 FIRST_WAKE_SUGGESTIONS 与 json 建议块', async () => {
    harness.listCapabilities.mockResolvedValue(connectedInventory());
    harness.resolveAgent.mockImplementation((roleId: string) => ({ id: roleId, tools: ['Read'] }));
    harness.sendMessage.mockResolvedValue(undefined);

    const upperCaseFence = '这是首醒介绍。\n``` FIRST_WAKE_SUGGESTIONS\n[{"title":"看今日日程","prompt":"汇总今天日程"}]\n```';
    mockSessionManager.getSession.mockImplementation(async (id: string) => ({
      id,
      messages: [
        { id: 'm1', role: 'user', content: 'prompt' },
        { id: 'm2', role: 'assistant', content: upperCaseFence },
      ],
    }));

    await enqueueFirstWake('fence-upper-role');
    await vi.waitFor(async () => { await expect(readState('fence-upper-role')).resolves.toMatchObject({ state: 'completed' }); });
    expect(await readState('fence-upper-role')).toMatchObject({
      intro: '这是首醒介绍。',
      suggestions: [{ title: '看今日日程', prompt: '汇总今天日程' }],
    });
    expect(mockSessionManager.updateMessage).toHaveBeenCalledWith('m2', {
      content: '这是首醒介绍。',
    });

    mockSessionManager.updateMessage.mockClear();
    const spacedJsonFence = '日历已连好。\n``` JSON\n[{"title":"整理周报","prompt":"汇总本周会议"}]\n```';
    mockSessionManager.getSession.mockImplementation(async (id: string) => ({
      id,
      messages: [
        { id: 'm3', role: 'user', content: 'prompt' },
        { id: 'm4', role: 'assistant', content: spacedJsonFence },
      ],
    }));

    await enqueueFirstWake('fence-json-role');
    await vi.waitFor(async () => { await expect(readState('fence-json-role')).resolves.toMatchObject({ state: 'completed' }); });
    expect(await readState('fence-json-role')).toMatchObject({
      intro: '日历已连好。',
      suggestions: [{ title: '整理周报', prompt: '汇总本周会议' }],
    });
    expect(mockSessionManager.updateMessage).toHaveBeenCalledWith('m4', {
      content: '日历已连好。',
    });
  });

  it('严禁误删普通书目 JSON（含 title+author 无 prompt）与普通代码围栏', async () => {
    harness.listCapabilities.mockResolvedValue(connectedInventory());
    harness.resolveAgent.mockImplementation((roleId: string) => ({ id: roleId, tools: ['Read'] }));
    harness.sendMessage.mockResolvedValue(undefined);

    const bookJsonContent = [
      '推荐书单如下：',
      '```json',
      '[{"title":"三体","author":"刘慈欣"}]',
      '```',
      '```',
      '[{"title":"基地","author":"阿西莫夫"}]',
      '```',
    ].join('\n');
    mockSessionManager.getSession.mockImplementation(async (id: string) => ({
      id,
      messages: [
        { id: 'm1', role: 'user', content: 'prompt' },
        { id: 'm2', role: 'assistant', content: bookJsonContent },
      ],
    }));

    await enqueueFirstWake('fence-book-json-role');
    await vi.waitFor(async () => { await expect(readState('fence-book-json-role')).resolves.toMatchObject({ state: 'completed' }); });
    expect(await readState('fence-book-json-role')).toMatchObject({ suggestions: [] });
    expect(mockSessionManager.updateMessage).not.toHaveBeenCalled();
  });

  it('未闭合 first_wake_suggestions 围栏不误删后续合法正文，且 16k 空格无回溯退化', async () => {
    harness.listCapabilities.mockResolvedValue(connectedInventory());
    harness.resolveAgent.mockImplementation((roleId: string) => ({ id: roleId, tools: ['Read'] }));
    harness.sendMessage.mockResolvedValue(undefined);

    const unclosedWithProse = [
      '已连上日历。',
      '```first_wake_suggestions',
      '[{"title":"看日程","prompt":"查今天日程"}]',
      '如果你有其他需要随时告诉我。',
    ].join('\n');
    mockSessionManager.getSession.mockImplementation(async (id: string) => ({
      id,
      messages: [
        { id: 'm1', role: 'user', content: 'prompt' },
        { id: 'm2', role: 'assistant', content: unclosedWithProse },
      ],
    }));

    await enqueueFirstWake('fence-unclosed-prose-role');
    await vi.waitFor(async () => { await expect(readState('fence-unclosed-prose-role')).resolves.toMatchObject({ state: 'completed' }); });
    expect(await readState('fence-unclosed-prose-role')).toMatchObject({
      suggestions: [{ title: '看日程', prompt: '查今天日程' }],
    });
    expect(mockSessionManager.updateMessage).toHaveBeenCalledWith('m2', {
      content: '已连上日历。\n如果你有其他需要随时告诉我。',
    });

    mockSessionManager.updateMessage.mockClear();
    const stressOutput = `已就绪。\n\`\`\`${' '.repeat(16_000)}json\n[{"title":"书名","author":"作者"}]\n\`\`\``;
    mockSessionManager.getSession.mockImplementation(async (id: string) => ({
      id,
      messages: [{ id: 'm3', role: 'assistant', content: stressOutput }],
    }));

    const startedAt = performance.now();
    await enqueueFirstWake('fence-redos-role');
    await vi.waitFor(async () => { await expect(readState('fence-redos-role')).resolves.toMatchObject({ state: 'completed' }); });
    expect(performance.now() - startedAt).toBeLessThan(2_000);
    expect(mockSessionManager.updateMessage).not.toHaveBeenCalled();
  });

  it('I3: 末条助手消息无建议块时绝不向前误删历史助手消息', async () => {
    harness.listCapabilities.mockResolvedValue(connectedInventory());
    harness.resolveAgent.mockImplementation((roleId: string) => ({ id: roleId, tools: ['Read'] }));
    harness.sendMessage.mockResolvedValue(undefined);
    mockSessionManager.updateMessage.mockClear();

    mockSessionManager.getSession.mockImplementation(async (id: string) => ({
      id,
      messages: [
        { id: 'm1', role: 'user', content: 'prompt' },
        { id: 'm2', role: 'assistant', content: '历史示例：\n```json\n[{"title":"旧示例","prompt":"旧提示"}]\n```' },
        { id: 'm3', role: 'assistant', content: '已就绪，随时告诉我你需要整理的事项。\r\n' },
      ],
    }));

    await enqueueFirstWake('fence-last-msg-only-role');
    await vi.waitFor(async () => { await expect(readState('fence-last-msg-only-role')).resolves.toMatchObject({ state: 'completed' }); });
    expect(await readState('fence-last-msg-only-role')).toMatchObject({ suggestions: [] });
    expect(mockSessionManager.updateMessage).not.toHaveBeenCalled();
  });
});
