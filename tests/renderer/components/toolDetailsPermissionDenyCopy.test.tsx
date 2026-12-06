// ============================================================================
// 用户 deny 规则 / 内置安全规则硬拒 / ask 拒绝（真人点拒审批）的人话卡片
// （N-FIX-PERM-DENY-ENGLISH-COPY）
// ----------------------------------------------------------------------------
// hermetic-protocol：renderer 测试里起**真实 ToolExecutor**（用户 deny 规则 / 内置
// block-ssh-keys 两条硬拒路径，规则名取自 policyEngine 真源；ask 拒绝路径让审批
// 回调回 false = 真人拒绝），拿真实执行结果（error + metadata.hostReason）喂
// humanizeToolError / humanizeToolFailureReason，并 zh/en 各渲染一遍 ToolDetails。
// 钉死：登记表文案上卡、英文原句不漏、结构化 hostReason 路径不出「查看原始报错」
// 开关；executor 不透传 hostReason 时整链变红。
// ============================================================================

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/host/services/infra/logger', () => {
  const fake = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return { createLogger: vi.fn(() => fake), logger: fake, default: fake };
});

vi.mock('../../../src/host/tools/shell/dynamicDescription', () => ({
  generateBashDescription: async () => null,
}));

// ToolDetails 依赖 appStore 的两个 selector，mock 掉即可（同 toolDetailsHighlight.test.tsx）。
vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: (selector: (state: unknown) => unknown) =>
    selector({
      openPreview: vi.fn(),
      openSettingsTab: vi.fn(),
    }),
}));

// useI18n 按测试内设置的语言出 zh/en（同 turnDiffSummary.confirmation.test.tsx 的 mock 先例）。
const i18nState = vi.hoisted(() => ({ lang: 'zh' as 'zh' | 'en' }));
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh: zhTable } = await import('../../../src/renderer/i18n/zh');
  const { en: enTable } = await import('../../../src/renderer/i18n/en');
  return {
    useI18n: () => (i18nState.lang === 'en'
      ? { t: enTable, language: 'en' }
      : { t: zhTable, language: 'zh' }),
  };
});

import { getToolCache } from '../../../src/host/services/infra/toolCache';
import { getProtocolRegistry, resetProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { modelVisibleToolOutput, serializeToolResultsForModel } from '../../../src/host/tools/toolResultMessageContent';
import type { ToolExecutionResult } from '../../../src/host/tools/types';
import { AgentFailureCode } from '../../../src/shared/contract/agentFailure';
import { HostReasonCode } from '../../../src/shared/contract/permission';
import type { ToolCall } from '../../../src/shared/contract/tool';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';
import { ToolDetails } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/ToolDetails';
import {
  humanizeToolError,
  humanizeToolFailureReason,
} from '../../../src/renderer/utils/toolExecutionPresentation';
import { getPolicyEngine, resetPolicyEngine } from '../../../src/host/permissions/policyEngine';
import { getPermissionModeManager, resetPermissionModeManager } from '../../../src/host/permissions/modes';

// 模块装载时的真实平台串：末尾的回归组用它证明平台钉没给同 worker 后续文件留残渣。
const fileLoadPlatform = process.platform;

/**
 * 真实 executor 硬拒结果：工作区临时目录 + 审批回调一叫就炸（硬拒必须发生在审批之前）。
 * 传 requestPermission 覆盖时走 ask 路径（回调回 false = 真人点拒）。
 * 返回的 { error, metadata } 与 toolExecutor 拒绝出口逐字段一致。
 */
async function executeRealDeny(
  tool: string,
  params: Record<string, unknown>,
  requestPermission: () => Promise<boolean> = async () => {
    throw new Error('硬拒发生在审批之前，审批回调不该被叫起');
  },
): Promise<ToolExecutionResult> {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'perm-deny-copy-'));
  try {
    const executor = new ToolExecutor({
      workingDirectory: workspace,
      requestPermission,
    });
    executor.setAuditEnabled(false);
    return await executor.execute(tool, params, { sessionId: 'perm-deny-copy' });
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
  }
}

/** 真实执行结果包成 ToolCall（ToolDetails / humanizeToolFailureReason 的入参形状）。 */
function asToolCall(id: string, name: string, args: Record<string, unknown>, result: ToolExecutionResult): ToolCall {
  return { id, name, arguments: args, result } as unknown as ToolCall;
}

