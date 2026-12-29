import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, type Locator } from '@playwright/test';

const evidenceDir = process.env.SESSION_ITEMS_EVIDENCE_DIR || path.resolve('test-results/session-items-visual');
const status = {
  zh: { delivered: '已交付待验收', waiting: '等外部', needsYou: '等你', done: '已完成', mark: '标为完成', drop: '取消事项' },
  en: { delivered: 'Delivered, waiting for your check', waiting: 'Waiting on others', needsYou: 'Needs you', done: 'Done', mark: 'Mark as done', drop: 'Drop it' },
};

/** jsdom has no layout, so whether text fits can only be read here. */
const sizes = (target: Locator) => target.evaluate(el => ({ scroll: el.scrollWidth, client: el.clientWidth }));

async function expectWithin(target: Locator, box: Locator) {
  const [inner, outer] = [await target.boundingBox(), await box.boundingBox()];
  expect(inner!.x).toBeGreaterThanOrEqual(outer!.x);
  expect(inner!.x + inner!.width).toBeLessThanOrEqual(outer!.x + outer!.width);
}

async function expectShown(target: Locator, box: Locator) {
  await target.scrollIntoViewIfNeeded();
  await expect(target).toBeInViewport({ ratio: 1 });
  await expectWithin(target, box);
}

for (const lang of ['zh', 'en'] as const) for (const name of ['latin', 'zh'] as const) for (const width of [1440, 760]) {
  test(`long content stays inside the item card: ${lang} UI, ${name} names, ${width}px`, async ({ page }) => {
    await mkdir(evidenceDir, { recursive: true });
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/tests/renderer/visual/session-items.html?lang=${lang}&name=${name}`);
    const cards = page.getByTestId('session-item');
    await expect(cards.first()).toBeVisible();
    await page.locator('details > summary').click();
    await expect(cards).toHaveCount(4);
    const list = cards.first().locator('..');
    const copy = status[lang];
    const shot = (view: string) => page.screenshot({ path: path.join(evidenceDir, `${lang}-${name}-${view}-${width}.png`) });

    for (const [index, state] of (['delivered', 'waiting', 'needsYou', 'done'] as const).entries()) {
      const card = cards.nth(index);
      const header = card.getByRole('button', { expanded: false });
      await expectShown(header.getByText(copy[state], { exact: true }), card);
      await header.click();
      await expectShown(card.getByRole('button', { expanded: true }).getByText(copy[state], { exact: true }), card);
      await shot(state);
      for (const file of await card.locator('button[title$=".md"]').all()) {
        await expectShown(file, card);
        // The whole name stays readable although the button shows the start of it.
        expect(await file.getAttribute('title')).toBe(await file.textContent());
        const label = file.locator('.truncate');
        const { scroll, client } = await sizes(label);
        expect(scroll).toBeGreaterThan(client);
        expect(await label.evaluate(el => getComputedStyle(el).textOverflow)).toBe('ellipsis');
      }
      if (state !== 'done') for (const action of [copy.mark, copy.drop]) await expectShown(card.getByRole('button', { name: action }), card);
      if (state === 'delivered') {
        // A text answer is shown the way the chat shows it, not with the marks the model wrote.
        const answer = card.getByTestId('item-answer');
        await expect(answer.locator('strong')).toBeVisible();
        await expect(answer).not.toContainText(/\*\*|##|`/);
        // Links with an icon are as wide as their longest word unless they may break it.
        const links = await answer.locator('.inline-flex').all();
        expect(links.length).toBeGreaterThanOrEqual(2);
        for (const link of links) await expectWithin(link, card);
        await answer.scrollIntoViewIfNeeded();
        await shot('answer');
      }
      const inside = await sizes(card);
      expect(inside.scroll).toBeLessThanOrEqual(inside.client);
    }
    const listed = await sizes(list);
    console.log(`list ${lang} ${name} ${width}: ${listed.scroll}/${listed.client}`);
    expect(listed.scroll).toBeLessThanOrEqual(listed.client);

    // The question before closing lists the running work by title.
    await cards.first().getByRole('button', { name: copy.mark }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    for (const part of [dialog, dialog.locator('ul')]) {
      const { scroll, client } = await sizes(part);
      expect(scroll).toBeLessThanOrEqual(client);
    }
    await expectShown(dialog.getByRole('button', { name: copy.mark }), dialog);
    await shot('confirm');
  });
}
