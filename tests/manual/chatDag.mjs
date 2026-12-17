// Run with node --test tests/manual/chatDag.mjs against a fresh English
// neo-realrun service (NEO_REALRUN_DIR). This consumes two subscription turns.
import process from 'node:process';
import console from 'node:console';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

test('ordinary chat graph backfills after completion', async () => {
  const { port, token } = JSON.parse(await readFile(join(process.env.NEO_REALRUN_DIR, 'state.json'), 'utf8'));
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.addInitScript(value => Object.defineProperty(globalThis, '__CODE_AGENT_TOKEN__', { value }), token);
    const graphs = [];
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.enable');
    cdp.on('Network.eventSourceMessageReceived', ({ data }) => {
      const frame = JSON.parse(data);
      if (frame.channel === 'dag:event') graphs.push(frame.args);
    });
    await page.goto(`http://127.0.0.1:${port}`);
    const click = text => page.getByText(text, { exact: true }).first().click();
    const input = page.locator('[data-chat-input]');
    await input.waitFor();
    await page.keyboard.press('Meta+,');
    await click('Appearance');
    await click('Detailed');
    await page.keyboard.press('Escape');
    await click('New task');
    const prompts = [
      'Write a detailed, one-page briefing for welcoming volunteers at a community book swap, covering setup, check-in, and closing.',
      'Draft a detailed checklist for packing and labeling the remaining books after the swap.',
    ];
    for (const prompt of prompts) {
      await input.fill(prompt);
      const run = page.waitForResponse(response => response.url().endsWith('/api/run') && response.request().method() === 'POST');
      await input.press('Enter');
      const response = await run;
      assert.equal(await response.finished(), null);
      assert.ok((await response.text()).includes('agent_complete'));
    }
    await page.keyboard.press('Meta+k');
    await click('Show DAG');
    const panel = page.getByTestId('workflow-panel');
    await panel.waitFor();
    const node = panel.locator('.react-flow__node');
    await node.waitFor({ timeout: 5000 }).catch(() => {});
    console.log(await panel.innerText());
    assert.equal(await node.count(), 1, 'second turn must be present on first open');
    assert.ok(await node.isVisible());
    assert.match(await node.innerText(), /Completed/);
    assert.ok((await node.innerText()).includes(prompts[1]));
    assert.doesNotMatch(await panel.innerText(), /welcoming volunteers/);
    const init = graphs.filter(event => event.type === 'dag:init');
    assert.equal(init.length, 2);
    assert.notEqual(init[0].dagId, init[1].dagId);
    assert.equal(await panel.locator('[data-dag-id]').getAttribute('data-dag-id'), init[1].dagId);
  } finally {
    await browser.close();
  }
});
