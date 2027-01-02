import { UNATTENDED_TRUST_NOTICE } from '../../../../src/shared/unattendedTrust';
// ============================================================================
// Role Proactivity Tests — 醒来循环 / 预算护栏 / 空产物守卫 / event 触发链
// ============================================================================
//
// 确定性覆盖（不依赖模型行为）。E2E（scripts/acceptance/role-proactivity-e2e.ts）
// 中 AC5 的 event 全链路依赖模型 spawn compliance（mimo 实测不稳定），
// event 触发链的胶水逻辑在这里用单测兜底。

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs/promises';
import * as path from 'path';
import os from 'os';

const mockConfigDir = vi.hoisted(() => ({ dir: '' }));
// 有状态：getExecutionTopology 返回 setExecutionTopology 设过的值（默认 'main'，同 toolExecutor）。
const mockOrchestrator = vi.hoisted(() => {
  const state = { topology: 'main' as string };
  return {
    state,
    sendMessage: vi.fn(),
    cancel: vi.fn(async () => undefined),
    setExecutionTopology: vi.fn((t: string) => { state.topology = t; }),
    getExecutionTopology: vi.fn(() => state.topology),
  };
});
const mockDb = vi.hoisted(() => ({ appendUsageRecord: vi.fn() }));
vi.mock('../../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => mockDb,
}));
const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
const mockSessionManager = vi.hoisted(() => ({
  getCurrentSessionId: vi.fn(() => null),
  getSession: vi.fn(),
  createSession: vi.fn(),
  archiveSession: vi.fn(),
  updateMessage: vi.fn(),
}));
const mockRunRoleWriteBack = vi.hoisted(() => vi.fn(async () => ({ written: [], skipped: [], historyAppended: true })));
// advance→goal run（P4）：Electron 路径用落库事件读 goal 终态。
// 签名对齐真实 SessionEventService.getEventsByType(sessionId, eventType)——0 参箭头会让
// 带参 mockImplementation 撞 TS2345（tsc-tests-ratchet 2026-11-04 返修）。
const mockSessionEvents = vi.hoisted(() => ({
  getEventsByType: vi.fn((_sessionId: string, _eventType: string) => [] as Array<{ eventData?: unknown }>),
}));
const mockSessionAutomation = vi.hoisted(() => ({
  recordCreated: vi.fn(async () => undefined),
  recordEvent: vi.fn(async () => undefined),
}));

vi.mock('../../../../src/host/config/configPaths', () => ({
  getUserConfigDir: () => mockConfigDir.dir,
  getAgentsMdDir: () => ({ user: path.join(mockConfigDir.dir, 'agents') }),
}));

// Match production's unsupported electron alias; notificationService itself stays real.
vi.mock('../../../../src/host/platform', () => ({
  Notification: { isSupported: () => false },
  broadcastToRenderer: vi.fn(),
}));

vi.mock('../../../../src/host/services/infra/logger', () => ({
  createLogger: () => mockLogger,
  logger: mockLogger,
}));

vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => mockSessionManager,
}));

// settings 可变 mock：默认空（= 出厂 silent），各测试按需 opt-in
const mockSettings = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));

vi.mock('../../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ onSettingsUpdated: vi.fn(),
    getSettings: () => mockSettings.value,
    getApiKey: () => '',
  }),
}));

vi.mock('../../../../src/host/services/core/sessionDefaults', () => ({
  resolveSessionDefaultModelConfig: () => ({
    provider: 'xiaomi',
    model: 'mimo-v2.5-pro',
    apiKey: 'test',
    temperature: 0.7,
    maxTokens: 4096,
  }),
}));

vi.mock('../../../../src/host/task', () => ({
  getTaskManager: () => ({
    getOrCreateCurrentOrchestrator: () => mockOrchestrator,
    setWorkingDirectory: vi.fn(),
    cleanup: vi.fn(),
  }),
}));

vi.mock('../../../../src/host/services/roleAssets/roleWriteBack', () => ({
  runRoleWriteBack: mockRunRoleWriteBack,
}));

vi.mock('../../../../src/host/services/sessionAutomation', () => ({
  getSessionAutomationService: () => mockSessionAutomation,
}));

vi.mock('@host/session/sessionEventService', () => ({
  getSessionEventService: () => mockSessionEvents,
}));

// agentRegistry：测试角色无 frontmatter 配置 → 走 settings / 出厂默认
vi.mock('../../../../src/host/agent/agentRegistry', () => ({
  resolveAgent: () => undefined,
}));
const mockCapabilities = vi.hoisted(() => vi.fn(async () => ({ items: [] })));
// 能力中心：默认无已连接源（外部增量段不进 prompt；带源行为见 roleWakeFindWork.test.ts）
vi.mock('../../../../src/host/services/capabilities/capabilityCenterService', () => ({
  getCapabilityCenterService: () => ({ listCapabilities: mockCapabilities }),
}));

// hooks：RoleWake 事件 fire-and-forget，测试中不关心
vi.mock('../../../../src/host/hooks', () => ({
  createHookManager: () => ({
    initialize: vi.fn(),
    hasHooksFor: () => false,
    triggerRoleWake: vi.fn(),
  }),
}));

import {
  buildWakePrompt,
  wakeRole,
  recordRoleParticipation,
  triggerEventWakes,
  countWakesToday,
  parseWakeDecision,
  resolveRoleProactivityConfig,
  cadenceForConfig,
  isWithinQuietHours,
} from '../../../../src/host/services/roleAssets/roleProactivity';
import {
  formatTopicPreferencePrompt,
  parseWakeRationale,
  stripWakeMarkup,
  topicExcludeHits,
} from '../../../../src/host/services/roleAssets/wakeRationale';
import { sanitizeTopicList } from '../../../../src/shared/roleTopicList';
import { ensureRoleAssetDirs, appendRoleHistory, loadRoleHistory } from '../../../../src/host/services/roleAssets/roleAssetService';
import { getRoleDir, getRoleHistoryPath } from '../../../../src/host/services/roleAssets/roleAssetPaths';
import { listWakeProposals } from '../../../../src/host/services/roleAssets/roleWakeFindWork';
import { readWakeLedgerRows } from '../../../../src/host/services/roleAssets/roleWakeLedger';
import { ROLE_ASSETS, ROLE_PROACTIVITY } from '../../../../src/shared/constants';
import { getBudgetService, initBudgetService, resolveBudgetScope, type BudgetScope } from '../../../../src/host/services/core/budgetService';

import { notificationService } from '../../../../src/host/services/infra/notificationService';

const RESEARCHER = '研究员';
const TODAY = new Date().toISOString().slice(0, 10);

/** 把假时钟冻到 TODAY 当天的指定时刻（不写死日期：履历按真实时钟播种，跨天错开会让预算护栏静默失效）。 */
function freezeClockAt(hhmm: string): void {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(`${TODAY}T${hhmm}:00`));
}

/** 让 mock 会话管理器返回一次"模型醒来产出" */
function primeWakeRun(decision: string, sessionId = 'wake-session-1'): void {
  mockSessionManager.createSession.mockResolvedValue({ id: sessionId, workingDirectory: undefined });
  mockSessionManager.getSession.mockResolvedValue({
    id: sessionId,
    messages: [
      { id: 'm1', role: 'user', content: 'wake prompt', timestamp: 1 },
      { id: 'm2', role: 'assistant', content: `检查完毕。<decision>${decision}</decision>`, timestamp: 2 },
    ],
  });
  mockOrchestrator.sendMessage.mockResolvedValue(undefined);
}

/** 给角色预埋一条产物履历（绕过空产物守卫） */
async function seedProductHistory(roleId: string): Promise<void> {
  await appendRoleHistory(roleId, {
    date: TODAY,
    artifactLabel: '调研报告',
    artifactRef: '/tmp/report.md',
    summary: '完成初稿',
  });
}

