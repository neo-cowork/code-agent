// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import type { ConnectorPresetAction } from '../../../src/shared/contract/connectorPresets';
import { en } from '../../../src/renderer/i18n/en';
import { NativeConnectorPresets } from '../../../src/renderer/components/features/settings/sections/NativeConnectorPresets';

const invokeDomain = vi.hoisted(() => vi.fn());
vi.mock('../../../src/renderer/services/ipcService', () => ({ default: { invokeDomain } }));
vi.mock('../../../src/renderer/hooks/useI18n', () => ({ useI18n: () => ({ language: 'en', t: en }) }));

afterEach(() => {
  cleanup();
  invokeDomain.mockReset();
});

it.each([
  { connectorId: 'mail', read: 'mail', tool: 'mail_send', expected: 'Send an email' },
  { connectorId: 'calendar', read: 'calendar', tool: 'calendar_delete_event', expected: 'Delete an event' },
])('omits Allow on the $expected row of the $connectorId card', async ({ connectorId, read, tool, expected }) => {
  const actions: ConnectorPresetAction[] = [
    { tool: read, group: 'view', allowOffered: true, level: 'ask' },
    { tool, group: 'change', allowOffered: false, level: 'ask' },
  ];
  invokeDomain.mockResolvedValue(actions);
  render(<NativeConnectorPresets connectorId={connectorId} connected={false} />);
  expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'What it can do' }));
  const changeRow = within(await screen.findByRole('group', { name: expected }));
  expect(changeRow.queryByRole('button', { name: 'Allow' })).toBeNull();
  expect(changeRow.getByRole('button', { name: 'Ask every time' }).getAttribute('aria-pressed')).toBe('true');
  expect(changeRow.getByRole('button', { name: 'Block' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Allow' })).toBeTruthy();
  expect(invokeDomain).toHaveBeenCalledWith(IPC_DOMAINS.CONNECTOR, 'listPresets', { connectorId });
});
