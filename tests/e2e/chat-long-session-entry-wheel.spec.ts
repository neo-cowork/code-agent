// ============================================================================
// E2E: 长会话打开过程中往上滚，不被拽回底部（N-PERF-LONG-SESSION-SCROLL-COVERAGE-FU1-FU2 ③）
// 长会话入场时列表先隐藏、落底收敛后才显示。这段时间里用户的真实滚轮（page.mouse.wheel 是可信输入）
// 必须落在列表上，收敛后按上翻的距离停在离底处并出「回到底部」。列表整个 visibility:hidden 时滚轮落到外层
// div，上翻被吞、揭示后停在底部——这条就是钉它的。会话经 /api/dev/seed-messages 走真实持久化路径写入。
// ============================================================================
import { test, expect, type APIRequestContext, type Page } from './fixtures/axeTest';
import { dismissFirstRunDialogs } from './firstRunDialogs';
import type { Message } from '../../src/shared/contract';

test.setTimeout(120_000);

const SCROLLER = '[data-testid="virtuoso-scroller"]';
const WHEEL_UP_PX = 1200;

interface EntryWheelRecord {
  dispatched: boolean;
  onScroller: boolean;
  hiddenAtDispatch: boolean;
}

async function ready(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.locator('.h-screen')).toBeVisible({ timeout: 15_000 });
  await dismissFirstRunDialogs(page);
  const backToApp = page.getByRole('button', { name: '返回应用' });
  await backToApp.waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {});
  if (await backToApp.isVisible().catch(() => false)) {
    await backToApp.click();
    await expect(backToApp).toBeHidden({ timeout: 10_000 });
  }
  await expect(page.getByTestId('sidebar-capability-zone')).toBeVisible({ timeout: 15_000 });
}

