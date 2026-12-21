// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  McpServerEditor,
  type McpServerConfig,
} from '../../../src/renderer/components/features/settings/McpServerEditor';

afterEach(cleanup);

const stdio = { name: 'weekly', type: 'stdio', command: 'node' } as const;
const valid = { ...stdio, args: ['weekly.js'] };
const error = 'args 应为字符串数组，例如 ["weekly.js"]';

function openEditor(initialConfig?: McpServerConfig) {
  const onSave = vi.fn();
  render(<McpServerEditor isOpen initialConfig={initialConfig} onClose={vi.fn()} onSave={onSave} />);
  return onSave;
}

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const clickSave = () => act(async () => {
  click('保存');
});
const textarea = () => screen.getByRole('dialog').querySelector('textarea')!;
const editJson = (value: string) => fireEvent.change(textarea(), { target: { value } });

function expectForm(args: string) {
  expect(screen.getByDisplayValue('weekly')).toBeTruthy();
  expect(screen.getByDisplayValue('node')).toBeTruthy();
  expect((screen.getByRole('textbox', { name: '参数' }) as HTMLTextAreaElement).value).toBe(args);
}

it('keeps the raw JSON draft on Form with string args and accepts an in-place repair', () => {
  openEditor();
  click('JSON');
  const draft = '{"name":"weekly","type":"stdio","command":"node","args":"weekly.js"}';
  editJson(draft);
  click('表单');
  expect(screen.getByText(error)).toBeTruthy();
  expect(textarea().value).toBe(draft);
  editJson(JSON.stringify(valid));
  expect(screen.queryByText(error)).toBeNull();
  click('表单');
  expectForm('weekly.js');
});

it('round-trips valid args, name and command through Form → JSON → Form', () => {
  openEditor(valid);
  expectForm('weekly.js');
  click('JSON');
  expect(JSON.parse(textarea().value)).toEqual(valid);
  click('表单');
  expectForm('weekly.js');
});

it('opens Form with empty args when args are missing', () => {
  openEditor(valid);
  click('JSON');
  editJson(JSON.stringify(stdio));
  click('表单');
  expectForm('');
});

it.each(['"weekly.js"', '[1]', '["ok",1]', 'null', '0', '{}', 'false'])(
  'blocks JSON save and preserves the draft for args %s',
  async (args) => {
    const onSave = openEditor();
    click('JSON');
    const draft = JSON.stringify({ ...stdio, args: JSON.parse(args) }, null, 2);
    editJson(draft);
    await clickSave();
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByText(error)).toBeTruthy();
    expect(textarea().value).toBe(draft);
  },
);

it('saves valid JSON args as a string array', async () => {
  const onSave = openEditor();
  click('JSON');
  editJson(JSON.stringify(valid));
  await clickSave();
  expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ ...stdio, args: ['weekly.js'] }));
});

it.each(['"weekly.js"', '["weekly.js",1]'])(
  'blocks malformed catalog args %s in Form until corrected',
  async (args) => {
    const onSave = openEditor({ ...stdio, args: JSON.parse(args) });
    await clickSave();
    expect(onSave).not.toHaveBeenCalled();
    expectForm('');
    expect(screen.getByText(/预填参数格式有误/)).toBeTruthy();
    fireEvent.change(textarea(), { target: { value: 'weekly.js' } });
    await clickSave();
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining(valid));
  },
);

it('allows Form save without args', async () => {
  const onSave = openEditor({ ...stdio, args: undefined });
  expectForm('');
  await clickSave();
  expect(onSave).toHaveBeenCalledWith(expect.objectContaining(stdio));
});

for (const type of ['http', 'sse'] as const) {
  const remote = { name: 'weekly', type, url: 'https://example.test/mcp' };

  it(`saves a prefilled ${type} Form without hidden malformed args`, async () => {
    const onSave = openEditor({ ...remote, args: JSON.parse('"weekly.js"') });
    await clickSave();
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining(remote));
    expect(onSave.mock.calls[0][0].args).toBeUndefined();
    expect(screen.queryByText(/预填参数格式有误/)).toBeNull();
  });

  it(`clears the args warning and saves after switching from malformed stdio to ${type}`, async () => {
    const onSave = openEditor({ ...stdio, args: JSON.parse('["weekly.js",1]') });
    expect(screen.getByText(/预填参数格式有误/)).toBeTruthy();
    fireEvent.click(screen.getByText(type.toUpperCase()));
    expect(screen.queryByText(/预填参数格式有误/)).toBeNull();
    fireEvent.change(screen.getByPlaceholderText(/^http:/), { target: { value: remote.url } });
    await clickSave();
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining(remote));
    expect(onSave.mock.calls[0][0].args).toBeUndefined();
  });
}