describe('用户 deny 规则硬拒的人话卡片（真实 executor 结果）', () => {
  let userDenyResult: ToolExecutionResult;

  beforeAll(() => {
    getProtocolRegistry();
  });
  beforeEach(() => {
    resetPolicyEngine();
    resetPermissionModeManager();
    getToolCache().clear();
    getPolicyEngine().loadUserRules({ deny: ['Write'] }, 'user-ui');
  });
  afterEach(() => {
    resetPolicyEngine();
    resetPermissionModeManager();
  });

  const runOnce = async () => {
    userDenyResult = await executeRealDeny('Write', { file_path: '/usr/bin/neo-probe', content: 'x' });
    expect(userDenyResult.success).toBe(false);
    // 夹具就是真实串：规则名 User deny: Write 来自 policyEngine（loadUserRules 的命名）。
    expect(userDenyResult.error).toContain('Blocked by your permission deny rule (User deny: Write)');
    expect(userDenyResult.metadata?.hostReason).toMatchObject({ code: HostReasonCode.PermissionDeniedUserRule });
  };

  it('zh：header 与展开卡说清是谁拦的、没执行、去哪改规则，英文原句不出现', async () => {
    await runOnce();
    const humanized = humanizeToolError(userDenyResult.error, 'Write', zh, userDenyResult.metadata);
    expect(humanized?.summary).toContain('被你设置的权限规则拦下了，没有执行');
    expect(humanized?.detail).toContain('用户级权限规则');
    expect(humanized?.detail).toContain('重新发起');
    expect(`${humanized?.summary ?? ''}${humanized?.detail ?? ''}`)
      .not.toMatch(/Blocked by|denied by the user|do not retry/i);

    const reason = humanizeToolFailureReason(asToolCall('t', 'Write', {}, userDenyResult), zh);
    expect(reason).toContain('用户级权限规则');
    expect(reason).not.toMatch(/Blocked by|denied by/i);
  });

  it('en：same wording contract, no CJK leaks into the English card', async () => {
    await runOnce();
    const humanized = humanizeToolError(userDenyResult.error, 'Write', en, userDenyResult.metadata);
    expect(humanized?.summary).toContain('was blocked by one of your permission rules and was not run');
    expect(humanized?.detail).toContain('User-level permission rules');
    expect(`${humanized?.summary ?? ''}${humanized?.detail ?? ''}`).not.toMatch(/[\u4e00-\u9fff]/);

    const reason = humanizeToolFailureReason(asToolCall('t', 'Write', {}, userDenyResult), en);
    expect(reason).toContain('User-level permission rules');
    expect(reason).not.toMatch(/[\u4e00-\u9fff]/);
  });

  it('zh ToolDetails：登记表文案上卡，无英文原句、无「查看原始报错」开关', async () => {
    await runOnce();
    i18nState.lang = 'zh';
    const markup = renderToStaticMarkup(React.createElement(ToolDetails, {
      toolCall: asToolCall('perm-deny-user-rule', 'Write', { file_path: '/etc/hosts', content: 'x' }, userDenyResult),
    }));
    expect(markup).toContain('被你设置的权限规则拦下了，没有执行');
    expect(markup).toContain('用户级权限规则');
    expect(markup).not.toContain('Blocked by your permission deny rule');
    expect(markup).not.toContain("denied by the user's settings");
    expect(markup).not.toContain('查看原始报错');
  });

  it('en ToolDetails：registered copy renders, raw error hidden, no CJK', async () => {
    await runOnce();
    i18nState.lang = 'en';
    const markup = renderToStaticMarkup(React.createElement(ToolDetails, {
      toolCall: asToolCall('perm-deny-user-rule', 'Write', { file_path: '/etc/hosts', content: 'x' }, userDenyResult),
    }));
    expect(markup).toContain('was blocked by one of your permission rules and was not run');
    expect(markup).toContain('User-level permission rules');
    expect(markup).not.toContain('Blocked by your permission deny rule');
    expect(markup).not.toContain('View original error');
    expect(markup).not.toMatch(/[\u4e00-\u9fff]/);
  });
});

