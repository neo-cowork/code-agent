import { readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { expect, test } from './fixtures/axeTest';
import { l1WebHost } from './fixtures/l1WebHost';
import type { MessageAttachment } from '../../src/shared/contract';

const folder = '合同样本';
const contract = '采购合同-文字层.pdf';
const names = [contract, 'scan-contract.pdf', 'budget.xlsx', 'notes.txt'];
const directory = resolve('tests/fixtures/folder-attachment', folder);
const refusal = '预算表无法按文字读取。';

test.use({ baseURL: l1WebHost(({ input, tools, results }) => {
  // Only use per-file absolute paths exposed to the model by the host.
  const pdf = input.match(/`([^`]+\/uploads\/[a-f0-9-]+\/合同样本\/采购合同-文字层\.pdf)`/i)?.[1];
  const workbook = input.match(/`([^`]+\/uploads\/[a-f0-9-]+\/合同样本\/budget\.xlsx)`/i)?.[1];
  if (!results.length && tools.includes('ReadDocument') && pdf) {
    return { name: 'ReadDocument', args: { file_path: pdf } };
  }
  const text = results[0];
  if (text?.includes('CONTRACT-CLAUSE-ALPHA-2026') && text.includes('Deliver 12 sample units within 30 days.')) {
    if (results.length === 1 && tools.includes('Read') && workbook) {
      return { name: 'Read', args: { file_path: workbook } };
    }
    if (/cannot be read as text|Use (read_xlsx|ExcelAutomate) tool instead/.test(results[1])
      && !/PK\\u0003|�|ENOENT/.test(results[1])) return refusal;
  }
  return '检查结束。';
}) });

test('L1 folder PDF upload preserves CJK names, merges duplicate notes and refuses binary text', async ({ page, request }) => {
  await page.goto('/');
  await page.getByTestId('sidebar-new-task').click();
  const composer = page.locator('[data-chat-input]');
  await expect(composer).toBeVisible();
  await composer.fill('检查合同和预算。');
  // Sample the whole visible page during uploads and tool calls, including transient cards and toasts.
  const leaked = await page.evaluateHandle(() => {
    const state = { found: false };
    new MutationObserver(() => {
      if (/\/var\/folders\/|code-agent-uploads|\/uploads\/|pdftotext|pdfinfo|ENOENT|�/i.test(document.body.innerText)) {
        state.found = true;
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
    return state;
  });
  const uploaded = page.waitForResponse('**/api/upload/temp/batch');
  // Playwright cannot drag an OS directory into WebKit. Supply only the browser
  // entry boundary. React traverses it and performs the multipart upload.
  await composer.evaluate((editor, { folder, entries }) => {
    const children = entries.map(({ name, bytes }) => ({
      name, isFile: true,
      file: (done: (file: File) => void) => done(new File([new Uint8Array(bytes)], name)),
    }));
    const directory = {
      isDirectory: true, name: folder,
      createReader: () => ({ readEntries: (done: (files: typeof children) => void) => done(children.splice(0)) }),
    };
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', {
      value: { files: [], types: ['Files'], items: [{ kind: 'file', webkitGetAsEntry: () => directory }] },
    });
    editor.dispatchEvent(event);
  }, { folder, entries: names.map(name => ({ name, bytes: [...readFileSync(join(directory, name))] })) });

  const response = await uploaded;
  expect(response.ok()).toBe(true);
  const batch: { root: string; files: { path: string; relativePath: string }[] } = await response.json();
  expect(basename(resolve(batch.root, '..'))).toBe('uploads');
  expect(batch.files.map(file => file.relativePath)).toEqual(names.map(name => `${folder}/${name}`));
  const chip = composer.getByRole('group', { name: folder, exact: true });
  await expect(chip).toBeVisible();

  const picker = page.locator('input[type=file][multiple][accept*=".pdf"]').first();
  const notes = join(directory, 'notes.txt');
  await picker.setInputFiles(notes);
  const noteChip = composer.getByRole('group', { name: 'notes.txt', exact: true });
  await expect(noteChip).toBeVisible();
  await picker.setInputFiles(notes);
  const toast = page.getByText(/notes\.txt (已添加，无需重复添加|is already attached)/);
  await expect(toast).toBeVisible();
  await expect(noteChip).toHaveCount(1);
  await expect(chip).toHaveCount(1);
  expect(await leaked.jsonValue()).toEqual({ found: false });
  const run = page.waitForRequest('**/api/run');
  await composer.press('Enter');
  const { sessionId } = (await run).postDataJSON();
  await expect(toast).toBeHidden();
  await expect(page.getByText(refusal).first()).toBeVisible({ timeout: 20_000 });
  expect(await leaked.jsonValue()).toEqual({ found: false });
  await expect(page.getByTestId('permission-card')).toHaveCount(0);

  const token = await page.evaluate(() => {
    const value = '__CODE_AGENT_TOKEN__' in window && window.__CODE_AGENT_TOKEN__;
    if (typeof value !== 'string' || !value) throw new Error('Missing web host token');
    return value;
  });
  const session = await request.get(`/api/sessions/${sessionId}`, { headers: { Authorization: `Bearer ${token}` } });
  expect(session.ok()).toBe(true);
  const { data } = await session.json();
  const messages: { attachments?: MessageAttachment[] }[] = data.messages;
  const stored = messages.flatMap(message => message.attachments ?? []).find(item => item.category === 'folder');
  expect(stored?.name).toBe(folder);
  expect(stored?.files).toHaveLength(names.length);
  for (const file of batch.files) {
    expect(file.path).toBe(join(batch.root, file.relativePath));
    expect(readFileSync(file.path)).toEqual(readFileSync(join(directory, basename(file.path))));
    const entry = stored?.files?.find(item => item.path === file.relativePath);
    expect(entry?.absolutePath).toBe(file.path);
    if (!file.path.endsWith('.txt')) {
      expect(entry?.binary).toBe(true);
      expect(entry?.content).toBeUndefined();
    }
  }
});
