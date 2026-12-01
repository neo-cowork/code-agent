// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { buildMentionAttachment } from '../../../src/renderer/components/features/chat/ChatInput/mentionAttachment';
import { AttachmentDisplay } from '../../../src/renderer/components/features/chat/MessageBubble/AttachmentPreview';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const originalLanguage = useAppStore.getState().language;

afterEach(() => {
  cleanup();
  useAppStore.setState({ language: originalLanguage });
});

it.each([
  { language: 'zh', label: '文件夹' },
  { language: 'en', label: 'Folder' },
] as const)('shows a folder reference without a byte count in $language', async ({ language, label }) => {
  useAppStore.setState({ language });
  const attachment = await buildMentionAttachment({
    path: 'weekly-reports',
    name: 'weekly-reports',
    workingDirectory: '/workspace',
    isDirectory: true,
  });

  const { container } = render(<AttachmentDisplay attachments={[attachment]} />);

  expect(screen.getByText('weekly-reports')).toBeTruthy();
  expect(screen.getByText(label)).toBeTruthy();
  expect(container.querySelector('svg.lucide-folder')).toBeTruthy();
  expect(container.textContent).not.toMatch(/·|0 B/);
});

it('still shows the byte count for an empty text file', () => {
  useAppStore.setState({ language: 'en' });
  const { container } = render(<AttachmentDisplay attachments={[{
    id: 'empty-text',
    name: 'empty.txt',
    type: 'file',
    category: 'text',
    mimeType: 'text/plain',
    size: 0,
  }]} />);

  expect(screen.getByText('empty.txt')).toBeTruthy();
  expect(container.textContent).toContain('Text·0 B');
});