describe('内置安全规则硬拒的人话卡片（真实 executor 结果）', () => {
  let safetyResult: ToolExecutionResult;

  beforeAll(() => {
    getProtocolRegistry();
  });
  beforeEach(() => {
    resetPolicyEngine();
    resetPermissionModeManager();
    getToolCache().clear();
  });
  afterEach(() => {
    resetPolicyEngine();
    resetPermissionModeManager();
  });

  // 只读探测不落盘：deny 发生在任何文件访问之前（同 guardFabricGate.builtinDeny 的 executor 用例）。
  const sshProbe = () => path.join(os.homedir(), '.ssh', 'id_rsa');
  const runOnce = async () => {
    safetyResult = await executeRealDeny('Read', { file_path: sshProbe() });
    expect(safetyResult.success).toBe(false);
    expect(safetyResult.error).toContain('Blocked by built-in safety rule (Block SSH key access)');
    expect(safetyResult.metadata?.hostReason).toMatchObject({ code: HostReasonCode.PermissionDeniedSafetyRule });
  };

  it('zh：说清是 Neo 的内置安全底线、没执行、给出替代出路', async () => {
    await runOnce();
    const humanized = humanizeToolError(safetyResult.error, 'Read', zh, safetyResult.metadata);
    expect(humanized?.summary).toContain('触碰了 Neo 的内置安全底线，已被拦截，没有执行');
    expect(humanized?.detail).toContain('工作文件夹内操作');
    expect(`${humanized?.summary ?? ''}${humanized?.detail ?? ''}`)
      .not.toMatch(/Blocked by built-in|Do not retry|workspace\/project/i);

    const reason = humanizeToolFailureReason(asToolCall('t', 'Read', {}, safetyResult), zh);
    expect(reason).toContain('不会代做');
    expect(reason).toContain('工作文件夹内操作');
    expect(reason).not.toMatch(/Blocked by built-in/i);
  });

  it('en：same wording contract, no CJK leaks into the English card', async () => {
    await runOnce();
    const humanized = humanizeToolError(safetyResult.error, 'Read', en, safetyResult.metadata);
    expect(humanized?.summary).toContain('built-in safety rules and was blocked; it did not run');
    expect(humanized?.detail).toContain('workspace folder instead');
    expect(`${humanized?.summary ?? ''}${humanized?.detail ?? ''}`).not.toMatch(/[\u4e00-\u9fff]/);

    const reason = humanizeToolFailureReason(asToolCall('t', 'Read', {}, safetyResult), en);
    expect(reason).toContain('workspace folder instead');
    expect(reason).not.toMatch(/[\u4e00-\u9fff]/);
  });

  it('zh ToolDetails：登记表文案上卡，无英文原句、无「查看原始报错」开关', async () => {
    await runOnce();
    i18nState.lang = 'zh';
    const markup = renderToStaticMarkup(React.createElement(ToolDetails, {
      toolCall: asToolCall('perm-deny-safety-rule', 'Read', { file_path: sshProbe() }, safetyResult),
    }));
    expect(markup).toContain('触碰了 Neo 的内置安全底线，已被拦截，没有执行');
    expect(markup).toContain('工作文件夹内操作');
    expect(markup).not.toContain('Blocked by built-in safety rule');
    expect(markup).not.toContain('SSH private key access is not allowed');
    expect(markup).not.toContain('查看原始报错');
  });

  it('en ToolDetails：registered copy renders, raw error hidden, no CJK', async () => {
    await runOnce();
    i18nState.lang = 'en';
    const markup = renderToStaticMarkup(React.createElement(ToolDetails, {
      toolCall: asToolCall('perm-deny-safety-rule', 'Read', { file_path: sshProbe() }, safetyResult),
    }));
    // markup 里撇号被转义成 &#x27;，断言避开撇号本体。
    expect(markup).toContain('built-in safety rules and was blocked; it did not run');
    expect(markup).toContain('workspace folder instead');
    expect(markup).not.toContain('Blocked by built-in safety rule');
    expect(markup).not.toContain('View original error');
    expect(markup).not.toMatch(/[\u4e00-\u9fff]/);
  });
});

