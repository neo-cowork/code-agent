// ============================================================================
// N-FIX-COMMAND-CENTER-SURFACE-NO-SELFWAKE-TOOLS：普通聊天轮能直接设好「晚些时候回来接着做」。
//
// 修前三个自唤醒 schema 都没声明 allowInTextForeground，普通聊天（指挥台前台）白名单里没有
// sleep_until / wake_on / wake_on_event，ToolSearch 也不在——真跑里模型回「明早 9 点的
// 提醒没有设上」，只有 /goal 轮够得到。这里只走公开入口：前台工具名单、桌面装配
// withSessionCommandCenterBrain、deferred 预载 + run policy 之后的模型可见工具表。
// web 主链同一份名单的对称断言在 tests/unit/web/selfWakeForegroundFace.test.ts。
// ============================================================================

import { describe, expect, it } from 'vitest';
import {
  getSessionCommandCenterBrainContextForPrompt,
  getTextForegroundToolNamesForPrompt,
  withSessionCommandCenterBrain,
} from '../../../src/host/app/sessionCommandCenterBrain';
import { isSessionCommandCenterTurn } from '../../../src/shared/constants/sessionCommandCenter';

const SELF_WAKE_TOOLS = ['sleep_until', 'wake_on', 'wake_on_event'] as const;
const WAKE_PROMPT = '我要出门开会了，明天早上9点叫我，继续把这份周销售汇总做完。';

describe('普通聊天轮的前台工具名单常驻三个自唤醒工具', () => {
  it.each([
    WAKE_PROMPT,
    '两小时后叫我回来接着做这份周报。',
    "I'm off to a meeting, wake me at 9 tomorrow to keep working on this weekly report.",
    // 不按措辞进面：说法无穷，漏一种就是同一个 bug，所以与唤醒无关的轮次也带着
    '帮我看看这个文件夹里有哪些文件',
  ])('%s', (prompt) => {
    expect(isSessionCommandCenterTurn({ prompt, hasGoal: false })).toBe(true);
    const face = getTextForegroundToolNamesForPrompt(prompt);
    const desktop = withSessionCommandCenterBrain(undefined, prompt).allowedToolNames ?? [];
    for (const name of SELF_WAKE_TOOLS) {
      expect(face, name).toContain(name);
      expect(desktop, name).toContain(name);
    }
    expect(desktop).toEqual(face);
  });

  it('deferred 预载把三个 schema 送上轮，run policy 收窄后仍在模型可见工具表里', async () => {
    const { getCoreToolDefinitions, getLoadedDeferredToolDefinitions } = await import('../../../src/host/tools/dispatch/toolDefinitions');
    const { resetToolSearchService } = await import('../../../src/host/services/toolSearch');
    const { preloadDeferredToolsForTurn } = await import('../../../src/host/agent/runtime/contextAssembly/deferredToolPreload');
    const { filterToolsByRunPolicy } = await import('../../../src/host/agent/runtime/toolRunPolicy');
    const { TurnState } = await import('../../../src/host/agent/runtime/turnState');
    type RuntimeContext = import('../../../src/host/agent/runtime/runtimeContext').RuntimeContext;

    resetToolSearchService();
    const runtime = {
      allowedToolNames: getTextForegroundToolNamesForPrompt(WAKE_PROMPT),
      foregroundToolFace: true,
      enableToolDeferredLoading: true,
      messages: [{ id: 'wake-request', role: 'user', content: WAKE_PROMPT, timestamp: 1 }],
      turn: TurnState.forTest(),
    } as RuntimeContext;
    expect(preloadDeferredToolsForTurn(runtime)).toEqual(expect.arrayContaining([...SELF_WAKE_TOOLS]));
    const surface = filterToolsByRunPolicy(
      [...getCoreToolDefinitions({}), ...getLoadedDeferredToolDefinitions()], runtime,
    );
    const names = surface.map((tool) => tool.name);
    for (const name of SELF_WAKE_TOOLS) expect(names, name).toContain(name);
    expect(surface.find((tool) => tool.name === 'sleep_until')?.inputSchema)
      .toMatchObject({ required: ['until', 'reason'] });
    // 加载器仍不进前台面：放它进来会把所有 deferred 工具一起放进前台（ADR-059）
    expect(names).not.toContain('ToolSearch');
  });
});

describe('前台 brain 块的 3d 条：什么时候用自唤醒、设好后怎么跟用户说', () => {
  const block = getSessionCommandCenterBrainContextForPrompt('')[0];
  const rule = block.split('\n').find((line) => line.startsWith('3d. ')) ?? '';

  it('点名三个工具并分清用法，不派后台、不建任务清单；周期性的事走 schedule_task', () => {
    for (const name of [...SELF_WAKE_TOOLS, 'schedule_task']) expect(rule).toContain(name);
    expect(rule).toContain('不派 delegate_task，也不用为它建任务清单');
    expect(rule).toContain('到某个时间用 sleep_until');
    expect(rule).toContain('只知道名字用 wake_on_event');
  });

  // 与 services/wake/userReturn.ts 同口径：用户回来只取消定时唤醒，等任务或事件的安排保留。
  // 真跑里模型曾把「发消息会取消」套到 wake_on_event 上，对用户说错了。
  it('设好后说大约时间（Neo 开着的时候）；只有定时唤醒会因用户再发消息而取消', () => {
    expect(rule).toContain('工具返回成功后告诉用户大约什么时候回来接着做（Neo 开着的时候）');
    expect(rule).toContain('sleep_until 设的是定时唤醒，再告诉用户：在那之前在这个对话里发新消息，这次定时唤醒就会取消');
    expect(rule).toContain('wake_on、wake_on_event 等的是自动化跑完，用户中途发消息也会一直保留');
  });
});
