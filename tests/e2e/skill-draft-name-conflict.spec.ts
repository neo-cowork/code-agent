import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from './fixtures/axeTest';
import { dismissFirstRunDialogs } from './firstRunDialogs';
import { LEARNING_PIPELINE } from '../../src/shared/constants/memory';

test('keeps a colliding distilled draft visible and preserves the installed skill', async ({ page, request }) => {
  await page.goto('/');
  const auth = await page.evaluate(() => (window as unknown as { __CODE_AGENT_TOKEN__: string }).__CODE_AGENT_TOKEN__);
  const session = await request.post('/api/sessions', {
    headers: { Authorization: `Bearer ${auth}` },
    data: { title: 'Skill draft collision' },
  });
  expect(session.ok(), await session.text()).toBe(true);
  const sessionId: string = (await session.json()).data.id;
  const dataDir = process.env.CODE_AGENT_E2E_DATA_DIR
    || path.join(os.tmpdir(), `code-agent-e2e-data-${process.env.E2E_WEB_PORT}`);
  const name = `handwritten-workflow-${Date.now()}`;
  const id = `${name}-draft`;
  const draftDir = path.join(dataDir, LEARNING_PIPELINE.DRAFTS_DIR_NAME, id);
  const installedDir = path.join(dataDir, 'skills', name);
  const installedPath = path.join(installedDir, 'SKILL.md');
  const original = `---\nname: ${name}\ndescription: Handwritten instructions\n---\n\nKeep my instructions.\n`;
  try {
    await mkdir(installedDir, { recursive: true });
    await mkdir(draftDir, { recursive: true });
    await writeFile(installedPath, original);
    await writeFile(path.join(draftDir, 'SKILL.md'), `---\nname: ${name}\ndescription: Draft instructions\n---\n\n[IF checking invoices]\n\nDraft instructions.\n`);
    await writeFile(path.join(draftDir, 'draft.json'), JSON.stringify({
      id, name, description: 'Draft instructions', patternKey: id,
      origin: 'telemetry-distilled', toolSequence: ['Read'], occurrences: 3,
      status: 'pending', createdAt: Date.now(), sessionId,
    }));

    await page.reload();
    await dismissFirstRunDialogs(page);
    await page.locator(`[data-session-id="${sessionId}"]`).first().click();
    const card = page.getByTestId('skill-draft-card');
    await expect(card.getByRole('alert')).toContainText('已有同名技能');
    const confirm = card.getByRole('button', { name: '采纳' });
    const confirmation = page.waitForResponse(response => response.request().method() === 'POST'
      && response.request().postData()?.includes(id) === true);
    await confirm.click();
    expect(await (await confirmation).text()).toContain('SKILL_DRAFT_NAME_CONFLICT');
    await expect(card.getByRole('alert')).toContainText('已有同名技能');
    await expect(confirm).toBeEnabled();
    expect(await readFile(installedPath, 'utf8')).toBe(original);
    expect(await readFile(path.join(draftDir, 'draft.json'), 'utf8')).toContain('"status":"pending"');
  } finally {
    await rm(draftDir, { recursive: true, force: true });
    await rm(installedDir, { recursive: true, force: true });
  }
});