// Captured from origin/main e720f6fbe before changing the prompt builders.
const originalWake = {
  cadence: `你被定时唤醒。这不是用户发来的消息，用户现在不在。

你的任务：
1. 读你的工作履历（上面角色资产注入块里），找出你经手过的产物
2. 逐个检查这些产物的现状（文件还在吗、内容有没有需要跟进的）
3. 四选一决策并执行：
   - 【推进 advance】产物有明确的下一步：
       · 履历或产物里出现 TODO 时，先核实状态和归属。孤立的 TODO、自然语言描述或已完成的事项都不能作为推进依据。仅在确认有明确、未完成且属于你的下一步时，才可选择 advance，并给出以下目标提案：
           <goal>用一句话写清要达成什么</goal>
           <verify>验收用的 shell 命令，退出码 0 即达成（能写就写，写不出可省略）</verify>
   - 【汇报 report】发现了值得用户知道的变化/问题 → 写简报
   - 【建议 suggest】有改进想法但需要用户拍板 → 列出建议
   - 【沉默 silence】检查完没有值得说的 → 直接结束（沉默是合法结果，不要为了显得有用而硬找话说）
4. 回复末尾必须带决策标记，格式：<decision>advance</decision> 或 <decision>report</decision> 或 <decision>suggest</decision> 或 <decision>silence</decision>
5. 若决策是 report 或 suggest，末尾还必须带：
   <rationale>为什么现在值得打扰用户，最多两句。必须来自你实际检查到的履历或产物，不许事后编。</rationale>
   <evidence>依据：会话 / 文件 / 记忆条目的引用；没有就留空</evidence>
6. 每种决策末尾都加一句 <rationale>本次决策的理由</rationale>（已写理由就不要重复），并紧接 <basis>id1,id2</basis>。
   只填决策实际依据的外部对象原始编号，用逗号分隔。邮件列表或正文的 #编号 写成 mail:编号；日历列表的 uid 写成 calendar:原样uid。
   没有外部依据就写 <basis></basis>。不要编造编号，不要把编号和标签写进给用户看的正文。

预算约束：你最多有 15 轮工具调用，超出会被强制结束，重要的事先做。`,
  event: `你被任务结束事件唤醒。这不是用户发来的消息，用户现在不在。

你的任务：
1. 读你的工作履历（上面角色资产注入块里），找出你经手过的产物
2. 逐个检查这些产物的现状（文件还在吗、内容有没有需要跟进的）
3. 四选一决策并执行：
   - 【推进 advance】产物有明确的下一步：
       · 履历或产物里出现 TODO、未完成待办、"下一步需要"、可验证的本地修复/创建/修改动作时，必须选择 advance
       · 一步就能做完 → 直接做，做完汇报
       · 需要多步推进（修复+验证、重构+测试等）→ 不要自己零散地做，改为给出一个目标提案，
         系统会为它发起一个带完成判定的正式 goal run（干完必须过验证闸才算数）：
           <goal>用一句话写清要达成什么</goal>
           <verify>验收用的 shell 命令，退出码 0 即达成（能写就写，写不出可省略）</verify>
   - 【汇报 report】发现了值得用户知道的变化/问题 → 写简报
   - 【建议 suggest】有改进想法但需要用户拍板 → 列出建议
   - 【沉默 silence】检查完没有值得说的 → 直接结束（沉默是合法结果，不要为了显得有用而硬找话说）
4. 回复末尾必须带决策标记，格式：<decision>advance</decision> 或 <decision>report</decision> 或 <decision>suggest</decision> 或 <decision>silence</decision>
5. 若决策是 report 或 suggest，末尾还必须带：
   <rationale>为什么现在值得打扰用户，最多两句。必须来自你实际检查到的履历或产物，不许事后编。</rationale>
   <evidence>依据：会话 / 文件 / 记忆条目的引用；没有就留空</evidence>
6. 每种决策末尾都加一句 <rationale>本次决策的理由</rationale>（已写理由就不要重复），并紧接 <basis>id1,id2</basis>。
   只填决策实际依据的外部对象原始编号，用逗号分隔。邮件列表或正文的 #编号 写成 mail:编号；日历列表的 uid 写成 calendar:原样uid。
   没有外部依据就写 <basis></basis>。不要编造编号，不要把编号和标签写进给用户看的正文。

预算约束：你最多有 15 轮工具调用，超出会被强制结束，重要的事先做。

本次唤醒的额外上下文：
已完成需求清单。`,
  goal: `你之前巡检产物时判定需要多步推进，现进入 goal 模式正式执行这个目标：
创建 DONE.md 标记完成

系统会在你申请完成时独立验证，过不了会要求你继续。请一步步推进直到目标真正达成。`,
};
// r3: the wake body and the stored work history stay Chinese; a pasted citation would show Chinese in the
// English UI's "Why" note, so the rule asks for a restatement of system-written notes.
const historyRestatement = 'Internal notes such as the work history may be written in another language: when you rely on one in the message body, <rationale> or <evidence>, restate in English what it records instead of pasting its wording.';
const englishSuffix = [
  '', '',
  'Write everything the user will read in English: the message body and the contents of <rationale>, <evidence>, <goal> and proposal cards.',
  historyRestatement,
  'Exception: if the user saved a reply-language preference in Settings, use that preference.',
  'Keep all tags and the decision words silence, report, suggest and advance exactly as given, and keep <verify> a shell command.',
  'Name a source you could not read as "Not read: <source name>", followed by the reason.',
].join('\n');

