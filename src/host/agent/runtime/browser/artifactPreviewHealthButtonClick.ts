// button_no_response 点击探针 — N-ORPHAN-WIRE-DASHBOARD-VALIDATOR。
//
// anti-Potemkin：viewport 循环只读不点；这里回到第一个 viewport、重载页面拿干净
// 状态，按文档顺序点击可见且启用的 <button>（绝不点 <a>，导航副作用不可控）。
// 响应判据 = settle 窗口内有 meaningful DOM mutation（忽略 class/style/data-*/
// aria-* 属性变化）、点击后 document.body.innerText 有差异（纯 class 切换的 tab
// 靠可见性变化走这条臂）、或 window / 按钮最近可滚动祖先发生 >= 位移门槛的滚动
// （锚点导航按钮常只滚动不碰 DOM，FU1 补的第三臂）。探针自身异常 => warn 带可
// 区分原因、返回 undefined，不发 finding（fail-open 但不静默）。

import type { Frame, JSHandle, Page } from 'playwright';
import { ARTIFACT_PREVIEW_HEALTH } from '../../../../shared/constants/previewHealth';
import { createLogger } from '../../../services/infra/logger';

const logger = createLogger('ArtifactPreviewHealth', { lane: 'browser' });

interface ClickObservation {
  /** false = 页面没有可见且启用的 <button>（不是缺陷）；探针异常时整个字段缺省。 */
  checked: boolean;
  responded?: boolean;
  mutations?: number;
  textChanged?: boolean;
  /** settle 窗口内 window / 最近可滚动祖先相对点击前的最大绝对位移（px）。 */
  scrollDelta?: number;
  clickError?: string;
}

interface ButtonResult extends ClickObservation {
  label: string;
  skipped: boolean;
}

export interface ArtifactPreviewHealthButtonClickDiagnostics extends ClickObservation {
  // Keep the first click observation above for existing diagnostics consumers.
  results?: ButtonResult[];
  notReached?: number;
  navigated?: boolean;
}

export async function probeArtifactButtonClick(args: {
  page: Page;
  url: string;
  viewport: { name: string; width: number; height: number };
  remainingMs: () => number;
}): Promise<ArtifactPreviewHealthButtonClickDiagnostics | undefined> {
  const { page, url, viewport, remainingMs } = args;
  const results: ButtonResult[] = [];
  let total = 0;
  let navigated = false;
  let initialUrl = '';
  const onNavigation = (frame: Frame) => {
    if (frame === page.mainFrame() && frame.url().split('#')[0] !== initialUrl) navigated = true;
  };
  try {
    if (remainingMs() <= 0) return undefined;
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: Math.max(1, remainingMs()) });
    // Preserve the existing minimum window for the first click even after slow
    // viewport loads. Snapshot it once so later clicks cannot renew that window.
    const deadline = Date.now() + remainingMs();
    initialUrl = page.url().split('#')[0];
    page.on('framenavigated', onNavigation);
    await page.waitForTimeout(ARTIFACT_PREVIEW_HEALTH.SETTLE_MS);
    // Keep node identity across removals/reordering without mutating the page.
    const plan = await page.evaluateHandle((minSize) => {
      const query = {
        visible() {
          return [...document.querySelectorAll('button')].filter((element) => {
            const rect = element.getBoundingClientRect();
            const style = window.getComputedStyle(element);
            return rect.width > minSize && rect.height > minSize
              && style.visibility !== 'hidden' && style.display !== 'none'
              && Number(style.opacity || '1') !== 0
              && rect.bottom >= 0 && rect.right >= 0
              && rect.top <= window.innerHeight && rect.left <= window.innerWidth;
          });
        },
      };
      return { query, buttons: query.visible() };
    }, ARTIFACT_PREVIEW_HEALTH.VISIBLE_ELEMENT_MIN_SIZE_PX);
    try {
      total = await plan.evaluate(({ buttons }) => buttons.length);
      let clicks = 0;
      for (let index = 0; index < total && !navigated; index++) {
        if (clicks >= ARTIFACT_PREVIEW_HEALTH.BUTTON_CLICK_MAX_BUTTONS
          || deadline - Date.now() < ARTIFACT_PREVIEW_HEALTH.BUTTON_CLICK_SETTLE_MS) break;
        const target = await plan.evaluateHandle(({ buttons }, position) => buttons[position], index);
        try {
          const { label, skipped } = await plan.evaluate(({ query }, button) => ({
            label: (button.textContent ?? '').trim().slice(0, 40),
            // Start can enable an initially disabled Pause on the same load.
            skipped: button.matches(':disabled') || !query.visible().includes(button),
          }), target);
          if (skipped) {
            results.push({ label, skipped, checked: false });
            continue;
          }
          if (navigated) break;
          clicks++;
          try {
            const observation = await observeClick(target);
            results.push({ label, skipped, ...observation, responded: navigated || observation.responded });
          } catch (error) {
            // Chromium can destroy the context before Playwright delivers framenavigated.
            if (!navigated && !/execution context was destroyed/i.test(String(error))) throw error;
            navigated = true;
            // Document destruction interrupts the settle timer. Navigation itself is a response.
            results.push({ label, skipped, checked: true, responded: true });
          }
        } finally {
          await target.dispose();
        }
      }
    } finally {
      await plan.dispose();
    }
  } catch (error) {
    logger.warn('Artifact preview health button click probe failed (fail-open)', {
      reason: error instanceof Error ? error.message : String(error),
    });
    if (!total && !navigated) return undefined;
  } finally {
    page.off('framenavigated', onNavigation);
  }
  if (navigated) logger.warn('Artifact preview health button probe stopped on navigation (fail-open)');
  if (!total && !navigated) return { checked: false };
  const first = results.find((result) => result.checked);
  return {
    checked: Boolean(first),
    responded: first?.responded,
    mutations: first?.mutations,
    textChanged: first?.textChanged,
    scrollDelta: first?.scrollDelta,
    clickError: first?.clickError,
    results,
    notReached: total - results.length,
    navigated,
  };
}