describe('ask 拒绝（真人点拒审批卡）的人话卡片（真实 executor 结果）', () => {
  let askDeniedResult: ToolExecutionResult;
  let approvalAsked: number;

  beforeAll(() => {
    getProtocolRegistry();
  });
  beforeEach(() => {
    resetPolicyEngine();
    resetPermissionModeManager();
    getToolCache().clear();
    approvalAsked = 0;
  });
  afterEach(() => {
    resetPolicyEngine();
    resetPermissionModeManager();
  });

  // 写 $HOME 下（工作区外、不在任何硬拒名单）→ 真实走到审批；审批回调回裸 false =
  // 真人点拒（旧契约语义：bare boolean false 记 denialSource 'user'）。
  const runOnce = async () => {
    askDeniedResult = await executeRealDeny(
      'Write',
      { file_path: path.join(os.homedir(), `neo-ask-deny-probe-${process.pid}.txt`), content: 'x' },
      async () => {
        approvalAsked += 1;
        return false;
      },
    );
    expect(askDeniedResult.success).toBe(false);
    // 确实问过审批（走的是 ask 出口，不是又一条硬拒）。
    expect(approvalAsked).toBe(1);
    // 夹具就是真实串：ask-denied 出口的 error 与 metadata（failureCode + hostReason）。
    expect(askDeniedResult.error).toContain('Permission denied by user');
    expect(askDeniedResult.metadata?.hostReason).toMatchObject({ code: HostReasonCode.PermissionDeniedByUser });
    expect(askDeniedResult.metadata?.failureCode).toBe(AgentFailureCode.PermissionDenied);
  };

  it('zh：header 与展开卡都是登记表文案，无英文原句', async () => {
    await runOnce();
    const humanized = humanizeToolError(askDeniedResult.error, 'Write', zh, askDeniedResult.metadata);
    expect(humanized?.summary).toContain('你拒绝了');
    expect(humanized?.summary).toContain('写入');
    expect(humanized?.detail).toContain('审批被拒绝');
    expect(`${humanized?.summary ?? ''}${humanized?.detail ?? ''}`)
      .not.toMatch(/Permission denied|denied by the user|do not retry/i);

    const reason = humanizeToolFailureReason(asToolCall('t', 'Write', {}, askDeniedResult), zh);
    expect(reason).toContain('审批被拒绝');
    expect(reason).not.toMatch(/Permission denied/i);
  });

  it('en：same wording contract, no CJK leaks into the English card', async () => {
    await runOnce();
    const humanized = humanizeToolError(askDeniedResult.error, 'Write', en, askDeniedResult.metadata);
    expect(humanized?.summary).toContain('You declined');
    expect(humanized?.detail).toContain('The approval was denied');
    expect(`${humanized?.summary ?? ''}${humanized?.detail ?? ''}`).not.toMatch(/[\u4e00-\u9fff]/);

    const reason = humanizeToolFailureReason(asToolCall('t', 'Write', {}, askDeniedResult), en);
    expect(reason).toContain('The approval was denied');
    expect(reason).not.toMatch(/[\u4e00-\u9fff]/);
  });

  it('zh ToolDetails：登记表文案上卡，无英文原句、无「查看原始报错」开关', async () => {
    await runOnce();
    i18nState.lang = 'zh';
    const markup = renderToStaticMarkup(React.createElement(ToolDetails, {
      toolCall: asToolCall('perm-ask-deny', 'Write', { file_path: '~/neo-probe.txt', content: 'x' }, askDeniedResult),
    }));
    expect(markup).toContain('你拒绝了');
    expect(markup).toContain('审批被拒绝');
    expect(markup).not.toContain('Permission denied by user');
    expect(markup).not.toContain('查看原始报错');
  });

  it('en ToolDetails：registered copy renders, raw error hidden, no CJK', async () => {
    await runOnce();
    i18nState.lang = 'en';
    const markup = renderToStaticMarkup(React.createElement(ToolDetails, {
      toolCall: asToolCall('perm-ask-deny', 'Write', { file_path: '~/neo-probe.txt', content: 'x' }, askDeniedResult),
    }));
    expect(markup).toContain('You declined');
    expect(markup).toContain('The approval was denied');
    expect(markup).not.toContain('Permission denied by user');
    expect(markup).not.toContain('View original error');
    expect(markup).not.toMatch(/[\u4e00-\u9fff]/);
  });
});


