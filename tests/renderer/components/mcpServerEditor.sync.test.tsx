// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  McpServerEditor,
  type McpServerConfig,
} from '../../../src/renderer/components/features/settings/McpServerEditor';

afterEach(cleanup);

const stdio = { name: '旧名', type: 'stdio', command: 'node' } as const;
const http = { name: '旧名', type: 'http', url: 'https://example.test/mcp' } as const;

function openEditor(initialConfig: McpServerConfig = stdio) {
  const onSave = vi.fn();
  render(<McpServerEditor isOpen initialConfig={initialConfig} onClose={vi.fn()} onSave={onSave} />);
  return onSave;
}

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const clickSave = () => act(async () => {
  click('保存');
});
const nameInput = () => screen.getAllByRole('textbox')[0] as HTMLInputElement;
const textarea = () => screen.getByRole('dialog').querySelector('textarea')!;
const change = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });
const editJson = (draft: object) => change(textarea(), JSON.stringify(draft));

describe.each(['Form', 'JSON'])('save from %s', (view) => {
  const switchIfNeeded = () => {
    if (view === 'Form') click('表单');
  };

  it.each([stdio, http])('① keeps the latest $type header name', async (config) => {
    const save = openEditor(config);
    click('JSON');
    change(nameInput(), '新名');
    switchIfNeeded();
    expect(nameInput().value).toBe('新名');
    await clickSave();
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ ...config, name: '新名' }));
  });

  it('② JSON then header survives unrelated JSON changes', async () => {
    const save = openEditor();
    click('JSON');
    editJson({ ...stdio, name: '新名称' });
    expect(nameInput().value).toBe('新名称');
    change(nameInput(), '最终名称');
    editJson({ ...stdio, name: '新名称', command: 'npx' });
    switchIfNeeded();
    expect(nameInput().value).toBe('最终名称');
    await clickSave();
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ name: '最终名称', command: 'npx' }));
  });

  it('② header then JSON updates the name live', async () => {
    const save = openEditor();
    click('JSON');
    change(nameInput(), '新名');
    editJson({ ...stdio, name: '最终名称' });
    expect(nameInput().value).toBe('最终名称');
    switchIfNeeded();
    await clickSave();
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ name: '最终名称' }));
  });

  it('③ keeps the HTTP pill while editing the JSON URL', async () => {
    const save = openEditor();
    click('JSON');
    click('HTTP');
    editJson({ ...stdio, url: http.url });
    switchIfNeeded();
    expect(screen.getByRole('button', { name: 'HTTP', pressed: true })).toBeTruthy();
    await clickSave();
    expect(save).toHaveBeenCalledWith(expect.objectContaining(http));
  });
});

it('② blocks invalid JSON and preserves the header through repair', async () => {
  const save = openEditor();
  click('JSON');
  change(textarea(), '{"name":"draft",');
  expect(nameInput().value).toBe('旧名');
  change(nameInput(), '新名');
  click('表单');
  expect(screen.getByText('JSON 格式错误')).toBeTruthy();
  expect(textarea().value).toBe('{"name":"draft",');
  await clickSave();
  expect(screen.getByText('JSON 格式错误，无法保存')).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
  editJson(stdio);
  click('表单');
  expect(nameInput().value).toBe('新名');
});

it('③ JSON type selects HTTP live and in Form', () => {
  openEditor();
  click('JSON');
  editJson(http);
  expect(screen.getByRole('button', { name: 'HTTP', pressed: true })).toBeTruthy();
  click('表单');
  expect(screen.getByRole('button', { name: 'HTTP', pressed: true })).toBeTruthy();
  expect(screen.getByDisplayValue(http.url)).toBeTruthy();
});

it('④ keeps commas and embedded spaces through Form → JSON → Form → save', async () => {
  const args = ['--tools=read,write', '/tmp/a b'];
  const save = openEditor({ ...stdio, args });
  expect(textarea().value).toBe(args.join('\n'));
  click('JSON');
  expect(JSON.parse(textarea().value).args).toEqual(args);
  click('表单');
  expect(textarea().value).toBe(args.join('\n'));
  await clickSave();
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ args }));
});

it('④ preserves Enter during typing and trims only argument boundaries', async () => {
  const save = openEditor();
  const field = screen.getByRole('textbox', { name: '参数' }) as HTMLTextAreaElement;
  for (const char of ' --tools=read,write \n\n /tmp/a b ') {
    change(field, field.value + char);
  }
  await clickSave();
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ args: ['--tools=read,write', '/tmp/a b'] }));
});
