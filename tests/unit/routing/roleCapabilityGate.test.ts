import * as fs from 'fs/promises';
import os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RoutingService,
  analyzeTaskCapabilityRequirement,
  checkRoleCapabilityForTask,
  getRoutingService,
  hasDesktopOperationTool,
  resetRoutingService,
} from '../../../src/host/routing';
import { resolveAgentRouting } from '../../../src/host/agent/orchestrator/agentRoutingResolver';
import { setCustomAgentMapForTest, type RegisteredAgent } from '../../../src/host/agent/agentRegistry';
import { parseAgentMd } from '../../../src/host/agent/hybrid/agentMdLoader';
import { BUILTIN_ROLES } from '../../../src/host/services/roleAssets/builtinRoles';
import type { AgentRoutingConfig } from '../../../src/shared/contract/agentRouting';

const mockUserAgentsDir = vi.hoisted(() => ({ dir: '' }));

vi.mock('../../../src/host/config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/config')>();
  return {
    ...actual,
    getAgentsConfigPath: (workingDirectory?: string) => ({
      user: {
        new: path.join(mockUserAgentsDir.dir, 'user-agents.json'),
        legacy: path.join(mockUserAgentsDir.dir, 'user-agents-legacy.json'),
      },
      project: workingDirectory
        ? {
            new: path.join(workingDirectory, '.code-agent', 'agents.json'),
            legacy: path.join(workingDirectory, '.claude', 'agents.json'),
          }
        : undefined,
    }),
  };
});

const RR241_TEXTEDIT_PROMPT =
  '请帮我完善 TextEdit 里已经打开的『RR241-社区园艺开放日』模拟文稿。请直接用电脑操作在 TextEdit 文稿中逐段输入……使用后台电脑操作，不要操作其他窗口，不用终端、脚本或文件读写工具。';

function loadBuiltinRoleAsRegistered(roleId: string): RegisteredAgent {
  const builtin = BUILTIN_ROLES.find((role) => role.id === roleId);
  if (!builtin) throw new Error(`Missing builtin role: ${roleId}`);
  const parsed = parseAgentMd(builtin.agentMd, `${roleId}.md`);
  if (!parsed) throw new Error(`Failed to parse builtin role: ${roleId}`);
  return { ...parsed, source: 'user' };
}

describe('roleCapabilityGate', () => {
  const qingheTools = loadBuiltinRoleAsRegistered('青禾').tools;

  it('recognizes desktop/CUA tool names and excludes screenshot-only allowlists', () => {
    expect(hasDesktopOperationTool(['Read', 'computer_use'])).toBe(true);
    expect(hasDesktopOperationTool(['Computer'])).toBe(true);
    expect(hasDesktopOperationTool(['CUA'])).toBe(true);
    expect(hasDesktopOperationTool(['screenshot', 'Read', 'Write'])).toBe(false);
    expect(hasDesktopOperationTool(qingheTools)).toBe(false);
  });

  it('detects the exact RR241 TextEdit desktop operation prompt and rejects 青禾', () => {
    const req = analyzeTaskCapabilityRequirement(RR241_TEXTEDIT_PROMPT);
    expect(req.requiresDesktopOperation).toBe(true);
    expect(req.forbidsFileTools).toBe(true);
    expect(req.forbidsShellTools).toBe(true);
    expect(req.targetsOpenDesktopApp).toBe(true);

    const check = checkRoleCapabilityForTask({
      task: RR241_TEXTEDIT_PROMPT,
      role: '青禾',
      roleName: '青禾',
      tools: qingheTools,
    });
    expect(check.compatible).toBe(false);
    if (!check.compatible) {
      expect(check.missingCapability).toBe('desktop_computer_use');
      expect(check.error).toContain('ROLE_CAPABILITY_MISMATCH');
      expect(check.error).toContain('青禾');
      expect(check.error).toContain('computer_use');
      expect(check.error.replaceAll('青禾', '')).not.toMatch(/[\u3400-\u4dbf\u4e00-\u9fff]/u);
    }
  });

  it.each([
    '请直接用电脑操作在备忘录里输入今天的待办',
    '使用后台电脑操作帮我修改这个文档',
    '通过桌面操作点击 TextEdit 窗口里的保存按钮',
    '请直接操作微信界面发送消息',
    '请帮我修改 TextEdit 里已经打开的『RR241』文稿，不要用终端、脚本或文件读写工具',
    '使用 computer_use 完善当前打开的文稿',
    '调用 Computer 工具点击确认按钮',
    'Use computer_use to type the draft directly into TextEdit.',
    'Type the paragraphs directly into the open TextEdit window without file read/write tools.',
    'Perform GUI automation to update the open document in Notes.',
  ])('flags desktop/GUI operation task as requiring desktop capability: %s', (task) => {
    const req = analyzeTaskCapabilityRequirement(task);
    expect(req.requiresDesktopOperation).toBe(true);

    const denied = checkRoleCapabilityForTask({ task, role: '青禾', tools: qingheTools });
    expect(denied.compatible).toBe(false);

    const allowed = checkRoleCapabilityForTask({ task, role: 'desktop-worker', tools: ['computer_use', 'Read'] });
    expect(allowed.compatible).toBe(true);
  });

  it.each([
    '帮我写篇公众号文章',
    '请帮我完善『RR241-社区园艺开放日』活动宣传文稿，写成公众号推文',
    '帮我写篇小红书笔记，多来几个标题',
    '把这份内容做成一个 15 分钟分享的演示稿',
    '帮我写一段公众号开头直接输出在对话里，不用读写文件',
    '帮我写一篇介绍如何用电脑操作提升效率的公众号文章',
    '不要用电脑操作，直接用文件读写工具修改这个 markdown 文件',
    '不要使用 computer_use，直接修改本地文稿即可',
    'Do not use computer_use; write the draft to draft.md directly.',
    'Write an article about how to use computer_use safely for productivity.',
    'Review the computer_use schema tests and fix any typo.',
  ])('allows normal content/non-desktop tasks without false positives: %s', (task) => {
    const req = analyzeTaskCapabilityRequirement(task);
    expect(req.requiresDesktopOperation).toBe(false);

    const check = checkRoleCapabilityForTask({ task, role: '青禾', tools: qingheTools });
    expect(check.compatible).toBe(true);
  });

  it('respects allowUnrestrictedWhenEmpty for auto-routing vs explicit subagent allowlists', () => {
    const routingUnrestricted = checkRoleCapabilityForTask({
      task: RR241_TEXTEDIT_PROMPT,
      role: 'general-persona',
      tools: undefined,
      allowUnrestrictedWhenEmpty: true,
    });
    expect(routingUnrestricted.compatible).toBe(true);

    const subagentEmpty = checkRoleCapabilityForTask({
      task: RR241_TEXTEDIT_PROMPT,
      role: 'empty-role',
      tools: [],
      allowUnrestrictedWhenEmpty: false,
    });
    expect(subagentEmpty.compatible).toBe(false);
  });
});