async function createSession(request: APIRequestContext, auth: string, title: string): Promise<string> {
  const response = await request.post('/api/sessions', {
    data: { title }, headers: { Authorization: `Bearer ${auth}` },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).data.id as string;
}

async function seed(request: APIRequestContext, auth: string, sessionId: string, messages: Message[]): Promise<void> {
  const response = await request.post('/api/dev/seed-messages', {
    data: { sessionId, messages }, headers: { Authorization: `Bearer ${auth}` },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

function conversation(prefix: string, turns: number, repetitions = 14): Message[] {
  const now = Date.now();
  return Array.from({ length: turns }, (_, index): Message[] => [
    { id: `${prefix}-u${index}`, role: 'user', content: `第 ${index + 1} 轮：把销售表按月份汇总，再说说这个月的变化`, timestamp: now + index * 3 },
    {
      id: `${prefix}-a${index}`, role: 'assistant',
      content: `第 ${index + 1} 轮汇总好了。\n\n${'按月份汇总后，空值先剔除，再看环比变化。'.repeat(repetitions)}\n\n这个月的变化主要来自新客户。`,
      timestamp: now + index * 3 + 1,
    },
  ]).flat();
}

async function open(page: Page, sessionId: string): Promise<void> {
  await page.locator(`[data-session-id="${sessionId}"]`).first().click();
  await expect(page.locator(`[data-session-id="${sessionId}"][aria-current="true"]`).first()).toBeVisible({ timeout: 10_000 });
  await expect(page.locator(`${SCROLLER} [data-trace-turn-id]`).first()).toBeVisible({ timeout: 15_000 });
}

async function bottomGap(page: Page): Promise<number> {
  return page.locator(SCROLLER).evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight);
}

// 点开长会话前装好逐帧探针：新列表一挂上、用户还看不见它（不论用哪种方式藏）且已有可滚高度，就在它中心发真实滚轮。
async function openWithEntryWheel(page: Page, sessionId: string): Promise<EntryWheelRecord> {
  await page.evaluate((selector) => {
    const initial = document.querySelector(selector);
    const record = { armed: false, dispatched: false, onScroller: false, hiddenAtDispatch: false };
    (window as unknown as { __entryWheel: typeof record }).__entryWheel = record;
    const hiddenFromUser = (scroller: Element) => {
      const style = getComputedStyle(scroller);
      const content = scroller.firstElementChild;
      return style.visibility === 'hidden' || style.opacity === '0'
        || (content !== null && getComputedStyle(content).visibility === 'hidden');
    };
    document.addEventListener('wheel', (event) => {
      const scroller = document.querySelector(selector);
      if (!record.armed || record.dispatched || !scroller || scroller === initial) return;
      record.dispatched = true;
      record.onScroller = event.composedPath().includes(scroller);
      record.hiddenAtDispatch = hiddenFromUser(scroller);
    }, { capture: true });
    const tick = () => {
      const scroller = document.querySelector<HTMLElement>(selector);
      if (scroller && scroller !== initial && hiddenFromUser(scroller)
        && scroller.scrollHeight > scroller.clientHeight + 1) {
        const rect = scroller.getBoundingClientRect();
        record.armed = true;
        void (window as unknown as { e2eEntryWheel: (x: number, y: number) => Promise<void> })
          .e2eEntryWheel(rect.x + rect.width / 2, rect.y + rect.height / 2);
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, SCROLLER);
  await page.locator(`[data-session-id="${sessionId}"]`).first().click();
  await expect.poll(
    () => page.evaluate(() => (window as unknown as { __entryWheel: EntryWheelRecord }).__entryWheel.dispatched),
    { timeout: 15_000 },
  ).toBe(true);
  return page.evaluate(() => (window as unknown as { __entryWheel: EntryWheelRecord }).__entryWheel);
}

test('长会话打开过程中往上滚：滚轮落在还隐藏的列表上，显示后停在上翻处，不被拽回底部', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await ready(page);
  const auth = await page.evaluate(() => (window as unknown as { __CODE_AGENT_TOKEN__: string }).__CODE_AGENT_TOKEN__);
  const longId = await createSession(request, auth, '长会话入场滚轮');
  const shortId = await createSession(request, auth, '短会话');
  await seed(request, auth, longId, conversation('entry-wheel', 40));
  await seed(request, auth, shortId, conversation('entry-short', 1));
  await page.exposeFunction('e2eEntryWheel', async (x: number, y: number) => {
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, -WHEEL_UP_PX);
  });
  await ready(page);

  // 对照：不碰滚轮时长会话落在底部。
  await open(page, longId);
  await expect.poll(() => bottomGap(page), { timeout: 10_000 }).toBeLessThanOrEqual(32);

  // 滚轮要在隐藏期送到；偶尔赶上列表已显示就换个会话再开一次。
  let record: EntryWheelRecord | null = null;
  for (let attempt = 0; attempt < 3 && !record?.hiddenAtDispatch; attempt += 1) {
    await open(page, shortId);
    record = await openWithEntryWheel(page, longId);
  }
  expect(record?.onScroller, 'wheel must land on the conversation list, not the container around it').toBe(true);
  expect(record?.hiddenAtDispatch, 'wheel must arrive while the list is still hidden for entry').toBe(true);

  await page.waitForTimeout(3_000);
  expect(await bottomGap(page)).toBeGreaterThanOrEqual(WHEEL_UP_PX / 2);
  await expect(page.getByRole('button', { name: '回到底部' })).toBeVisible();
});

async function observeNextWheel(page: Page) {
  await page.evaluate((selector) => {
    Object.assign(window, { entryDispatch: undefined });
    let clickedAt = 0;
    document.addEventListener('click', () => { clickedAt = performance.now(); }, { capture: true, once: true });
    document.addEventListener('wheel', (event) => {
      const target = event.target as Element;
      const skeleton = document.querySelector('[data-testid="session-switch-skeleton"]');
      const record = {
        scrollerAtDispatch: document.querySelector(selector)?.tagName ?? null,
        skeletonVisible: Boolean(skeleton?.getClientRects().length),
        receiver: target.tagName + '.' + target.classList.toString().split(' ').join('.'),
        trusted: event.isTrusted,
        clickToWheelMs: performance.now() - clickedAt,
      };
      Object.assign(window, { entryDispatch: record });
    }, { capture: true, once: true });
  }, SCROLLER);
}

async function readDispatch(page: Page) {
  const handle = await page.waitForFunction(() => (window as unknown as {
    entryDispatch: {
      scrollerAtDispatch: string | null;
      skeletonVisible: boolean;
      receiver: string;
      trusted: boolean;
      clickToWheelMs: number;
    };
  }).entryDispatch);
  return handle.jsonValue();
}

async function prepareHistory(page: Page, request: APIRequestContext, prefix: string, repetitions = 14) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await ready(page);
  const auth = await page.evaluate(() => (window as unknown as { __CODE_AGENT_TOKEN__: string }).__CODE_AGENT_TOKEN__);
  const id = await createSession(request, auth, '月度销售汇总');
  const short = await createSession(request, auth, '本月变化');
  const uniquePrefix = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  await seed(request, auth, id, conversation(uniquePrefix, 40, repetitions));
  await seed(request, auth, short, conversation(uniquePrefix + '-short', 1));
  await ready(page);
  return { id, short };
}

// Shorter rows force Virtuoso to measure previously unseen cards on the first page up.
for (const [label, repetitions] of [['标准回复', 14], ['短回复', 3]] as const) {
  test(`长会话换入更多卡片后，隐藏期和显示后的滚轮位移不漂移（${label}）`, async ({ page, request }) => {
    const { id, short } = await prepareHistory(page, request, 'spacing-' + repetitions, repetitions);
    await open(page, short);
    await open(page, id);
    await expect.poll(() => bottomGap(page)).toBeLessThanOrEqual(32);
    const initial = await bottomGap(page);
    console.log('no-wheel gap=' + initial);
    expect(initial).toBeLessThanOrEqual(32);

    const wheel = async (x: number, y: number) => {
      await page.mouse.move(x, y);
      await page.mouse.wheel(0, -WHEEL_UP_PX);
    };
    const checkGap = async (phase: string) => {
      await page.waitForTimeout(3000);
      const gap = await bottomGap(page);
      console.log(phase + ' gap=' + gap);
      expect(gap).toBeGreaterThanOrEqual(972);
      expect(gap).toBeLessThanOrEqual(1208);
    };
    const box = await page.locator(SCROLLER).boundingBox();
    if (!box) throw new Error('Missing chat bounds');
    await wheel(box.x + box.width / 2, box.y + box.height / 2);
    await checkGap('revealed');

    await page.exposeFunction('e2eEntryWheel', wheel);
    let record: EntryWheelRecord | null = null;
    for (let attempt = 0; attempt < 3 && !record?.hiddenAtDispatch; attempt += 1) {
      await open(page, short);
      record = await openWithEntryWheel(page, id);
    }
    expect(record?.onScroller).toBe(true);
    expect(record?.hiddenAtDispatch).toBe(true);
    await expect(page.locator(`${SCROLLER} [data-trace-turn-id]`).first()).toBeVisible();
    await checkGap('mounted-hidden');
  });
}

for (const skeletonVisible of [false, true]) {
  test(`长会话列表挂载前上翻，揭示后保留位置（骨架屏${skeletonVisible ? '已显示' : '未显示'}）`, async ({ page, request }) => {
    const prefix = skeletonVisible ? 'skeleton' : 'loading';
    const { id, short } = await prepareHistory(page, request, prefix);
    let delays = 0;
    await page.route('**/api/domain/session/load', async (route) => {
      const req = route.request();
      if (req.method() === 'POST' && req.postDataJSON()?.payload?.sessionId === id) {
        delays += 1;
        await new Promise(resolve => setTimeout(resolve, 1500));
      }
      await route.continue();
    });
    // A busy browser may dispatch after the skeleton timer. Resample only
    // missed timing, never a measured gap. Let each history request finish.
    let dispatch: Awaited<ReturnType<typeof readDispatch>>;
    let attempts = 0;
    do {
      await open(page, short);
      const box = await page.locator(SCROLLER).boundingBox();
      if (!box) throw new Error('Missing chat bounds');
      const priorDelays = delays;
      await observeNextWheel(page);
      const row = page.locator(`[data-session-id="${id}"]`).first();
      const moveToChat = () => page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      if (skeletonVisible) {
        await row.click();
        await moveToChat();
        await expect(page.getByTestId('session-switch-skeleton')).toBeVisible();
        await page.mouse.wheel(0, -WHEEL_UP_PX);
      } else {
        // Queue the inputs in order without spending the 150 ms window on round trips.
        await row.hover();
        await page.mouse.down();
        await Promise.all([page.mouse.up(), moveToChat(), page.mouse.wheel(0, -WHEEL_UP_PX)]);
      }
      dispatch = await readDispatch(page);
      console.log(prefix, dispatch);
      expect(dispatch.scrollerAtDispatch).toBeNull();
      expect(dispatch.trusted).toBe(true);
      await expect(page.locator(`${SCROLLER} [data-trace-turn-id]`).first()).toBeVisible();
      expect(delays).toBeGreaterThan(priorDelays);
      attempts += 1;
    } while (!skeletonVisible && dispatch.skeletonVisible && attempts < 3);
    expect(dispatch.skeletonVisible).toBe(skeletonVisible);
    await page.waitForTimeout(3000);
    const gap = await bottomGap(page);
    console.log(`${prefix} scrollerAtDispatch=${dispatch.scrollerAtDispatch} receiver=${dispatch.receiver} gap=${gap}`);
    expect(gap).toBeGreaterThanOrEqual(600);
    await expect(page.getByRole('button', { name: '回到底部' })).toBeVisible();
  });
}