async function observeClick(button: JSHandle<HTMLButtonElement>): Promise<ClickObservation> {
  return button.evaluate((target, { settleMs, scrollDeltaMinPx }) => {
    const textBefore = document.body?.innerText ?? '';

    // scroll 臂（FU1）：点击前记录 window 滚动位 + 按钮最近的可滚动祖先（首个
    // overflow auto/scroll 且实际溢出的祖先；找不到就退回 documentElement——
    // 其 scrollTop/scrollLeft 与 window 滚动位同源，重复追踪无害）。settle 窗口
    // 内用 capture 滚动监听追相对起点的最大绝对位移（scroll 事件不冒泡但可捕获
    // 到 window），settle 结束时再比对一次终值，平滑滚动未停也计入。
    let scrollableAncestor: HTMLElement | null = null;
    for (let node = target.parentElement; node; node = node.parentElement) {
      const nodeStyle = window.getComputedStyle(node);
      const scrollsSelf = nodeStyle.overflowX === 'auto' || nodeStyle.overflowX === 'scroll'
        || nodeStyle.overflowY === 'auto' || nodeStyle.overflowY === 'scroll';
      if (scrollsSelf && (node.scrollHeight > node.clientHeight || node.scrollWidth > node.clientWidth)) {
        scrollableAncestor = node;
        break;
      }
    }
    const scroller = scrollableAncestor ?? document.documentElement;
    const scrollStart = {
      x: window.scrollX,
      y: window.scrollY,
      top: scroller.scrollTop,
      left: scroller.scrollLeft,
    };
    let scrollDelta = 0;
    const scrollAbort = new AbortController();
    window.addEventListener('scroll', () => {
      // 监听器保持内联箭头（见上方 keepNames 约束）；这份位移表达式与 settle
      // 终值比对的那份刻意各写一份，不抽共享 helper。
      const delta = Math.max(
        Math.abs(window.scrollX - scrollStart.x),
        Math.abs(window.scrollY - scrollStart.y),
        Math.abs(scroller.scrollTop - scrollStart.top),
        Math.abs(scroller.scrollLeft - scrollStart.left),
      );
      if (delta > scrollDelta) scrollDelta = delta;
    }, { capture: true, signal: scrollAbort.signal });

    let mutations = 0;
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        // class/style/data-*/aria-* 属性变化是 :focus/:active/hover 衍生的伪
        // mutation，不算 meaningful state change。
        if (record.type === 'attributes') {
          const name = record.attributeName ?? '';
          if (
            name === 'class'
            || name === 'style'
            || name.startsWith('data-')
            || name.startsWith('aria-')
          ) {
            continue;
          }
        }
        mutations += 1;
      }
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
    });

    let clickError: string | undefined;
    try {
      target.click();
    } catch (error) {
      clickError = error instanceof Error ? error.message : String(error);
    }

    return new Promise<ClickObservation>((resolve) => {
      window.setTimeout(() => {
        observer.disconnect();
        scrollAbort.abort();
        const endDelta = Math.max(
          Math.abs(window.scrollX - scrollStart.x),
          Math.abs(window.scrollY - scrollStart.y),
          Math.abs(scroller.scrollTop - scrollStart.top),
          Math.abs(scroller.scrollLeft - scrollStart.left),
        );
        if (endDelta > scrollDelta) scrollDelta = endDelta;
        const textAfter = document.body?.innerText ?? '';
        const textChanged = textBefore !== textAfter;
        resolve({
          checked: true,
          responded: mutations > 0 || textChanged || scrollDelta >= scrollDeltaMinPx,
          mutations,
          textChanged,
          scrollDelta,
          ...(clickError ? { clickError } : {}),
        });
      }, settleMs);
    });
  }, {
    settleMs: ARTIFACT_PREVIEW_HEALTH.BUTTON_CLICK_SETTLE_MS,
    scrollDeltaMinPx: ARTIFACT_PREVIEW_HEALTH.BUTTON_CLICK_SCROLL_DELTA_PX,
  });
}
