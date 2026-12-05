// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import { VOICE_USER_PROFILE } from '../../../src/shared/constants/voice';
import type { VoiceUserProfileView } from '../../../src/shared/contract/voice';

const state = vi.hoisted(() => ({ invoke: vi.fn(), language: 'zh' }));
vi.mock('../../../src/renderer/hooks/useI18n', () => ({
  useI18n: () => ({ t: state.language === 'zh' ? zh : en, language: state.language }),
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invokeDomain: (...args: unknown[]) => state.invoke(...args) },
}));
import { VoiceUserProfileSettings } from '../../../src/renderer/components/features/settings/tabs/VoiceUserProfileSettings';

const header = '[Context — User profile]';
const generatedContent = '- 用户从事策展工作\n最近在做：秋季图录';
const savedContent = '用户正在准备出版图录。';
let automatic: string;
let saved: VoiceUserProfileView;
beforeEach(() => {
  state.language = 'zh';
  automatic = `${header}\n${generatedContent}`;
  saved = { enabled: true, override: null, text: automatic };
  state.invoke.mockReset().mockImplementation(async (_domain, action, payload) => {
    if (action === 'setUserProfile') {
      saved = { ...payload, text: payload.enabled ? payload.override ?? automatic : '' };
    }
    return { ...saved };
  });
});
afterEach(cleanup);

function saveButton() {
  return screen.getByRole<HTMLButtonElement>('button', { name: zh.voice.settings.profileSave });
}

it('renders the automatic profile only in a single editor', async () => {
  render(<VoiceUserProfileSettings />);
  const editor = await screen.findByRole('textbox', { name: '本次通话 Neo 知道的关于你' });
  expect(screen.getAllByRole('textbox')).toEqual([editor]);
  expect(screen.queryByText('用户从事策展工作', { exact: false, selector: ':not(textarea)' })).toBeNull();
});

it('hides the leading internal heading in the generated editor and starts clean', async () => {
  const { container } = render(<VoiceUserProfileSettings />);
  const editor = await screen.findByRole<HTMLTextAreaElement>('textbox');
  expect(editor.value).toBe(generatedContent);
  expect(container.textContent).not.toContain(header);
  expect(saveButton().disabled).toBe(true);

  fireEvent.change(editor, { target: { value: savedContent } });
  expect(saveButton().disabled).toBe(false);
  fireEvent.change(editor, { target: { value: generatedContent } });
  expect(saveButton().disabled).toBe(true);
});

it('hides a legacy heading and preserves user headings and line breaks', async () => {
  const content = '展览笔记\n\n正在整理口述资料。\n下周核对借展清单。';
  const legacy = `${header}\r\n${content.replaceAll('\n', '\r\n')}`;
  saved = { enabled: true, override: legacy, text: legacy };
  const { container } = render(<VoiceUserProfileSettings />);
  const editor = await screen.findByRole<HTMLTextAreaElement>('textbox');
  expect(editor.value).toBe(content);
  expect(container.textContent).not.toContain(header);
  expect(saveButton().disabled).toBe(true);
  expect(saved.override).toBe(legacy);
});

it('preserves a user heading even when it resembles the internal heading', async () => {
  const content = `${header} notes\nExhibition loans`;
  saved = { enabled: true, override: content, text: content };
  render(<VoiceUserProfileSettings />);
  expect((await screen.findByRole<HTMLTextAreaElement>('textbox')).value).toBe(content);
});

it('saves edits with the hidden heading restored, reloads them clean and regenerates in the same editor', async () => {
  const mounted = render(<VoiceUserProfileSettings />);
  const editor = await screen.findByRole<HTMLTextAreaElement>('textbox');
  fireEvent.change(editor, { target: { value: savedContent } });
  fireEvent.click(saveButton());
  await waitFor(() => expect(saveButton().disabled).toBe(true));
  const stored = `${header}\n${savedContent}`;
  expect(state.invoke).toHaveBeenCalledWith(IPC_DOMAINS.VOICE, 'setUserProfile', { enabled: true, override: stored });
  expect(saved.override).toBe(stored);
  expect(editor.value).toBe(savedContent);
  mounted.unmount();
  render(<VoiceUserProfileSettings />);
  const reopened = await screen.findByRole<HTMLTextAreaElement>('textbox');
  expect(reopened.value).toBe(savedContent);
  expect(saveButton().disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: zh.voice.settings.profileRegenerate }));
  await waitFor(() => expect(reopened.value).toBe(generatedContent));
  expect(saved.override).toBeNull();
  expect(saveButton().disabled).toBe(true);
});

it('turns off injection while preserving the override and restores it on enable', async () => {
  saved = { enabled: true, override: savedContent, text: savedContent };
  render(<VoiceUserProfileSettings />);
  fireEvent.click(await screen.findByRole('switch', { name: zh.voice.settings.profileEnabled }));
  await screen.findByText(zh.voice.settings.profileOff);
  expect(saved).toEqual({ enabled: false, override: savedContent, text: '' });
  expect(screen.queryByRole('textbox')).toBeNull();
  fireEvent.click(screen.getByRole('switch'));
  expect((await screen.findByRole<HTMLTextAreaElement>('textbox')).value).toBe(savedContent);
});