describe('denial recovery sentence in the real chat detail row', () => {
  // 断言面（N-FIX-DENY-LOCKOUT-SURVIVES-EXPLICIT-REQUEST-FU1 ②）：出口句上卡的同时，
  // 裸工具名 / 内部 code / 英文原句 / 通用兜底句（toolStepVerbs 的 rawFailureCodeFallback：
  // zh「这一步没有成功，展开可查看详情」/ en "This step did not succeed; expand for details"）
  // 一个都不许出现在卡片或折叠摘要里。
  const bannedTexts = [
    'calendar_create_event',
    'TOOL_DISABLED_FOR_RUN',
    'The user just declined',
    '这一步没有成功',
    '展开可查看详情',
    'expand for details',
    'This step did not succeed',
  ] as const;

  it.each([
    ['zh', '你刚才拒绝了这类操作。请在新消息里再告诉 Neo 要做什么，确认卡片就会重新出现。'],
    ['en', 'You declined this kind of action. Tell Neo what you want in a new message to bring the approval card back.'],
  ] as const)('%s explains the new-message exit even when the model stays silent', async (language, sentence) => {
    resetPolicyEngine();
    resetPermissionModeManager();
    const { getDenialRegistry } = await import('../../../src/host/security/denialRegistry');
    getDenialRegistry().clearAll();
    const executor = new ToolExecutor({ workingDirectory: os.tmpdir(), requestPermission: async () => ({ approved: false, denialSource: 'user' }) });
    executor.setAuditEnabled(false);
    const options = { sessionId: 'sticky-row-copy', sourceMessageId: 'same-user-message' };
    await executor.execute('Bash', { command: 'find . -name draft -delete' }, options);
    const result = await executor.execute('Bash', { command: 'find . -name draft -delete' }, options);
    expect(result.metadata?.hostReason).toMatchObject({ code: HostReasonCode.PermissionSkippedAfterUserDenial });
    i18nState.lang = language;
    const markup = renderToStaticMarkup(React.createElement(ToolDetails, {
      toolCall: asToolCall('sticky-refusal', 'Bash', {}, result),
    }));
    expect(markup).toContain(sentence);
    for (const banned of bannedTexts) expect(markup).not.toContain(banned);
    const folded = humanizeToolFailureReason(asToolCall('sticky-refusal', 'Bash', {}, result), language === 'zh' ? zh : en);
    for (const banned of bannedTexts) expect(folded).not.toContain(banned);
    process.stdout.write(`sticky-row-${language}: ${markup}\nfolded-sticky-${language}: ${folded}\n`);
    getDenialRegistry().clearAll();
  });
});

describe('turn-disabled tool bounce in the real chat detail row', () => {
  // 断言面（N-FIX-DENY-LOCKOUT-SURVIVES-EXPLICIT-REQUEST-FU1 ③）：拒绝行只出
  // 「新消息里再告诉 Neo」的出口句，不出裸工具名 / 内部 code / 通用兜底句。
  const bannedTexts = [
    'calendar_create_event',
    'TOOL_DISABLED_FOR_RUN',
    'The user just declined',
    '这一步没有成功',
    '展开可查看详情',
    'expand for details',
    'This step did not succeed',
  ] as const;

  // 连接器工具只在 darwin 注册进 protocol registry（modules/index.ts 的 platform 分支）。
  // 钉住平台并重注册，Linux CI 也解析得到 calendar_create_event（钉法同
  // tests/unit/tools/toolExecutor.connectorFollowup.test.ts）；本组在文件末尾，
  // 重注册不影响前面已跑完的组。
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  beforeAll(() => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    resetProtocolRegistry();
    getProtocolRegistry();
  });
  // 还原要传「完整描述符」本体（value/writable/enumerable/configurable 一次归位），
  // 不是把它包进 { value: … } —— 包了会把描述符对象当成平台串写给同 worker 的后续文件。
  afterAll(() => {
    Object.defineProperty(process, 'platform', realPlatform);
  });

  it.each([
    ['zh', '请在新消息里再告诉 Neo 你想做什么'],
    ['en', 'Tell Neo again in a new message what you want'],
  ] as const)('%s shows a way out instead of the generic fallback', async (language, sentence) => {
    resetPolicyEngine();
    resetPermissionModeManager();
    // 生产入口（③）：真实 ToolExecutor.execute，run 级白名单不含 calendar_create_event
    // → toolExecutor 的 run-policy 兜底闸在审批之前拒绝（formatRunPolicyDenial，
    // metadata.code TOOL_DISABLED_FOR_RUN + bounced: true）。审批回调一叫就炸，
    // 证明拒绝发生在审批之前。
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'tool-bounce-copy-'));
    let result: ToolExecutionResult;
    try {
      const executor = new ToolExecutor({
        workingDirectory: workspace,
        requestPermission: async () => {
          throw new Error('run-policy 拒绝发生在审批之前，审批回调不该被叫起');
        },
      });
      executor.setAuditEnabled(false);
      result = await executor.execute(
        'calendar_create_event',
        { title: 'Team sync', start_ms: 1794956400000, end_ms: 1794958200000 },
        { sessionId: 'disabled-row-copy', allowedToolNames: ['Read', 'Write', 'Bash'] },
      );
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
    expect(result.success).toBe(false);
    // 夹具就是真实串：run-policy 闸的 error 与 metadata（toolExecutor.ts 拒绝出口）。
    expect(result.error).toContain("calendar_create_event is not in this turn's tool list");
    expect(result.metadata?.code).toBe('TOOL_DISABLED_FOR_RUN');
    expect(result.metadata?.bounced).toBe(true);
    i18nState.lang = language;
    const markup = renderToStaticMarkup(React.createElement(ToolDetails, {
      toolCall: asToolCall('disabled-row', 'calendar_create_event', { title: 'Team sync' }, result),
    }));
    expect(markup).toContain(sentence);
    for (const banned of bannedTexts) expect(markup).not.toContain(banned);
    const folded = humanizeToolFailureReason(asToolCall('disabled-row', 'calendar_create_event', {}, result), language === 'zh' ? zh : en);
    expect(folded).toContain(sentence);
    for (const banned of bannedTexts) expect(folded).not.toContain(banned);
    process.stdout.write(`disabled-row-${language}: ${markup}\nfolded-${language}: ${folded}\n`);
  });
});