describe('RoutingService & resolveAgentRouting capability gate', () => {
  let tmpDir = '';

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'routing-capability-gate-'));
    mockUserAgentsDir.dir = tmpDir;
    resetRoutingService();
    const qinghe = loadBuiltinRoleAsRegistered('青禾');
    setCustomAgentMapForTest(new Map([['青禾', qinghe]]));
  });

  afterEach(async () => {
    setCustomAgentMapForTest(new Map());
    resetRoutingService();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  function makeQingheRoutingConfig(omitTools = false): AgentRoutingConfig {
    const qinghe = loadBuiltinRoleAsRegistered('青禾');
    return {
      id: '青禾',
      name: '青禾',
      description: qinghe.description,
      systemPrompt: String(qinghe.prompt),
      ...(omitTools ? {} : { tools: qinghe.tools }),
      enabled: true,
      bindings: [
        {
          type: 'keyword',
          match: { keywords: ['文稿', '公众号', '文章', '小红书'] },
          priority: 10,
        },
      ],
    };
  }

  it('never auto-routes RR241 desktop prompt to 青禾 even when keywords match, while still routing normal writing tasks to 青禾', async () => {
    const service = new RoutingService();
    await service.initialize(tmpDir);
    await service.upsertAgent(makeQingheRoutingConfig(false));

    const desktopResult = service.resolve({
      workingDirectory: tmpDir,
      userMessage: RR241_TEXTEDIT_PROMPT,
    });
    expect(desktopResult.agent.id).toBe('default');

    const writingResult = service.resolve({
      workingDirectory: tmpDir,
      userMessage: '帮我写篇公众号文章，主题是社区园艺开放日',
    });
    expect(writingResult.agent.id).toBe('青禾');
    expect(writingResult.score).toBeGreaterThan(0);
  });

  it('falls back to registry tools when AgentRoutingConfig omits tools for a predefined role', async () => {
    const service = new RoutingService();
    await service.initialize(tmpDir);
    await service.upsertAgent(makeQingheRoutingConfig(true));

    const desktopResult = service.resolve({
      workingDirectory: tmpDir,
      userMessage: RR241_TEXTEDIT_PROMPT,
    });
    expect(desktopResult.agent.id).toBe('default');

    const writingResult = service.resolve({
      workingDirectory: tmpDir,
      userMessage: '帮我润色这篇公众号文稿',
    });
    expect(writingResult.agent.id).toBe('青禾');
  });

  it('falls back to unrestricted default agent even if defaultAgentId is set to 青禾', async () => {
    const service = new RoutingService();
    await service.initialize(tmpDir);
    await service.upsertAgent(makeQingheRoutingConfig(false));
    await service.setDefaultAgent('青禾');

    const desktopResult = service.resolve({
      workingDirectory: tmpDir,
      userMessage: RR241_TEXTEDIT_PROMPT,
    });
    expect(desktopResult.agent.id).toBe('default');
  });

  it('allows routing to a role that explicitly includes computer_use in its tools', async () => {
    const service = new RoutingService();
    await service.initialize(tmpDir);
    await service.upsertAgent(makeQingheRoutingConfig(false));
    await service.upsertAgent({
      id: 'desktop-editor',
      name: 'Desktop Editor',
      description: 'Edits desktop apps with computer_use',
      systemPrompt: 'Operate desktop apps safely.',
      tools: ['computer_use', 'Read'],
      enabled: true,
      bindings: [
        {
          type: 'keyword',
          match: { keywords: ['文稿', 'TextEdit'] },
          priority: 5,
        },
      ],
    });

    const desktopResult = service.resolve({
      workingDirectory: tmpDir,
      userMessage: RR241_TEXTEDIT_PROMPT,
    });
    expect(desktopResult.agent.id).toBe('desktop-editor');
  });

  it('resolveAgentRouting returns null for RR241 desktop prompt and returns 青禾 for normal writing prompt', async () => {
    const service = getRoutingService();
    await service.initialize(tmpDir);
    await service.upsertAgent(makeQingheRoutingConfig(false));

    const desktopResolution = await resolveAgentRouting(RR241_TEXTEDIT_PROMPT, 'sess-1', tmpDir);
    expect(desktopResolution).toBeNull();

    const writingResolution = await resolveAgentRouting('帮我写篇公众号文章', 'sess-1', tmpDir);
    expect(writingResolution?.agent.id).toBe('青禾');
  });
});