it('reports failed writes, keeps the draft editable and preserves the last saved override', async () => {
  saved = { enabled: true, override: savedContent, text: savedContent };
  const mounted = render(<VoiceUserProfileSettings />);
  const editor = await screen.findByRole<HTMLTextAreaElement>('textbox');
  state.invoke.mockRejectedValueOnce(new Error('VOICE_USER_PROFILE_INVALID'));
  const rejected = '你是我的儿子';
  fireEvent.change(editor, { target: { value: rejected } });
  fireEvent.click(saveButton());
  expect((await screen.findByRole('alert')).textContent).toBe(zh.voice.settings.profileError);
  expect(editor.value).toBe(rejected);
  expect(editor.disabled).toBe(false);
  expect(saveButton().disabled).toBe(false);
  expect(saved.override).toBe(savedContent);
  mounted.unmount();
  render(<VoiceUserProfileSettings />);
  expect((await screen.findByRole<HTMLTextAreaElement>('textbox')).value).toBe(savedContent);
});

it('localizes the editor and its controls in English', async () => {
  state.language = 'en';
  render(<VoiceUserProfileSettings />);
  await screen.findByRole('textbox', { name: 'What Neo knows about you for this call' });
  screen.getByRole('switch', { name: 'Use information about you, earlier calls, and recent chat in calls' });
  screen.getByRole('button', { name: 'Save changes' });
  screen.getByRole('button', { name: 'Regenerate' });
});

it('shows the project row in English and saves edits in the call format', async () => {
  state.language = 'en';
  const fact = '- The user curates museum exhibitions';
  const projects = ['Ocean Life Exhibition', 'Autumn Exhibition Catalogue'];
  automatic = `${header}\n${fact}\n最近在做：${projects.join('、')}`;
  saved = { enabled: true, override: null, text: automatic };
  const mounted = render(<VoiceUserProfileSettings />);
  const editor = await screen.findByRole<HTMLTextAreaElement>('textbox');
  const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save changes' });
  const projectRow = `Recent projects: ${projects.join(', ')}`;
  expect(editor.value).toBe(`${fact}\n${projectRow}`);
  expect(save.disabled).toBe(true);

  const corrected = `- The user leads curation for the ocean exhibition\n${projectRow}`;
  fireEvent.change(editor, { target: { value: corrected } });
  fireEvent.click(save);
  await waitFor(() => expect(save.disabled).toBe(true));
  expect(saved.override).toBe(`${header}\n- The user leads curation for the ocean exhibition\n最近在做：${projects.join(', ')}`);
  expect(editor.value).toBe(corrected);
  mounted.unmount();
  render(<VoiceUserProfileSettings />);
  const reopened = await screen.findByRole<HTMLTextAreaElement>('textbox');
  expect(reopened.value).toBe(corrected);

  fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
  await waitFor(() => expect(reopened.value).toBe(`${fact}\n${projectRow}`));
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save changes' }).disabled).toBe(true);
});

it('saves a cleared editor as an empty profile without the hidden heading', async () => {
  render(<VoiceUserProfileSettings />);
  const editor = await screen.findByRole<HTMLTextAreaElement>('textbox');
  fireEvent.change(editor, { target: { value: '' } });
  fireEvent.click(saveButton());
  await screen.findByText(zh.voice.settings.profileEmpty);
  expect(saved.override).toBe('');
  expect(editor.value).toBe('');
});

it.each([['zh', zh], ['en', en]] as const)('limits %s typing so the saved profile fits the host limit', async (language, copy) => {
  state.language = language;
  render(<VoiceUserProfileSettings />);
  const editor = await screen.findByRole<HTMLTextAreaElement>('textbox');
  const projectRow = `\n${copy.voice.settings.profileProjectsLabel}Ocean Life Exhibition`;
  fireEvent.change(editor, { target: { value: `x${projectRow}` } });
  const full = `${'x'.repeat(editor.maxLength - projectRow.length)}${projectRow}`;
  fireEvent.change(editor, { target: { value: full } });
  expect(editor.maxLength).toBe(full.length);
  fireEvent.click(screen.getByRole('button', { name: copy.voice.settings.profileSave }));
  await waitFor(() => expect(saved.override).toHaveLength(VOICE_USER_PROFILE.MAX_CHARS));
});

it('reports load failures in English', async () => {
  state.language = 'en';
  state.invoke.mockRejectedValueOnce(new Error('unavailable'));
  render(<VoiceUserProfileSettings />);
  expect(screen.getByRole('heading').textContent).toBe(en.voice.settings.profileTitle);
  expect((await screen.findByRole('alert')).textContent).toBe(en.voice.settings.profileError);
  expect(screen.queryByRole('switch')).toBeNull();
});
