// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { InlineComposerChip } from '../../../src/renderer/components/features/chat/ChatInput/InlineComposerChip';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { buildWorkbenchCapabilityRegistry } from '../../../src/renderer/utils/workbenchCapabilityRegistry';

const initialLanguage = useAppStore.getState().language;
afterEach(() => {
  cleanup();
  useAppStore.setState({ language: initialLanguage });
});

it.each([
  ['zh', '整理常用流程'],
  ['en', 'Capture recurring workflows'],
] as const)('renders the selected distill chip and remove label in %s', (language, name) => {
  useAppStore.setState({ language });
  const registry = buildWorkbenchCapabilityRegistry({
    mountedSkills: [{ skillName: 'distill', libraryId: 'core', mountedAt: 1, source: 'manual' }],
    availableSkills: [], selectedSkillIds: ['distill'],
    connectorStatuses: [], selectedConnectorIds: [], mcpServerStates: [], selectedMcpServerIds: [],
  });
  const skill = registry.skills.find(item => item.selected && item.id === 'distill')!;
  render(<InlineComposerChip chip={{ key: skill.key, kind: 'skill', id: skill.id, label: skill.label }} onRemove={() => {}} />);
  expect(screen.getByRole('group', { name }).textContent).toBe(name);
  expect(screen.getByRole('button').getAttribute('aria-label')).toContain(name);
});
