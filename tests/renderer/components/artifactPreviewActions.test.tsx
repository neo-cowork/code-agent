// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ArtifactStandingRefresh } from '../../../src/renderer/components/ArtifactStandingRefresh';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { IPC_DOMAINS } from '../../../src/shared/ipc';

const filePath = '/tmp/dashboard.html';
const task = { kind: 'task', jobId: 'delivery', name: 'Delivery review', revision: 'first', updatedAt: 1 };
const originalLanguage = useAppStore.getState().language;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useAppStore.setState({ language: originalLanguage });
});

function preview(cloud = false) {
  let current = task;
  const trigger = vi.fn();
  const invoke = async (domain: string, action: string, input: unknown) => {
    if (domain === IPC_DOMAINS.WORKSPACE && action === 'getPublishInfo') {
      return { success: true, data: { artifactActions: [current] } };
    }
    if (domain === IPC_DOMAINS.CRON && action === 'getExecutions') {
      return { success: true, data: [
        { jobId: task.jobId, id: 'other', status: 'completed', scheduledAt: 1 },
        { jobId: task.jobId, id: 'tracked', status: 'failed', scheduledAt: 1 },
      ] };
    }
    if (domain === IPC_DOMAINS.CRON && action === 'triggerJob') {
      trigger(input);
      if (cloud) return { success: true, data: { id: 'tracked', jobId: task.jobId, status: 'running' } };
      return { success: true, data: {
        jobId: task.jobId, status: 'completed', scheduledAt: 1, result: { digest: { notDone: true } },
      } };
    }
    throw new Error('Unexpected action');
  };
  vi.stubGlobal('domainAPI', { invoke });
  useAppStore.setState({ language: 'en' });
  render(<ArtifactStandingRefresh filePath={filePath} onUpdated={vi.fn()} />);
  return { trigger, replace: () => { current = { ...task, revision: 'replacement' }; } };
}

it('confirms each click, ignores page messages, and reports an incomplete result even when execution completed', async () => {
  const { trigger } = preview();
  const button = await screen.findByText('Run existing task');
  window.dispatchEvent(new MessageEvent('message', { data: { type: 'triggerJob', jobId: task.jobId } }));
  expect(screen.queryByText('Run')).toBeNull();
  fireEvent.click(button);
  expect(await screen.findByText(task.name)).toBeTruthy();
  fireEvent.click(screen.getByText('Cancel'));
  await waitFor(() => expect(screen.queryByText('Run')).toBeNull());
  expect(trigger).not.toHaveBeenCalled();
  fireEvent.click(button);
  const confirm = await screen.findByText('Run');
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  expect(await screen.findByText(/Incomplete/)).toBeTruthy();
  expect(trigger).toHaveBeenCalledExactlyOnceWith({
    jobId: task.jobId, artifactConfirmation: { kind: task.kind, filePath, updatedAt: 1, revision: task.revision },
  });
});

it('does not submit a stale preview confirmation', async () => {
  const { trigger, replace } = preview();
  fireEvent.click(await screen.findByText('Run existing task'));
  replace();
  fireEvent.click(await screen.findByText('Run'));
  expect(await screen.findByText(/changed or is unavailable/)).toBeTruthy();
  expect(trigger).not.toHaveBeenCalled();
});

it('keeps the action disabled until the matching cloud execution settles', async () => {
  const { trigger } = preview(true);
  const button = await screen.findByRole('button', { name: 'Run existing task' });
  fireEvent.click(button);
  fireEvent.click(await screen.findByText('Run'));
  await waitFor(() => expect(trigger).toHaveBeenCalledTimes(1));
  expect(button.hasAttribute('disabled')).toBe(true);
  expect(await screen.findByText(/Failed/, {}, { timeout: 5000 })).toBeTruthy();
  expect(trigger).toHaveBeenCalledTimes(1);
});