describe('roleProactivity', () => {
  beforeEach(async () => {
    mockConfigDir.dir = await fs.mkdtemp(path.join(os.tmpdir(), 'role-proactivity-'));
    await ensureRoleAssetDirs(RESEARCHER);
    // 出厂默认 silent（opt-in）：醒来循环类测试通过 settings 显式开启每日简报档
    mockSettings.value = { roleAssets: { proactivity: { defaultLevel: 'daily' } } };
    vi.clearAllMocks();
    mockSessionAutomation.recordCreated.mockClear();
    mockSessionAutomation.recordEvent.mockClear();
    mockOrchestrator.state.topology = 'main';
  });

  afterEach(async () => {
    await fs.rm(mockConfigDir.dir, { recursive: true, force: true });
  });

  // 配置解析与决策解析

  describe('配置与决策解析', () => {
    it('出厂默认（无任何配置）为静默档：功能默认关闭，opt-in', async () => {
      mockSettings.value = {};
      const config = await resolveRoleProactivityConfig(RESEARCHER);
      expect(config.level).toBe('silent');
      expect(cadenceForConfig(config)).toBeNull();
    });

    it('settings 全局默认开启每日简报档后生效', async () => {
      const config = await resolveRoleProactivityConfig(RESEARCHER);
      expect(config.level).toBe('daily');
      expect(cadenceForConfig(config)).toBe(ROLE_PROACTIVITY.DAILY_BRIEF_CRON);
    });

    it('settings per-role 覆盖优先于全局默认', async () => {
      mockSettings.value = {
        roleAssets: {
          proactivity: {
            defaultLevel: 'daily',
            roles: {
              [RESEARCHER]: {
                level: 'realtime',
                cadence: '0 0 */6 * * *',
                quietHours: { start: '22:00', end: '08:00' },
              },
            },
          },
        },
      };
      const config = await resolveRoleProactivityConfig(RESEARCHER);
      expect(config.level).toBe('realtime');
      expect(cadenceForConfig(config)).toBe('0 0 */6 * * *');
      expect(config.quietHours).toEqual({ start: '22:00', end: '08:00' });
    });

    it('silent 档不产生 cadence', () => {
      expect(cadenceForConfig({ level: 'silent' })).toBeNull();
    });

    it('不跨零点免打扰时段：start 当刻算命中，end 当刻算结束', () => {
      const quietHours = { start: '12:00', end: '14:00' };
      expect(isWithinQuietHours(new Date(2026, 6, 23, 11, 59), quietHours)).toBe(false);
      expect(isWithinQuietHours(new Date(2026, 6, 23, 12, 0), quietHours)).toBe(true);
      expect(isWithinQuietHours(new Date(2026, 6, 23, 13, 59), quietHours)).toBe(true);
      expect(isWithinQuietHours(new Date(2026, 6, 23, 14, 0), quietHours)).toBe(false);
    });

    it('跨零点免打扰时段：深夜和次日早晨命中，end 当刻算结束', () => {
      const quietHours = { start: '22:00', end: '08:00' };
      expect(isWithinQuietHours(new Date(2026, 6, 23, 21, 59), quietHours)).toBe(false);
      expect(isWithinQuietHours(new Date(2026, 6, 23, 22, 0), quietHours)).toBe(true);
      expect(isWithinQuietHours(new Date(2026, 6, 23, 23, 59), quietHours)).toBe(true);
      expect(isWithinQuietHours(new Date(2026, 6, 24, 7, 59), quietHours)).toBe(true);
      expect(isWithinQuietHours(new Date(2026, 6, 24, 8, 0), quietHours)).toBe(false);
    });

    it.each(['cadence', 'event'] as const)('%s wake language follows the UI after all context', (trigger) => {
      const summary = trigger === 'event' ? '已完成需求清单。' : undefined;
      mockSettings.value.ui = { language: 'zh' };
      expect(buildWakePrompt(trigger, summary)).toBe(originalWake[trigger]);
      mockSettings.value.ui = { language: 'en' };
      const prompt = buildWakePrompt(trigger, summary);
      expect(prompt).toBe(originalWake[trigger] + englishSuffix);
      expect(prompt).toMatch(ROLE_ASSETS.WAKE_TASK_PROMPT_PATTERN);
    });

    it.each(['cadence', 'event'] as const)('%s wake asks for a restatement of system-written notes in the English UI only', (trigger) => {
      const summary = trigger === 'event' ? 'Run finished.' : undefined;
      mockSettings.value.ui = { language: 'zh' };
      const zh = buildWakePrompt(trigger, summary);
      expect(zh).not.toContain(historyRestatement);
      mockSettings.value.ui = { language: 'en' };
      const en = buildWakePrompt(trigger, summary);
      expect(en).toBe(zh + englishSuffix);
      expect(en.slice(zh.length)).toContain(historyRestatement);
    });

    it('parses English wake text with the original tags', () => {
      const output = 'Review the draft.<rationale>The deadline moved.</rationale><evidence>history.md</evidence><decision>suggest</decision>';
      expect(parseWakeDecision(output)).toBe('suggest');
      expect(parseWakeRationale(output)).toEqual({ rationale: 'The deadline moved.', evidence: 'history', missing: false });
    });

    it('解析四选一决策标记', () => {
      expect(parseWakeDecision('做完了。<decision>advance</decision>')).toBe('advance');
      expect(parseWakeDecision('<decision>silence</decision>')).toBe('silence');
      expect(parseWakeDecision('<decision> REPORT </decision>')).toBe('report');
    });

    it('解析不出决策时保守兜底为汇报', () => {
      expect(parseWakeDecision('没有任何标记的输出')).toBe('report');
    });

    it('解析 rationale/evidence；缺失或格式坏时只记 missing，不编理由', () => {
      expect(parseWakeRationale('<rationale>该提醒周报过期。</rationale><evidence>history.md</evidence>')).toEqual({
        rationale: '该提醒周报过期。',
        evidence: 'history',
        missing: false,
      });
      // 裸路径 evidence 在源头即被压成文件名主干：不带 / 路径、.md、反引号
      expect(parseWakeRationale('<rationale>该提醒周报过期。</rationale><evidence>`workspace/weekly/2026-W46.md`</evidence>')).toEqual({
        rationale: '该提醒周报过期。',
        evidence: '2026-W46',
        missing: false,
      });
      // r2 复判：无空格的「中文+单斜杠缩写」不是路径，原样保留，不被吞段
      expect(parseWakeRationale('<rationale>该提醒周报过期。</rationale><evidence>周会CI/CD流水线两周没跑</evidence>')).toEqual({
        rationale: '该提醒周报过期。',
        evidence: '周会CI/CD流水线两周没跑',
        missing: false,
      });
      expect(parseWakeRationale('没有任何标记的输出')).toEqual({ missing: true });
      expect(parseWakeRationale('<rationale>   </rationale><evidence></evidence>').missing).toBe(true);
      expect(parseWakeRationale('<rationale>未闭合<decision>suggest</decision>').missing).toBe(true);
      const withEmptyEvidence = parseWakeRationale('<rationale>产物还在，需要你拍板下一步。</rationale><evidence></evidence>');
      expect(withEmptyEvidence.missing).toBe(false);
      expect(withEmptyEvidence.rationale).toContain('需要你拍板');
      expect(withEmptyEvidence.evidence).toBeUndefined();
    });

    it('exclude 命中为大小写不敏感子串；空列表不命中', () => {
      expect(topicExcludeHits('建议买一些 Crypto 理财', ['crypto', '八卦'])).toBe(true);
      expect(topicExcludeHits('项目进度正常', ['crypto'])).toBe(false);
      expect(topicExcludeHits('anything', [])).toBe(false);
    });

    it('exclude 短 ASCII 词走整词匹配，避免误伤；中文短词仍按子串', () => {
      expect(topicExcludeHits('DETAILS of the plan', ['AI'])).toBe(false);
      expect(topicExcludeHits('the AI plan', ['AI'])).toBe(true);
      expect(topicExcludeHits('email the team', ['AI'])).toBe(false);
      expect(topicExcludeHits('办公室八卦', ['八卦'])).toBe(true);
    });

    it('话题列表去空白去重，prompt 注入硬约束', () => {
      expect(sanitizeTopicList([' 项目进度 ', '项目进度', 'x'.repeat(80), ''])).toEqual(['项目进度', 'x'.repeat(40)]);
      expect(sanitizeTopicList([' 项目进度 ', '项目进度', 'x'.repeat(80), ''])[1]?.length).toBe(ROLE_PROACTIVITY.TOPIC_MAX_CHARS);
      const block = formatTopicPreferencePrompt({ topicsInclude: ['项目进度'], topicsExclude: ['八卦'] });
      expect(block).toContain('用户想听：项目进度');
      expect(block).toContain('永远别提');
      expect(stripWakeMarkup('正文。<rationale>理由</rationale><decision>suggest</decision>')).toBe('正文。');
    });
  });

  // 醒来循环（设计 §3 八步）

  describe('wakeRole 醒来循环', () => {
    describe('realtime desktop output through notificationService', () => {
      beforeEach(() => {
        vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
        notificationService.clearRecentNotifications();
      });
      afterEach(() => {
        notificationService.clearRecentNotifications();
        vi.unstubAllEnvs();
      });

      it('realtime wakeRole records exactly one notice with the wake session id and dispatch log', async () => {
        mockSettings.value = { roleAssets: { proactivity: { defaultLevel: 'realtime' } } };
        await seedProductHistory(RESEARCHER);
        primeWakeRun('report');
        const result = await wakeRole(RESEARCHER, 'cadence');
        expect(result).toMatchObject({ status: 'completed', decision: 'report', sessionId: 'wake-session-1' });
        expect(notificationService.getRecentNotifications()).toEqual([
          expect.objectContaining({
            type: 'task_complete', sessionId: result.sessionId, delivery: 'dry_run',
            title: `${RESEARCHER} · ${ROLE_PROACTIVITY.WAKE_SESSION_TITLE_PREFIX}`, body: '检查完毕。',
          }),
        ]);
        expect(mockLogger.info).toHaveBeenCalledWith('Notification dispatched', {
          intent: 'task_complete', sessionId: result.sessionId,
        });
      });

      it('realtime notice body is plain text: Markdown syntax is stripped, words kept', async () => {
        mockSettings.value = { roleAssets: { proactivity: { defaultLevel: 'realtime' } } };
        await seedProductHistory(RESEARCHER);
        primeWakeRun('report');
        const md = '## 汇报\n1. **观测数量明显上升**：12 → 18\n2. 看 `栖息点` 与 [报告](https://x.test/a) 的变化' + '。补充说明'.repeat(80);
        mockSessionManager.getSession.mockResolvedValue({ id: 'wake-session-1', messages: [
          { id: 'm2', role: 'assistant', content: `${md}<decision>report</decision>`, timestamp: 2 },
        ] });
        await wakeRole(RESEARCHER, 'cadence');
        const [notice] = notificationService.getRecentNotifications();
        expect(notice.body).not.toMatch(/\*\*|#|`|\]\(/);
        expect(notice.body).toContain('观测数量明显上升：12 → 18');
        expect(notice.body).toMatch(/栖息点 与 报告 的变化/);
        expect(notice.body.length).toBeLessThanOrEqual(ROLE_PROACTIVITY.HISTORY_SUMMARY_MAX_CHARS);
      });

      it.each(['suggest', 'report'] as const)('FB-2119 raw table/path output: %s summary, history and banner are plain text', async (decision) => {
        mockSettings.value = { roleAssets: { proactivity: { defaultLevel: 'realtime' } } };
        await seedProductHistory(RESEARCHER);
        const raw = [
          '巡检完成。检查了我经手的两份周报，没有动任何文件。',
          '',
          '## 实测现状',
          '| 检查项 | 结论 |',
          '|---|---|',
          '| `workspace/weekly/weekly-47.md` | 已更新 |',
          '| `workspace/weekly/weekly-46.md` | 缺少下周计划 |',
          '',
          '---',
          `<decision>${decision}</decision>`,
        ].join('\n');
        mockSessionManager.createSession.mockResolvedValue({ id: 'wake-fb2119', workingDirectory: undefined });
        mockSessionManager.getSession.mockResolvedValue({ id: 'wake-fb2119', messages: [
          { id: 'm-fb', role: 'assistant', content: raw, timestamp: 2 },
        ] });
        mockOrchestrator.sendMessage.mockResolvedValue(undefined);
        const result = await wakeRole(RESEARCHER, 'cadence');
        const historyLine = (await loadRoleHistory(RESEARCHER, 100)).find((line) => line.includes(`[${decision}]`)) ?? '';
        const history = historyLine.split(`[${decision}] `)[1]?.split(' | why:')[0] ?? '';
        const [notice] = notificationService.getRecentNotifications();
        for (const text of [result.summary ?? '', history, notice.body]) {
          expect(text).not.toMatch(/\||##|---|workspace\//);
        }
        expect(result.decision).toBe(decision);
        expect(result.summary).toBe('巡检完成。检查了我经手的两份周报，没有动任何文件。');
        expect(history).toBe(result.summary);
        expect(notice.body).toBe(result.summary);
      });

      it('table-only suggest falls back to the rationale, still without table or path symbols', async () => {
        mockSettings.value = { roleAssets: { proactivity: { defaultLevel: 'realtime' } } };
        await seedProductHistory(RESEARCHER);
        const raw = '| 检查项 | 结论 |\n|---|---|\n| `workspace/weekly/weekly-47.md` | 已更新 |\n<rationale>周报 weekly-47.md 已更新，下周计划还空着。</rationale><decision>suggest</decision>';
        mockSessionManager.getSession.mockResolvedValue({ id: 'wake-session-1', messages: [
          { id: 'm-fb', role: 'assistant', content: raw, timestamp: 2 },
        ] });
        const result = await wakeRole(RESEARCHER, 'cadence');
        expect(result.summary).toBe('周报 weekly-47.md 已更新，下周计划还空着。');
      });

      it.each(['met', 'aborted'] as const)('realtime advance %s notice uses a human outcome, not internal goal markup', async (status) => {
        mockSettings.value = { roleAssets: { proactivity: { defaultLevel: 'realtime' } } };
        await seedProductHistory(RESEARCHER);
        primeWakeRun('advance');
        mockSessionManager.getSession.mockResolvedValue({ id: 'wake-session-1', messages: [
          { id: 'm2', role: 'assistant', content: '<goal>核对观察记录</goal><decision>advance</decision>', timestamp: 2 },
        ] });
        mockSessionEvents.getEventsByType.mockReturnValue([{ eventData: { status } }]);
        const result = await wakeRole(RESEARCHER, 'cadence');
        expect(result.advanceGoalStatus).toBe(status);
        expect(notificationService.getRecentNotifications()).toEqual([expect.objectContaining({
          sessionId: result.sessionId, title: `${RESEARCHER} · ${ROLE_PROACTIVITY.WAKE_SESSION_TITLE_PREFIX}`,
          body: status === 'met' ? '巡检已完成，打开会话查看结果。' : '本次巡检未完成，打开会话查看已有进展。',
        })]);
      });

      it.each(['daily', 'silent'] as const)('%s wakeRole records no desktop notice', async (level) => {
        mockSettings.value = { roleAssets: { proactivity: { defaultLevel: level } } };
        await seedProductHistory(RESEARCHER);
        primeWakeRun('report');
        const result = await wakeRole(RESEARCHER, 'cadence');
        expect(result.status).toBe(level === 'silent' ? 'skipped' : 'completed');
        expect(notificationService.getRecentNotifications()).toEqual([]);
        expect(mockLogger.info).not.toHaveBeenCalledWith('Notification dispatched', expect.anything());
      });

      it('realtime wakeRole silence decision records no desktop notice', async () => {
        mockSettings.value = { roleAssets: { proactivity: { defaultLevel: 'realtime' } } };
        await seedProductHistory(RESEARCHER);
        primeWakeRun('silence');
        const result = await wakeRole(RESEARCHER, 'cadence');
        expect(result).toMatchObject({ status: 'completed', decision: 'silence' });
        expect(mockSessionManager.archiveSession).toHaveBeenCalledWith('wake-session-1');
        expect(notificationService.getRecentNotifications()).toEqual([]);
        expect(mockLogger.info).not.toHaveBeenCalledWith('Notification dispatched', expect.anything());
      });
    });

    it('出厂默认（silent，无任何配置）下醒来被跳过，不烧 token', async () => {
      freezeClockAt('23:00');
      try {
        mockSettings.value = {
          roleAssets: {
            proactivity: {
              roles: {
                [RESEARCHER]: {
                  level: 'silent',
                  quietHours: { start: '22:00', end: '08:00' },
                },
              },
            },
          },
        };
        await seedProductHistory(RESEARCHER);

        const result = await wakeRole(RESEARCHER, 'cadence');

        expect(result.status).toBe('skipped');
        expect(result.skipReason).toBe('silent_level');
        expect(mockOrchestrator.sendMessage).not.toHaveBeenCalled();
        expect(mockSessionManager.createSession).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('免打扰时段内的 cadence 醒来直接丢弃，不跑模型', async () => {
      freezeClockAt('23:00');
      try {
        mockSettings.value = {
          roleAssets: {
            proactivity: {
              roles: {
                [RESEARCHER]: {
                  level: 'daily',
                  quietHours: { start: '22:00', end: '08:00' },
                },
              },
            },
          },
        };
        await seedProductHistory(RESEARCHER);

        const result = await wakeRole(RESEARCHER, 'cadence');

        expect(result).toEqual({
          roleId: RESEARCHER,
          trigger: 'cadence',
          status: 'skipped',
          skipReason: 'quiet_hours',
        });
        expect(mockOrchestrator.sendMessage).not.toHaveBeenCalled();
        expect(mockSessionManager.createSession).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('cadence reconnect report does not advance because its diagnostic rationale says no pending work', async () => {
      await seedProductHistory(RESEARCHER);
      primeWakeRun('report', 'reconnect-report');
      const reply = '这次还没读到所需数据，请在能力中心 > 连接器重新连接后再试。';
      mockSessionManager.getSession.mockResolvedValue({
        id: 'reconnect-report',
        messages: [{ id: 'report', role: 'assistant', content: `${reply}<decision>report</decision><rationale>清单存在且无待办，数据源尚未连接。</rationale><evidence>日历和邮件的本轮查询。</evidence>`, timestamp: 2 }],
      });

      const result = await wakeRole(RESEARCHER, 'cadence', { wakeTimeoutMs: 30 });

      expect(result.decision).toBe('report');
      expect(result.summary).toBe(reply);
      expect(result.advanceGoalStatus).toBeUndefined();
      expect(mockOrchestrator.sendMessage).toHaveBeenCalledTimes(1);
    });

    it('cadence 醒来完整循环：实例化 → 跑实例 → 决策 → 履历（单测版 E2E AC2）', async () => {
      await seedProductHistory(RESEARCHER);
      primeWakeRun('report');

      const result = await wakeRole(RESEARCHER, 'cadence');

      expect(result.status).toBe('completed');
      expect(result.decision).toBe('report');
      expect(mockOrchestrator.sendMessage).toHaveBeenCalledTimes(1);
      // 醒来 prompt 注入了角色上下文（turnSystemContext）+ 迭代数硬上限
      const callOptions = mockOrchestrator.sendMessage.mock.calls[0][2];
      expect(callOptions.systemInstructions).toContain(UNATTENDED_TRUST_NOTICE);
      expect(callOptions.systemInstructions.join('\n')).toContain('不可逆动作必须走审批并停车等待');
      const wakePrompt = mockOrchestrator.sendMessage.mock.calls[0][0];
      expect(wakePrompt).toContain('孤立的 TODO、自然语言描述或已完成的事项都不能作为推进依据');
      expect(wakePrompt).not.toContain('必须选择 advance');
      // r2 回归钉：巡检醒来的提示词按「逐个检查产物」的多步工作流设计，15 轮是它的完整预算。
      // 字面量钉死，防止首次醒来的小预算（ROLE_ASSETS.FIRST_WAKE_MAX_ITERATIONS）再次通过共享常量砍到这里。
      expect(callOptions.maxIterations).toBe(15);
      expect(ROLE_PROACTIVITY.WAKE_MAX_ITERATIONS).toBe(15);
      expect(callOptions.agentOverrideId).toBe(RESEARCHER);
      // 非沉默 → 会话不归档
      expect(mockSessionManager.archiveSession).not.toHaveBeenCalled();
      // 履历追加了醒来记录
      const history = await loadRoleHistory(RESEARCHER, 100);
      const wakeEntries = history.filter((l) => l.includes(ROLE_PROACTIVITY.WAKE_SESSION_TITLE_PREFIX));
      expect(wakeEntries.length).toBe(1);
      expect(wakeEntries[0]).toContain('[report]');
    });

    it('event wake keeps the English rule on both sends when advancing a goal', async () => {
      mockSettings.value.ui = { language: 'en' };
      await seedProductHistory(RESEARCHER);
      const id = 'event-goal';
      const content = '<goal>Review the waitlist</goal><decision>advance</decision>';
      mockSessionManager.createSession.mockResolvedValue({ id, workingDirectory: undefined });
      mockSessionManager.getSession.mockResolvedValue({
        id, messages: [{ id: 'reply', role: 'assistant', content, timestamp: 2 }],
      });
      mockOrchestrator.sendMessage.mockResolvedValue(undefined);
      mockSessionEvents.getEventsByType.mockReturnValue([{ eventData: { status: 'met' } }]);

      await wakeRole(RESEARCHER, 'event', { runSummary: '候补规则已更新。' });

      const prompts = mockOrchestrator.sendMessage.mock.calls.map(([prompt]) => prompt);
      expect(prompts).toHaveLength(2);
      expect(prompts[0]).toContain('候补规则已更新。' + englishSuffix);
      expect(prompts[1]).toContain('Review the waitlist');
      expect(prompts[1].endsWith(englishSuffix)).toBe(true);
      expect(prompts[1]).toContain(historyRestatement);
    });

    it.each(['zh', 'en'])('advance + <goal> 提案 → 升级为 goal run，回填 advanceGoalStatus（单测版 E2E AC4） %s', async (language) => {
      mockSettings.value.ui = { language };
      await seedProductHistory(RESEARCHER);
      // 醒来产出：advance 决策 + goal 提案（带 verify）
      const wakeOutput = '我要推进。<goal>创建 DONE.md 标记完成</goal><verify>test -f DONE.md</verify><decision>advance</decision>';
      mockSessionManager.createSession.mockResolvedValue({ id: 'wake-advance-1', workingDirectory: undefined });
      mockSessionManager.getSession.mockResolvedValue({
        id: 'wake-advance-1',
        messages: [{ id: 'm2', role: 'assistant', content: wakeOutput, timestamp: 2 }],
      });
      mockOrchestrator.sendMessage.mockResolvedValue(undefined);
      // Electron 路径从落库事件读 goal 终态 → 预置 goal_complete=met
      mockSessionEvents.getEventsByType.mockReturnValue([{ eventData: { status: 'met' } }]);

      const result = await wakeRole(RESEARCHER, 'cadence');

      expect(result.decision).toBe('advance');
      // 升级为 goal run，终态回填
      expect(result.advanceGoalStatus).toBe('met');
      // 两次 sendMessage：① 侦察醒来 ② goal run
      expect(mockOrchestrator.sendMessage).toHaveBeenCalledTimes(2);
      // 第 2 次（goal run）带 goal 选项且 allowSwarm=false（无人值守不扇出）
      expect(mockOrchestrator.sendMessage.mock.calls[1][0]).toBe(originalWake.goal + (language === 'en' ? englishSuffix : ''));
      const goalCallOptions = mockOrchestrator.sendMessage.mock.calls[1][2];
      expect(goalCallOptions.goal).toBeDefined();
      expect(goalCallOptions.goal.allowSwarm).toBe(false);
      expect(goalCallOptions.goal.verify).toBe('test -f DONE.md');
      // 履历记 [goal:met]
      const history = await loadRoleHistory(RESEARCHER, 100);
      expect(history.some((l) => l.includes('[goal:met]'))).toBe(true);
    });

    it('report 带明确目标提案 → 升级为 advance goal run', async () => {
      await seedProductHistory(RESEARCHER);
      primeWakeRun('report', 'wake-explicit-goal');
      mockSessionManager.getSession.mockResolvedValue({
        id: 'wake-explicit-goal',
        messages: [{ id: 'm2', role: 'assistant', timestamp: 2,
          content: '需要继续推进。<goal>创建 DONE.md</goal><verify>test -f DONE.md</verify><decision>report</decision>' }],
      });
      mockSessionEvents.getEventsByType.mockReturnValue([{ eventData: { status: 'met' } }]);

      const result = await wakeRole(RESEARCHER, 'cadence');

      expect(result.decision).toBe('advance');
      expect(result.advanceGoalStatus).toBe('met');
      expect(mockOrchestrator.sendMessage).toHaveBeenCalledTimes(2);
      const goalCallOptions = mockOrchestrator.sendMessage.mock.calls[1][2];
      expect(goalCallOptions.goal.goal).toBe('创建 DONE.md');
      expect(goalCallOptions.goal.verify).toBe('test -f DONE.md');
      expect(goalCallOptions.goal.allowSwarm).toBe(false);
      const history = await loadRoleHistory(RESEARCHER, 100);
      expect(history.some((l) => l.includes('[goal:met]'))).toBe(true);
    });

    it('advance 但无 <goal> 提案 → 按普通 advance 处理，不发起 goal run', async () => {
      await seedProductHistory(RESEARCHER);
      primeWakeRun('advance', 'wake-advance-noproposal');

      const result = await wakeRole(RESEARCHER, 'cadence');

      expect(result.decision).toBe('advance');
      expect(result.advanceGoalStatus).toBeUndefined();
      expect(result.rationaleMissing).toBeUndefined();
      expect(mockSessionManager.updateMessage).not.toHaveBeenCalled();
      // 只有侦察醒来这一次 sendMessage，没有第二次 goal run
      expect(mockOrchestrator.sendMessage).toHaveBeenCalledTimes(1);
    });

    it('suggest 带 rationale 时写入 RoleWakeResult、履历和消息 metadata', async () => {
      await seedProductHistory(RESEARCHER);
      const body = [
        '建议把周报改成自动生成。',
        '<rationale>履历里的周报已经连续两周没更新。</rationale>',
        '<evidence>history.md · 周报.md</evidence>',
        '<decision>suggest</decision>',
      ].join('\n');
      mockSessionManager.createSession.mockResolvedValue({ id: 'wake-suggest-1', workingDirectory: undefined });
      mockSessionManager.getSession.mockResolvedValue({
        id: 'wake-suggest-1',
        messages: [{ id: 'm-suggest', role: 'assistant', content: body, timestamp: 2 }],
      });
      mockOrchestrator.sendMessage.mockResolvedValue(undefined);

      const result = await wakeRole(RESEARCHER, 'cadence');

      expect(result.decision).toBe('suggest');
      expect(result.rationale).toContain('连续两周没更新');
      expect(result.evidence).toBe('history · 周报');
      expect(result.rationaleMissing).toBe(false);
      expect(mockSessionManager.updateMessage).toHaveBeenCalledWith(
        'm-suggest',
        expect.objectContaining({
          metadata: expect.objectContaining({
            wakeRationale: expect.objectContaining({
              missing: false,
              rationale: expect.stringContaining('连续两周没更新'),
            }),
          }),
        }),
      );
      const history = await loadRoleHistory(RESEARCHER, 100);
      expect(history.some((line) => line.includes('[suggest]') && line.includes('why:'))).toBe(true);
      expect(history.some((line) => line.includes('why:') && line.includes('连续两周没更新'))).toBe(true);
    });

    it('suggest 带裸路径 evidence：履历行与结果只留文件名主干，无 workspace/、.md、反引号', async () => {
      await seedProductHistory(RESEARCHER);
      const body = [
        '建议把周报改成自动生成。',
        '<rationale>履历里的周报已经连续两周没更新。</rationale>',
        '<evidence>`workspace/weekly/2026-W46.md`</evidence>',
        '<decision>suggest</decision>',
      ].join('\n');
      mockSessionManager.createSession.mockResolvedValue({ id: 'wake-ev-path', workingDirectory: undefined });
      mockSessionManager.getSession.mockResolvedValue({
        id: 'wake-ev-path',
        messages: [{ id: 'm-evpath', role: 'assistant', content: body, timestamp: 2 }],
      });
      mockOrchestrator.sendMessage.mockResolvedValue(undefined);

      const result = await wakeRole(RESEARCHER, 'cadence');

      expect(result.evidence).toBe('2026-W46');
      const wakeLine = (await loadRoleHistory(RESEARCHER, 100)).find((line) => line.includes('[suggest]'));
      expect(wakeLine).toContain('evidence: 2026-W46');
      expect(wakeLine).not.toContain('workspace/');
      expect(wakeLine).not.toContain('.md');
      expect(wakeLine).not.toContain('`');
      expect(mockSessionManager.updateMessage).toHaveBeenCalledWith(
        'm-evpath',
        expect.objectContaining({
          metadata: expect.objectContaining({
            wakeRationale: expect.objectContaining({ evidence: '2026-W46' }),
          }),
        }),
      );
    });

    it('多行 + 超长 suggest 产出写入履历后 why 完整可读', async () => {
      await seedProductHistory(RESEARCHER);
      const why = '履历里的周报已经连续两周没更新，需要你拍板是否改成自动生成。';
      const longBody = `${'检查结果如下。\n'.repeat(40)}${'段落'.repeat(80)}`;
      const body = [
        longBody,
        `<rationale>${why}</rationale>`,
        '<evidence>history.md · 周报.md</evidence>',
        '<decision>suggest</decision>',
      ].join('\n');
      mockSessionManager.createSession.mockResolvedValue({ id: 'wake-suggest-long', workingDirectory: undefined });
      mockSessionManager.getSession.mockResolvedValue({
        id: 'wake-suggest-long',
        messages: [{ id: 'm-long', role: 'assistant', content: body, timestamp: 2 }],
      });
      mockOrchestrator.sendMessage.mockResolvedValue(undefined);

      const result = await wakeRole(RESEARCHER, 'cadence');

      expect(result.decision).toBe('suggest');
      expect(result.rationale).toBe(why);
      const history = await loadRoleHistory(RESEARCHER, 100);
      const wakeLine = history.find((line) => line.includes('[suggest]'));
      expect(wakeLine).toBeDefined();
      expect(wakeLine?.includes('\n')).toBe(false);
      expect(wakeLine).toContain(`why: ${why}`);
      expect(wakeLine).toContain('evidence: history · 周报');
      const summaryPart = wakeLine?.split(' | why: ')[0].split(' | ').slice(2).join(' | ') ?? '';
      expect(summaryPart.length).toBeLessThanOrEqual(ROLE_PROACTIVITY.HISTORY_SUMMARY_MAX_CHARS);
    });

    it('stores why as an independent field; multiline and over-long summary still load the full why', async () => {
      const why = '履历里的周报已经连续两周没更新，需要你拍板是否改成自动生成。';
      await appendRoleHistory(RESEARCHER, {
        date: TODAY,
        artifactLabel: `${ROLE_PROACTIVITY.WAKE_SESSION_TITLE_PREFIX}(cadence)`,
        artifactRef: '-',
        summary: `[suggest] ${'检查结果如下。\n'.repeat(40)}${'x'.repeat(500)}`,
        why,
        evidence: 'history.md · 周报.md',
      });

      const lines = await loadRoleHistory(RESEARCHER);
      const wakeLine = lines.find((line) => line.includes('[suggest]'));
      expect(wakeLine?.includes('\n')).toBe(false);
      expect(wakeLine).toContain(`why: ${why}`);
      expect(wakeLine).toContain('evidence: history · 周报');
      const summaryPart = wakeLine?.split(' | why: ')[0].split(' | ').slice(2).join(' | ') ?? '';
      expect(summaryPart.length).toBeLessThanOrEqual(ROLE_PROACTIVITY.HISTORY_SUMMARY_MAX_CHARS);
    });

    it('reads old multiline history blocks so a trailing why is not dropped', async () => {
      const why = '该跟进周报，连续两周没有更新。';
      await fs.writeFile(
        getRoleHistoryPath(RESEARCHER),
        [
          `- ${TODAY} | ${ROLE_PROACTIVITY.WAKE_SESSION_TITLE_PREFIX}(cadence) | [suggest] 第一行摘要`,
          '第二行还在继续',
          `第三行尾巴 | why: ${why} | evidence: history.md`,
          '',
        ].join('\n'),
        'utf-8',
      );

      const lines = await loadRoleHistory(RESEARCHER);
      expect(lines[0]?.startsWith('- ')).toBe(true);
      expect(lines[0]).toContain(`why: ${why}`);
      expect(lines[0]).toContain('evidence: history');
    });

    it('rationale 缺失时仍保留原决策，只记 missing', async () => {
      await seedProductHistory(RESEARCHER);
      primeWakeRun('suggest', 'wake-suggest-missing');

      const result = await wakeRole(RESEARCHER, 'cadence');

      expect(result.decision).toBe('suggest');
      expect(result.rationaleMissing).toBe(true);
      expect(result.rationale).toBeUndefined();
      const history = await loadRoleHistory(RESEARCHER, 100);
      expect(history.some((line) => line.includes('why: (missing)'))).toBe(true);
    });

    it('exclude 命中话题时决策被压成 silence，会话归档', async () => {
      mockSettings.value = {
        roleAssets: {
          proactivity: {
            roles: {
              [RESEARCHER]: { level: 'daily', topicsExclude: ['八卦', '理财'] },
            },
          },
        },
      };
      await seedProductHistory(RESEARCHER);
      const body = '建议聊聊办公室八卦。<rationale>最近群里很热闹。</rationale><decision>suggest</decision>';
      mockSessionManager.createSession.mockResolvedValue({ id: 'wake-exclude-1', workingDirectory: undefined });
      mockSessionManager.getSession.mockResolvedValue({
        id: 'wake-exclude-1',
        messages: [{ id: 'm-ex', role: 'assistant', content: body, timestamp: 2 }],
      });
      mockOrchestrator.sendMessage.mockResolvedValue(undefined);

      const result = await wakeRole(RESEARCHER, 'cadence');

      expect(result.decision).toBe('silence');
      expect(result.rationaleMissing).toBeUndefined();
      expect(mockSessionManager.updateMessage).not.toHaveBeenCalled();
      expect(mockSessionManager.archiveSession).toHaveBeenCalledWith('wake-exclude-1');
      const history = await loadRoleHistory(RESEARCHER, 100);
      expect(history.some((line) => line.includes('命中排除话题，已停止汇报'))).toBe(true);
      expect(history.some((line) => line.includes('巡检无需行动'))).toBe(false);
    });

    it('醒来 prompt 注入话题包含/排除', async () => {
      mockSettings.value = {
        roleAssets: {
          proactivity: {
            roles: {
              [RESEARCHER]: {
                level: 'daily',
                topicsInclude: ['项目进度'],
                topicsExclude: ['八卦'],
              },
            },
          },
        },
      };
      await seedProductHistory(RESEARCHER);
      primeWakeRun('silence', 'wake-topics-prompt');

      await wakeRole(RESEARCHER, 'cadence');

      const wakePrompt = mockOrchestrator.sendMessage.mock.calls[0][0] as string;
      expect(wakePrompt).toContain('<rationale>');
      expect(wakePrompt).toContain('用户想听：项目进度');
      expect(wakePrompt).toContain('八卦');
      expect(wakePrompt).toContain('<decision>silence</decision>');
    });

    it('沉默决策 → 会话归档 + 履历记"巡检无需行动"（单测版 E2E AC3 模型路径）', async () => {
      await seedProductHistory(RESEARCHER);
      primeWakeRun('silence', 'wake-session-silence');

      const result = await wakeRole(RESEARCHER, 'cadence');

      expect(result.decision).toBe('silence');
      expect(result.rationaleMissing).toBeUndefined();
      expect(mockSessionManager.updateMessage).not.toHaveBeenCalled();
      expect(mockSessionManager.archiveSession).toHaveBeenCalledWith('wake-session-silence');
      const history = await loadRoleHistory(RESEARCHER, 100);
      expect(history.some((l) => l.includes('巡检无需行动'))).toBe(true);
    });

    describe('first-week check-in', () => {
      const dayMs = 24 * 60 * 60 * 1000;
      const card = { title: 'Weekly research digest', prompt: 'I want to draft a template for a weekly research digest.' };

      async function atRoleAge(ageMs: number): Promise<Date> {
        const { birthtimeMs } = await fs.stat(getRoleDir(RESEARCHER));
        const now = new Date(Math.ceil(birthtimeMs) + ageMs);
        vi.setSystemTime(now);
        return now;
      }

      function primeProposal(): void {
        primeWakeRun('suggest');
        mockSessionManager.getSession.mockResolvedValue({
          id: 'wake-session-1',
          messages: [{
            id: 'm2', role: 'assistant',
            content: ['```wake_proposals', JSON.stringify([card]), '```',
              '<decision>suggest</decision><rationale>A template sets the scope.</rationale>'].join('\n'),
          }],
        });
      }

      afterEach(() => vi.useRealTimers());

      it.each([1, 2, 3, 4, 5, 6, 7])('Day %i routes empty history to a find-work proposal card', async day => {
        await atRoleAge(day === 7 ? 7 * dayMs - 2 : (day - 1) * dayMs);
        primeProposal();

        const result = await wakeRole(RESEARCHER, 'cadence');

        expect(result).toMatchObject({ status: 'completed', decision: 'suggest', sessionId: 'wake-session-1' });
        expect(mockOrchestrator.sendMessage).toHaveBeenCalledWith(
          expect.stringContaining('```wake_proposals'), undefined, expect.any(Object),
        );
        expect(await listWakeProposals(RESEARCHER)).toEqual([expect.objectContaining(card)]);
        expect(mockRunRoleWriteBack).not.toHaveBeenCalled();
      });

      it('requests English card titles and click prompts in the English UI', async () => {
        await atRoleAge(dayMs);
        mockSettings.value.ui = { language: 'en' };
        primeProposal();

        await wakeRole(RESEARCHER, 'cadence');

        expect(mockOrchestrator.sendMessage).toHaveBeenCalledWith(
          expect.stringContaining('Write titles, prompts and rationale in English'), undefined, expect.any(Object),
        );
        expect(await listWakeProposals(RESEARCHER)).toEqual([expect.objectContaining(card)]);
      });

      it.each([2, 8])('keeps a regular text-only report on day %i in the inspection path', async day => {
        await atRoleAge((day - 1) * dayMs);
        const summary = 'Compared competitor pricing in the conversation.';
        await appendRoleHistory(RESEARCHER, { date: TODAY, artifactLabel: summary, artifactRef: '-', summary });
        primeWakeRun('report');

        await wakeRole(RESEARCHER, 'cadence');

        expect(mockOrchestrator.sendMessage).toHaveBeenCalledWith(
          expect.stringContaining(ROLE_ASSETS.WAKE_PROMPT_HEAD_CADENCE), undefined, expect.any(Object),
        );
      });

      it('does not count the first wake introduction as a product', async () => {
        await atRoleAge(dayMs);
        const summary = 'Explained how to connect sources for the daily brief.';
        await appendRoleHistory(RESEARCHER, { date: TODAY, artifactLabel: summary, artifactRef: '-', summary, firstWakeIntro: true });
        primeProposal();

        await wakeRole(RESEARCHER, 'cadence');

        expect(mockOrchestrator.sendMessage).toHaveBeenCalledWith(
          expect.stringContaining('```wake_proposals'), undefined, expect.any(Object),
        );
        expect(await listWakeProposals(RESEARCHER)).toEqual([expect.objectContaining(card)]);
        expect((await loadRoleHistory(RESEARCHER))[0]).toContain(summary);
        expect(mockRunRoleWriteBack).not.toHaveBeenCalled();
      });

      it('preserves inspection when source inventory fails after an introduction', async () => {
        await atRoleAge(dayMs);
        const summary = 'Explained how to connect sources.';
        await appendRoleHistory(RESEARCHER, { date: TODAY, artifactLabel: summary, artifactRef: '-', summary, firstWakeIntro: true });
        mockCapabilities.mockRejectedValueOnce(new Error('offline'));
        primeWakeRun('report');

        await wakeRole(RESEARCHER, 'cadence');

        expect(mockOrchestrator.sendMessage).toHaveBeenCalledWith(
          expect.stringContaining(ROLE_ASSETS.WAKE_PROMPT_HEAD_CADENCE), undefined, expect.any(Object),
        );
      });

      it('keeps product inspection when a real artifact follows the introduction', async () => {
        await atRoleAge(dayMs);
        const summary = 'Introduced the daily brief.';
        await appendRoleHistory(RESEARCHER, { date: TODAY, artifactLabel: summary, artifactRef: '-', summary, firstWakeIntro: true });
        await seedProductHistory(RESEARCHER);
        primeWakeRun('report');

        await wakeRole(RESEARCHER, 'cadence');

        expect(mockOrchestrator.sendMessage).toHaveBeenCalledWith(
          expect.stringContaining(ROLE_ASSETS.WAKE_PROMPT_HEAD_CADENCE), undefined, expect.any(Object),
        );
      });

      it.each([8, 15])('Day %i records no_products silence', async day => {
        await atRoleAge((day - 1) * dayMs);

        expect(await wakeRole(RESEARCHER, 'cadence')).toMatchObject({ status: 'completed', decision: 'silence' });
        expect(await readWakeLedgerRows(RESEARCHER)).toEqual([expect.objectContaining({ reason: 'no_products' })]);
        expect(mockOrchestrator.sendMessage).not.toHaveBeenCalled();
        expect(await listWakeProposals(RESEARCHER)).toEqual([]);
      });

      it('skips at the quiet-hours start during the first week', async () => {
        const now = await atRoleAge(dayMs);
        now.setHours(22, 0, 0, 0);
        vi.setSystemTime(now);
        mockSettings.value = {
          roleAssets: { proactivity: { roles: {
            [RESEARCHER]: { level: 'daily', quietHours: { start: '22:00', end: '08:00' } },
          } } },
        };

        expect(await wakeRole(RESEARCHER, 'cadence')).toMatchObject({ status: 'skipped', skipReason: 'quiet_hours' });
        expect(mockSessionManager.createSession).not.toHaveBeenCalled();
        expect(await countWakesToday(RESEARCHER)).toBe(0);
      });

      it('admits the fourth wake and skips the fifth even when calls overlap', async () => {
        await atRoleAge(dayMs);
        primeProposal();

        for (let i = 0; i < 3; i++) await wakeRole(RESEARCHER, 'cadence');
        const results = await Promise.all([wakeRole(RESEARCHER, 'cadence'), wakeRole(RESEARCHER, 'cadence')]);

        expect(results.map(result => result.status)).toEqual(['completed', 'skipped']);
        expect(results[1].skipReason).toBe('daily_budget_exceeded (4/4)');
        expect(mockOrchestrator.sendMessage).toHaveBeenCalledTimes(4);
        expect(await countWakesToday(RESEARCHER)).toBe(4);
        expect(await listWakeProposals(RESEARCHER)).toEqual([expect.objectContaining(card)]);
      });
    });

    it('空产物守卫：履历无产物的 cadence 醒来确定性静默，不跑模型', async () => {
      // A clock before role creation cannot qualify for the first-week exception.
      const { birthtimeMs } = await fs.stat(getRoleDir(RESEARCHER));
      vi.setSystemTime(new Date(birthtimeMs - 1000));
      try {
        const result = await wakeRole(RESEARCHER, 'cadence');

        expect(result.status).toBe('completed');
        expect(result.decision).toBe('silence');
        expect(mockOrchestrator.sendMessage).not.toHaveBeenCalled();
        expect(mockSessionManager.createSession).not.toHaveBeenCalled();
        const history = await loadRoleHistory(RESEARCHER, 100);
        expect(history.some((l) => l.includes('巡检无需行动'))).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it('预算护栏：当天醒来次数达上限 → skipped', async () => {
      // 预算按 UTC 日历日计数。冻在本地 23:00 时，负时区会把 UTC 日推进到下一天，
      // 预埋的 TODAY 行数成 0，护栏让位给免打扰。冻在 TODAY 的 UTC 中午，播种日和计数日才是同一天。
      vi.useFakeTimers();
      vi.setSystemTime(new Date(`${TODAY}T12:00:00Z`));
      try {
        mockSettings.value = {
          roleAssets: {
            proactivity: {
              roles: {
                [RESEARCHER]: {
                  level: 'daily',
                  quietHours: { start: '22:00', end: '08:00' },
                },
              },
            },
          },
        };
        await seedProductHistory(RESEARCHER);
        // 预埋 MAX_WAKES_PER_DAY 条今天的醒来记录
        for (let i = 0; i < ROLE_PROACTIVITY.MAX_WAKES_PER_DAY; i++) {
          await appendRoleHistory(RESEARCHER, {
            date: TODAY,
            artifactLabel: `${ROLE_PROACTIVITY.WAKE_SESSION_TITLE_PREFIX}(cadence)`,
            artifactRef: '-',
            summary: `第 ${i + 1} 次醒来`,
          });
        }

        const result = await wakeRole(RESEARCHER, 'cadence');

        expect(result.status).toBe('skipped');
        expect(result.skipReason).toContain('daily_budget_exceeded');
        expect(mockOrchestrator.sendMessage).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('非持久化角色（cron job 指向已删除的角色）醒来直接抛错，不重建目录', async () => {
      await expect(wakeRole('不存在的角色', 'cadence')).rejects.toThrow(/not a persistent role/);
      // 守卫顺序回归：不能因为空产物静默守卫先执行而把已删除角色的目录写出来
      const dirs = await fs.readdir(path.join(mockConfigDir.dir, 'roles'));
      expect(dirs).not.toContain('不存在的角色');
    });

    it('countWakesToday 只统计今天的醒来条目', async () => {
      await appendRoleHistory(RESEARCHER, {
        date: '2020-01-01',
        artifactLabel: `${ROLE_PROACTIVITY.WAKE_SESSION_TITLE_PREFIX}(cadence)`,
        artifactRef: '-',
        summary: '很久以前的醒来',
      });
      await appendRoleHistory(RESEARCHER, {
        date: TODAY,
        artifactLabel: `${ROLE_PROACTIVITY.WAKE_SESSION_TITLE_PREFIX}(event)`,
        artifactRef: '-',
        summary: '今天的醒来',
      });
      expect(await countWakesToday(RESEARCHER)).toBe(1);
    });

    it('countWakesToday 在 ui.language=en 下仍按存量中文履历统计', async () => {
      mockSettings.value = { ui: { language: 'en' } };
      await appendRoleHistory(RESEARCHER, {
        date: TODAY,
        artifactLabel: `${ROLE_PROACTIVITY.WAKE_SESSION_TITLE_PREFIX}(cadence)`,
        artifactRef: '-',
        summary: '今天的醒来',
      });
      expect(await countWakesToday(RESEARCHER)).toBe(1);
    });
  });

  // event 触发链（设计 §2.2）— E2E AC5 的确定性兜底

  describe('event 触发链（recordRoleParticipation → triggerEventWakes）', () => {
    it('长任务跑完触发参与的持久化角色醒来，过滤非持久化参与者', async () => {
      await seedProductHistory(RESEARCHER);
      primeWakeRun('report', 'event-wake-session');

      const runSessionId = 'main-run-session-1';
      // 模拟 subagentExecutor：持久化角色 + 内置瞬时 agent 都记录了参与
      recordRoleParticipation(runSessionId, RESEARCHER);
      recordRoleParticipation(runSessionId, 'explore');

      // 主 run 的会话（非醒来会话）
      mockSessionManager.getSession.mockImplementation(async (id: string) => {
        if (id === runSessionId) {
          return { id: runSessionId, origin: { kind: 'manual' }, messages: [] };
        }
        return {
          id,
          messages: [
            { id: 'm1', role: 'user', content: 'wake', timestamp: 1 },
            { id: 'm2', role: 'assistant', content: '总结完成。<decision>report</decision>', timestamp: 2 },
          ],
        };
      });

      await triggerEventWakes(runSessionId, ROLE_PROACTIVITY.LONG_TASK_MIN_TURNS, '主任务的产出摘要');
      // wakeRole 是 fire-and-forget，等微任务清空
      await vi.waitFor(() => {
        expect(mockOrchestrator.sendMessage).toHaveBeenCalledTimes(1);
      });

      // 只有研究员被唤醒（explore 不是持久化角色，被过滤）
      const wakeOptions = mockOrchestrator.sendMessage.mock.calls[0][2];
      expect(wakeOptions.agentOverrideId).toBe(RESEARCHER);
      // 醒来 prompt 带上了 run 的产出摘要（event 触发的额外上下文）
      const wakePrompt = mockOrchestrator.sendMessage.mock.calls[0][0];
      expect(wakePrompt).toContain('主任务的产出摘要');
      expect(wakePrompt).toContain('任务结束事件唤醒');
      // 履历记录为 event 触发
      await vi.waitFor(async () => {
        const history = await loadRoleHistory(RESEARCHER, 100);
        expect(history.some((l) => l.includes(`${ROLE_PROACTIVITY.WAKE_SESSION_TITLE_PREFIX}(event)`))).toBe(true);
      });
      await vi.waitFor(() => {
        expect(mockSessionAutomation.recordCreated).toHaveBeenCalledWith(expect.objectContaining({
          sourceSessionId: runSessionId,
          type: 'role_wake',
          status: 'running',
        }));
        expect(mockSessionAutomation.recordEvent).toHaveBeenCalledWith(expect.objectContaining({
          event: 'completed',
          status: 'completed',
          resultSessionId: 'event-wake-session',
        }));
      });
    });

    it('run 迭代数低于长任务门槛 → 不触发且清空参与记录', async () => {
      await seedProductHistory(RESEARCHER);
      primeWakeRun('report');

      const runSessionId = 'short-run-session';
      recordRoleParticipation(runSessionId, RESEARCHER);

      await triggerEventWakes(runSessionId, ROLE_PROACTIVITY.LONG_TASK_MIN_TURNS - 1);

      expect(mockOrchestrator.sendMessage).not.toHaveBeenCalled();
      // 参与记录已被清空：再次以足够迭代数触发也不会醒（防止跨 run 污染）
      await triggerEventWakes(runSessionId, ROLE_PROACTIVITY.LONG_TASK_MIN_TURNS);
      expect(mockOrchestrator.sendMessage).not.toHaveBeenCalled();
    });

    it('没有任何角色参与的 run 不触发', async () => {
      await triggerEventWakes('no-participation-session', ROLE_PROACTIVITY.LONG_TASK_MIN_TURNS);
      expect(mockOrchestrator.sendMessage).not.toHaveBeenCalled();
    });

    it('防递归：醒来会话自己结束不再触发 event 醒来', async () => {
      await seedProductHistory(RESEARCHER);
      primeWakeRun('report');

      const wakeSessionId = 'wake-session-itself';
      recordRoleParticipation(wakeSessionId, RESEARCHER);
      // 该会话是醒来会话（origin.name = cadence job tag）
      mockSessionManager.getSession.mockResolvedValue({
        id: wakeSessionId,
        origin: { kind: 'cron', name: ROLE_PROACTIVITY.CADENCE_JOB_TAG },
        messages: [],
      });

      await triggerEventWakes(wakeSessionId, ROLE_PROACTIVITY.LONG_TASK_MIN_TURNS);

      expect(mockOrchestrator.sendMessage).not.toHaveBeenCalled();
    });
  });

  // 无人值守挂死双闸（D3）：醒来 run 墙钟超时 + goal 暂停（anti_spin）即中止

  describe('无人值守挂死双闸（超时 + goal 暂停）', () => {
    it('醒来 run 永不返回 → 注入短超时切断：抛可区分超时错误、cancel 底层 run、warn 原因', async () => {
      await seedProductHistory(RESEARCHER);
      primeWakeRun('report', 'wake-timeout-1');
      // 底层 run 挂死形状：sendMessage 永不 settle
      mockOrchestrator.sendMessage.mockImplementation(() => new Promise(() => {}));

      await expect(
        wakeRole(RESEARCHER, 'cadence', { wakeTimeoutMs: 40 }),
      ).rejects.toThrow(/Role wake timed out after 40ms \(wake-run/);

      // 超时后取消底层 run（orchestrator.cancel），warn 里点名 roleId/sessionId/阶段
      expect(mockOrchestrator.cancel).toHaveBeenCalled();
      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.stringContaining('timed out'),
        expect.objectContaining({
          roleId: RESEARCHER,
          sessionId: 'wake-timeout-1',
          phase: 'wake-run',
        }),
      );
    });

    it('advance goal run 因 anti_spin 暂停 → 不再等下去：cancel 并按 aborted 收尾（D3 回归）', async () => {
      await seedProductHistory(RESEARCHER);
      const wakeOutput = '我要推进。<goal>创建 DONE.md</goal><verify>test -f DONE.md</verify><decision>advance</decision>';
      mockSessionManager.createSession.mockResolvedValue({ id: 'wake-advance-paused', workingDirectory: undefined });
      mockSessionManager.getSession.mockResolvedValue({
        id: 'wake-advance-paused',
        messages: [{ id: 'm2', role: 'assistant', content: wakeOutput, timestamp: 2 }],
      });
      // 第 1 次（侦察醒来）正常返回；第 2 次（goal run）永不返回 = D3 的挂死形状
      let sendCalls = 0;
      mockOrchestrator.sendMessage.mockImplementation(async () => {
        sendCalls += 1;
        if (sendCalls === 1) return undefined;
        return new Promise<void>(() => {});
      });
      // orchestrator 路径从落库会话事件观察 goal_iteration：paused / anti_spin
      mockSessionEvents.getEventsByType.mockImplementation((_sessionId: string, type: string) =>
        type === 'goal_iteration'
          ? [{ eventData: { goalStatus: 'paused', pauseReason: 'anti_spin' } }]
          : [],
      );

      // 长超时在场也不许靠超时兜底：暂停观察必须先命中（否则本测试挂到 vitest 超时）
      const result = await wakeRole(RESEARCHER, 'cadence', { wakeTimeoutMs: ROLE_PROACTIVITY.WAKE_TIMEOUT_MS });

      expect(result.advanceGoalStatus).toBe('aborted');
      expect(mockOrchestrator.cancel).toHaveBeenCalled();
      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.stringContaining('paused'),
        expect.objectContaining({
          roleId: RESEARCHER,
          sessionId: 'wake-advance-paused',
          pauseReason: 'anti_spin',
        }),
      );
      // wake 正常收尾：履历按既有 [goal:aborted] 摘要落账
      const history = await loadRoleHistory(RESEARCHER, 100);
      expect(history.some((l) => l.includes('[goal:aborted]'))).toBe(true);
    });

    it('正常醒来不受影响：不注入超时的 report 醒来一次 sendMessage 即完成、无 cancel', async () => {
      await seedProductHistory(RESEARCHER);
      primeWakeRun('report', 'wake-normal-guards');
      mockSessionEvents.getEventsByType.mockReturnValue([]);

      const result = await wakeRole(RESEARCHER, 'cadence');

      expect(result.status).toBe('completed');
      expect(result.decision).toBe('report');
      expect(mockOrchestrator.sendMessage).toHaveBeenCalledTimes(1);
      expect(mockOrchestrator.cancel).not.toHaveBeenCalled();
    });
  });
  describe('醒来的预算池归属（无人值守池，不吃前台额度）', () => {
    const usage = () => ({ inputTokens: 1_000_000, outputTokens: 1_000_000, model: 'unknown-model', provider: 'unknown-provider', timestamp: Date.now() });
    const resetPools = (unattendedMax = 1000) => {
      initBudgetService({
        foreground: { enabled: true, maxBudget: 1000 },
        unattended: { enabled: true, maxBudget: unattendedMax },
      });
      getBudgetService('foreground').manualReset();
      getBudgetService('unattended').manualReset();
    };

    it('cadence 侦察轮与 advance goal 轮都在 sendMessage 时落在 unattended 池，花费只涨无人值守池', async () => {
      resetPools();
      await seedProductHistory(RESEARCHER);
      mockSessionManager.createSession.mockResolvedValue({ id: 'wake-scope-1', workingDirectory: undefined });
      mockSessionManager.getSession.mockResolvedValue({
        id: 'wake-scope-1',
        messages: [{ id: 'm2', role: 'assistant', content: '推进。<goal>创建 DONE.md</goal><verify>test -f DONE.md</verify><decision>advance</decision>', timestamp: 2 }],
      });
      mockSessionEvents.getEventsByType.mockReturnValue([{ eventData: { status: 'met' } }]);
      const scopes: BudgetScope[] = [];
      mockOrchestrator.sendMessage.mockImplementation(async () => {
        const scope = resolveBudgetScope(mockOrchestrator.getExecutionTopology());
        scopes.push(scope);
        getBudgetService(scope).recordUsage(usage());
      });

      await wakeRole(RESEARCHER, 'cadence');

      expect(scopes).toEqual(['unattended', 'unattended']);
      expect(getBudgetService('foreground').checkBudget().currentCost).toBe(0);
      expect(getBudgetService('unattended').checkBudget().currentCost).toBeGreaterThan(0);
    });

    it('无人值守池已封顶：醒来不起推理，醒来记录写明额度用完', async () => {
      resetPools(0.0001);
      getBudgetService('unattended').recordUsage(usage());
      await seedProductHistory(RESEARCHER);
      mockSessionManager.createSession.mockResolvedValue({ id: 'wake-scope-2', workingDirectory: undefined });

      await expect(wakeRole(RESEARCHER, 'cadence')).rejects.toThrow('无人值守额度已用完');

      expect(mockOrchestrator.sendMessage).not.toHaveBeenCalled();
      expect(mockSessionAutomation.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'failed', error: '无人值守额度已用完' }),
      );
    });
  });
});