describe('platform pin leaves no residue for later files in the same worker', () => {
  // 回归（Rework r1 / ai-review）：afterAll 曾把整个属性描述符对象当成 value 写回
  // process.platform，导致同 worker 的后续测试拿到对象，平台判断全部失败。
  // 本组排在平台钉组之后：它一还原失真，这里立刻红。
  it('process.platform is the real platform string after the bounce group restored it', () => {
    expect(process.platform).toBe(fileLoadPlatform);
    expect(typeof process.platform).toBe('string');
    expect(['darwin', 'linux', 'win32']).toContain(process.platform);
  });
});

describe('denial copy regressions for completed read-only rejection and private rules', () => {
  beforeEach(() => { resetPolicyEngine(); resetPermissionModeManager(); getToolCache().clear(); });
  afterEach(() => { resetPolicyEngine(); resetPermissionModeManager(); });

  it('distinguishes an actual read-only rejection from automatic fail-closed', async () => {
    const make = (source: 'user' | 'no-approval-ui') => new ToolExecutor({
      workingDirectory: os.tmpdir(), permissionModeOverride: 'readOnly',
      requestPermission: async () => ({ approved: false, denialSource: source }),
    });
    const args = { file_path: path.join(os.tmpdir(), `neo-denial-${process.pid}.md`), content: 'meeting actions' };
    const denied = await make('user').execute('Write', args, { sessionId: 'read-only-user' });
    expect(denied.metadata?.denialSource).toBe('user');
    for (const [language, t] of [['zh', zh], ['en', en]] as const) {
      const humanized = humanizeToolError(denied.error, 'Write', t, denied.metadata);
      expect(humanized?.summary).toContain(language === 'zh' ? '你拒绝了' : 'You declined');
      expect(humanized?.detail).toBe(t.agentError.hostReasons[HostReasonCode.PermissionDeniedByUser].detail);
      expect(humanizeToolFailureReason(asToolCall('readonly', 'Write', args, denied), t)).toBe(humanized?.detail);
      i18nState.lang = language;
      const markup = renderToStaticMarkup(React.createElement(ToolDetails, { toolCall: asToolCall('readonly', 'Write', args, denied) }));
      expect(markup).toContain(humanized?.detail);
      expect(markup).not.toContain('needs confirmation in read-only exploration mode');
      expect(markup).not.toContain('只读探索模式下，写入了一个文件需要确认');
    }
    const automatic = await make('no-approval-ui').execute('Write', args, { sessionId: 'read-only-automatic' });
    expect(automatic.metadata?.denialSource).toBe('no-approval-ui');
    expect(humanizeToolError(automatic.error, 'Write', zh, automatic.metadata)?.summary).not.toContain('你拒绝了');
  });

  it('never sends a matching private user rule or path as model-facing text', async () => {
    const target = path.join(os.tmpdir(), `neo-private-rule-${process.pid}`, 'meeting.md');
    getPolicyEngine().loadUserRules({ deny: [`Write(${path.dirname(target)}/**)`] }, 'user-ui');
    const result = await executeRealDeny('Write', { file_path: target, content: 'meeting actions' });
    expect(result.metadata?.hostReason).toMatchObject({ code: HostReasonCode.PermissionDeniedUserRule });
    const visible = modelVisibleToolOutput(result);
    expect(visible).toContain('Blocked by your permission deny rule');
    expect(visible).toMatch(/do not retry/i);
    expect(visible).toContain('Settings');
    expect(visible).toContain('Do not repeat absolute paths, tool names, or rule patterns in the user-facing reply.');
    expect(visible).not.toContain(path.dirname(target));
    expect(visible).not.toContain('Write(');
    const serialized = serializeToolResultsForModel([{ ...result, toolCallId: 'rule-denied' }]);
    expect(serialized).not.toContain(path.dirname(target));
    expect(serialized).not.toContain('Write(');
    expect(JSON.stringify(result.metadata?.hostReason)).not.toContain(path.dirname(target));
    const oldReason = { code: HostReasonCode.PermissionDeniedUserRule, modelText: result.error, metadata: { toolName: 'Write' } };
    const restored = { ...result, toolCallId: 'old-rule', metadata: { hostReason: oldReason } };
    expect(modelVisibleToolOutput(restored)).not.toContain(path.dirname(target));
    expect(serializeToolResultsForModel([restored])).not.toContain(path.dirname(target));
    expect(humanizeToolError(result.error, 'Write', en, result.metadata)?.summary).not.toContain('Wrote a file');
    expect(humanizeToolError(result.error, 'Write', zh, result.metadata)?.summary).not.toContain('写入了一个文件');
  });

  it.each(['Write', 'Read', 'Edit', 'Bash', 'WebSearch'])('renders a natural Chinese denial for %s', (toolName) => {
    const metadata = { hostReason: { code: HostReasonCode.PermissionDeniedByUser, modelText: 'declined', metadata: { toolName } } };
    const summary = humanizeToolError(undefined, toolName, zh, metadata)?.summary ?? '';
    expect(summary).toContain('你拒绝了');
    expect(summary).not.toMatch(/你拒绝了[^，。]*了/);
  });
});

describe('连接器操作设为「阻止」的结果卡（真实 executor 结果，N-CONNECTOR-PRESET-BLOCK-EXPLAIN）', () => {
  // 卡片指回连接器页那个开关（能力中心 > 连接器 > 邮件、「发送邮件」、「阻止」），不再指「设置 → 权限与安全」。
  // 连接器工具只在 darwin 注册；钉法与还原同上面的 bounce 组（还原传完整描述符本体）。
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  beforeAll(() => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    resetProtocolRegistry();
    getProtocolRegistry();
  });
  afterAll(() => {
    Object.defineProperty(process, 'platform', realPlatform);
  });
  beforeEach(() => {
    resetPolicyEngine();
    resetPermissionModeManager();
    getToolCache().clear();
    // 连接器页 setConnectorPreset(Block) 存的就是 permissions.deny 里的裸工具名。
    getPolicyEngine().loadUserRules({ deny: ['mail_send'] }, 'user-ui');
  });
  afterEach(() => {
    resetPolicyEngine();
    resetPermissionModeManager();
  });

  const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
  const banned = ['mail_send', 'Permissions &amp; security', 'Permissions & security', '权限与安全', 'Blocked by', 'User deny', '查看原始报错', 'View original error'];

  it.each([
    ['zh', zh, '「发送邮件」已设为「阻止」，没有执行',
      '你在「能力中心 > 连接器 > 邮件」里把「发送邮件」设为了「阻止」。想继续的话，请把它改成「每次询问」，再让 Neo 重试。'],
    ['en', en, '"Send an email" is set to "Block", so it did not run',
      'You set "Send an email" to "Block" in Capability Hub > Connectors > Mail. To go ahead, change it to "Ask every time", then ask Neo to try again.'],
  ] as const)('%s：header、折叠原因与展开卡都点名操作、阻止档与连接器入口', async (language, t, summary, detail) => {
    const args = { to: ['me@example.test'], subject: 'Fwd', body: 'hi' };
    const result = await executeRealDeny('mail_send', args);
    expect(result.success).toBe(false);
    expect(result.metadata?.hostReason).toMatchObject({ code: HostReasonCode.PermissionDeniedUserRule, metadata: { toolName: 'mail_send' } });

    const humanized = humanizeToolError(result.error, 'mail_send', t, result.metadata);
    expect(humanized?.summary).toBe(summary);
    expect(humanized?.detail).toBe(detail);
    expect(humanizeToolFailureReason(asToolCall('mail-block', 'mail_send', args, result), t)).toBe(detail);

    i18nState.lang = language;
    const markup = renderToStaticMarkup(React.createElement(ToolDetails, {
      toolCall: asToolCall('mail-block', 'mail_send', args, result),
    }));
    expect(markup).toContain(escapeHtml(detail));
    for (const text of banned) expect(markup).not.toContain(text);
    if (language === 'en') expect(markup).not.toMatch(/[一-鿿]/);
    process.stdout.write(`connector-block-card-${language}: ${summary} | ${detail}\n`);
  });

  it.each([
    ['zh', zh, '你在「能力中心 > 连接器 > 邮件」里把「发送邮件」设为了「阻止」，所以这一步没有执行；改成「每次询问」后，下次运行到这一步会停下来请你批准。'],
    ['en', en, 'You set "Send an email" to "Block" in Capability Hub > Connectors > Mail, so this step did not run; after you change it to "Ask every time", the next run will pause at this step and wait for your approval.'],
  ] as const)('%s：定时任务会话里被「阻止」，卡片说改完后下次运行会停下来请你批准，不叫用户再让 Neo 重试', async (language, t, detail) => {
    // sessionManager 给 cron/heartbeat 会话打的同一个标记；executeRealDeny 用的会话就是它。
    getPermissionModeManager().markUnattendedApprovalDegrade('perm-deny-copy');
    const args = { to: ['me@example.test'], subject: 'Summary', body: 'hi' };
    const result = await executeRealDeny('mail_send', args);
    expect(result.metadata?.hostReason).toMatchObject({ metadata: { toolName: 'mail_send', connectorPresetBlock: 'unattended' } });
    const humanized = humanizeToolError(result.error, 'mail_send', t, result.metadata);
    expect(humanized?.detail).toBe(detail);
    expect(humanizeToolFailureReason(asToolCall('mail-block-cron', 'mail_send', args, result), t)).toBe(detail);
    i18nState.lang = language;
    const markup = renderToStaticMarkup(React.createElement(ToolDetails, {
      toolCall: asToolCall('mail-block-cron', 'mail_send', args, result),
    }));
    expect(markup).toContain(escapeHtml(detail));
    expect(markup).not.toMatch(/再让 Neo 重试|ask Neo to try again/);
    for (const text of banned) expect(markup).not.toContain(text);
  });

  it('其他用户规则命中发送邮件（一句话规则「永不」）：不是连接器页开关，卡片仍指「设置 → 权限与安全」', async () => {
    resetPolicyEngine();
    getPolicyEngine().loadUserRules({ nlRules: [{ behavior: 'deny', rule: 'mail_send' }] }, 'user-ui');
    const result = await executeRealDeny('mail_send', { to: ['me@example.test'], subject: 'Fwd', body: 'hi' });
    expect(result.metadata?.hostReason).toMatchObject({ code: HostReasonCode.PermissionDeniedUserRule });
    const zhCopy = humanizeToolError(result.error, 'mail_send', zh, result.metadata);
    const enCopy = humanizeToolError(result.error, 'mail_send', en, result.metadata);
    expect(zhCopy?.detail).toContain('权限与安全');
    expect(enCopy?.detail).toContain('Permissions & security');
    expect(`${zhCopy?.summary}${zhCopy?.detail}${enCopy?.summary}${enCopy?.detail}`).not.toMatch(/能力中心|Capability Hub|设为了「阻止」/);
  });
});
