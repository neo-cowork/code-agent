// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { applyTestSessionSchema } from '../../utils/applyTestSessionSchema';
import { listExpertRosterCandidates } from '../../../src/host/services/core/repositories/expertHomes';
import type { ExpertRosterActivity } from '../../../src/shared/contract/expertThread';
import type { RolePanelEntry } from '../../../src/shared/contract/roleAssets';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import { RosterPage } from '../../../src/renderer/components/features/expert/RosterPage';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useRoleLabelsStore } from '../../../src/renderer/stores/roleLabelsStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useBackgroundTaskStore } from '../../../src/renderer/stores/backgroundTaskStore';
import { useTaskStore } from '../../../src/renderer/stores/taskStore';
import * as invite from '../../../src/renderer/utils/inviteExpert';
import { sanitizeLastWork } from '../../../src/host/ipc/roles.ipc';
import {
  composerDraftStorageKey,
  writeComposerDraft,
} from '../../../src/renderer/components/features/chat/ChatInput/composerDraftStore';

vi.unmock('better-sqlite3');

const invoke = vi.hoisted(() => vi.fn());
vi.mock('../../../src/renderer/services/ipcService', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../src/renderer/services/ipcService')>();
  const service = { ...original.default, invokeDomain: invoke };
  return { ...original, default: service, ipcService: service, invokeDomain: invoke };
});

function role(roleId: string, overrides: Partial<RolePanelEntry> = {}): RolePanelEntry {
  return { roleId, source: 'user', description: 'Research', memoryCount: 0, lastWork: null, ...overrides };
}

function setupMocks(entries: RolePanelEntry[], activity: ExpertRosterActivity | Error | (() => ExpertRosterActivity)) {
  invoke.mockImplementation(async (domain, action) => {
    if (domain === IPC_DOMAINS.ROLES && action === 'list') return entries;
    if (domain === IPC_DOMAINS.SESSION && action === 'expertRosterActivity') {
      if (activity instanceof Error) throw activity;
      return typeof activity === 'function' ? activity() : activity;
    }
    if (action === 'resolveExpertHome') return { kind: 'home', sessionId: 'home-main' };
    return null;
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  invoke.mockReset();
  localStorage.clear();
  useRoleLabelsStore.setState(useRoleLabelsStore.getInitialState());
  useAppStore.setState({
    language: 'en',
    pendingPermissionRequest: null,
    pendingPermissionSessionId: null,
    queuedPermissionRequests: {},
  });
  useSessionStore.setState(useSessionStore.getInitialState());
  useBackgroundTaskStore.setState(useBackgroundTaskStore.getInitialState());
  useTaskStore.setState(useTaskStore.getInitialState());
});

describe('RosterPage expansion, waiting counts, grouping and error handling', () => {
  it('② shows five chats ordered waiting -> running -> rest (newest first), View all reveals seven, entry click opens exact sessionId and row click still calls goToExpertThread', async () => {
    useAppStore.setState({ language: 'en' });
    const go = vi.spyOn(invite, 'goToExpertThread');
    const switchSession = vi.fn(async () => {});
    useSessionStore.setState({ switchSession });

    const activity: ExpertRosterActivity = {
      analyst: [
        { sessionId: 'home-old', title: 'Old Home', workspace: 'Workspace Old', updatedAt: 100, kind: 'home', busy: false, waiting: false },
        { sessionId: 'home-new', title: 'New Home', workspace: 'Workspace New', updatedAt: 200, kind: 'home', busy: false, waiting: false },
        { sessionId: 'run-old', title: 'Running Older', workspace: 'Workspace A', updatedAt: 300, kind: 'side', busy: true, waiting: false },
        { sessionId: 'run-new', title: 'Running Newer', workspace: 'Workspace A', updatedAt: 400, kind: 'wake', busy: true, waiting: false },
        { sessionId: 'wait-old', title: 'Waiting Older', workspace: 'Workspace A', updatedAt: 150, kind: 'side', busy: true, waiting: true },
        { sessionId: 'wait-new', title: 'Waiting Newer', workspace: null, updatedAt: 500, kind: 'wake', busy: true, waiting: true },
        { sessionId: 'quiet-side', title: 'Quiet Side Chat', workspace: 'Workspace A', updatedAt: 90, kind: 'side', busy: false, waiting: false },
      ],
    };
    setupMocks([role('analyst', { displayName: 'Alice' })], activity);

    render(<RosterPage onNewChat={vi.fn()} />);
    const expandBtn = await screen.findByTestId('roster-expand-analyst');
    expect(expandBtn.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(expandBtn);
    expect(expandBtn.getAttribute('aria-expanded')).toBe('true');

    const chatList = screen.getByTestId('roster-chats-analyst');
    const initialButtons = within(chatList)
      .getAllByRole('button')
      .filter((btn) => btn.dataset.testid?.startsWith('roster-chat-'));
    expect(initialButtons.map((btn) => btn.dataset.testid)).toEqual([
      'roster-chat-wait-new',
      'roster-chat-wait-old',
      'roster-chat-run-new',
      'roster-chat-run-old',
      'roster-chat-home-new',
    ]);
    // Main chat shows workspace name
    expect(screen.getByTestId('roster-chat-workspace-home-new').textContent).toBe('Workspace New');

    // View all reveals all 7 (including home-old and quiet-side)
    fireEvent.click(screen.getByTestId('roster-view-all-analyst'));
    const allButtons = within(chatList)
      .getAllByRole('button')
      .filter((btn) => btn.dataset.testid?.startsWith('roster-chat-'));
    expect(allButtons.map((btn) => btn.dataset.testid)).toEqual([
      'roster-chat-wait-new',
      'roster-chat-wait-old',
      'roster-chat-run-new',
      'roster-chat-run-old',
      'roster-chat-home-new',
      'roster-chat-home-old',
      'roster-chat-quiet-side',
    ]);

    // Clicking an entry opens that exact session id
    fireEvent.click(screen.getByTestId('roster-chat-wait-old'));
    expect(switchSession).toHaveBeenCalledWith('wait-old');

    // Clicking the row still calls goToExpertThread
    await act(async () => {
      fireEvent.click(screen.getByTestId('roster-page-analyst'));
    });
    expect(go).toHaveBeenCalledWith('analyst', { title: 'Alice' });
  });

  it('③ counts two cards in one chat as one, lowers count on store answer without remount, counts waiting wake chat, and hides zero', async () => {
    const memDb = new Database(':memory:');
    applyTestSessionSchema(memDb);
    memDb.prepare(`INSERT INTO sessions(id, title, user_id, status, is_deleted, metadata, origin, created_at, updated_at, model_provider, model_name)
      VALUES (?, ?, 'owner-1', 'running', 0, ?, ?, 100, 200, 'test', 'test')`).run(
      's-home', 'Main', JSON.stringify({ expertThread: { roleId: 'analyst', setAt: 100 } }), null,
    );
    memDb.prepare(`INSERT INTO sessions(id, title, user_id, status, is_deleted, metadata, origin, created_at, updated_at, model_provider, model_name)
      VALUES (?, ?, 'owner-1', 'running', 0, '{}', ?, 100, 300, 'test', 'test')`).run(
      's-wake', 'Wake', JSON.stringify({ kind: 'cron', name: 'role-proactivity', metadata: { roleId: 'analyst', trigger: 'cadence' } }),
    );
    memDb.prepare(`INSERT INTO sessions(id, title, user_id, status, is_deleted, metadata, origin, created_at, updated_at, model_provider, model_name)
      VALUES (?, ?, 'owner-1', 'idle', 0, ?, null, 100, 100, 'test', 'test')`).run(
      's-idle', 'Idle Home', JSON.stringify({ expertThread: { roleId: 'idleExpert', setAt: 100 } }),
    );

    const waitingIds = new Set(['s-home', 's-wake']);
    const readFromDb = (): ExpertRosterActivity => {
      const byRole: ExpertRosterActivity = {};
      for (const c of listExpertRosterCandidates(memDb, 'owner-1')) {
        const waiting = waitingIds.has(c.sessionId);
        const busy = waiting;
        if (c.kind === 'wake' && !busy && !waiting) continue;
        (byRole[c.roleId] ??= []).push({
          sessionId: c.sessionId,
          title: c.title,
          workspace: c.workspace,
          updatedAt: c.updatedAt,
          kind: c.kind,
          busy,
          waiting,
        });
      }
      return byRole;
    };

    try {
      useAppStore.setState({
        language: 'en',
        pendingPermissionRequest: {
          id: 'perm-1',
          toolName: 'write_file',
          description: 'Write actions.md',
          resolved: false,
        } as never,
        pendingPermissionSessionId: 's-home',
        queuedPermissionRequests: {
          's-home': [
            {
              id: 'perm-2',
              toolName: 'bash',
              description: 'Run check',
              resolved: false,
            } as never,
          ],
        },
      });

      setupMocks(
        [role('analyst', { displayName: 'Alice' }), role('idleExpert', { displayName: 'Bob' })],
        readFromDb,
      );

      render(<RosterPage onNewChat={vi.fn()} />);

      // Two cards in s-home count as 1 + wake chat s-wake = 2 total
      const badge = await screen.findByTestId('roster-waiting-analyst');
      expect(badge.textContent).toBe('2 waiting for you');

      // Zero shows no number
      expect(screen.queryByTestId('roster-waiting-idleExpert')).toBeNull();

      // Answer both cards in s-home in the store without remounting
      waitingIds.delete('s-home');
      await act(async () => {
        useAppStore.setState({
          pendingPermissionRequest: null,
          pendingPermissionSessionId: null,
          queuedPermissionRequests: {},
        });
      });

      // Drops immediately from 2 to 1 (only s-wake remains waiting)
      expect(screen.getByTestId('roster-waiting-analyst').textContent).toBe('1 waiting for you');
    } finally {
      memDb.close();
    }
  });

  it('④ folds category groups while keeping waiting total, persists fold across remount, and shows matches inside folded groups while searching', async () => {
    useAppStore.setState({ language: 'en' });
    const entries: RolePanelEntry[] = [
      role('r1', { displayName: 'Alice', category: 'research' }),
      role('r2', { displayName: 'Bob', category: 'research' }),
      role('w1', { displayName: 'Clara', category: 'content-marketing' }),
      role('w2', { displayName: 'David', category: 'content-marketing' }),
      role('d1', { displayName: 'Eve', category: 'design-creative' }),
      role('d2', { displayName: 'Frank', category: 'design-creative' }),
    ];
    const activity: ExpertRosterActivity = {
      r1: [{ sessionId: 's-r1', title: 'Task 1', workspace: 'Proj', updatedAt: 100, kind: 'home', busy: true, waiting: true }],
      r2: [{ sessionId: 's-r2', title: 'Task 2', workspace: 'Proj', updatedAt: 100, kind: 'wake', busy: true, waiting: true }],
    };
    setupMocks(entries, activity);

    const first = render(<RosterPage onNewChat={vi.fn()} />);
    const groupWaiting = await screen.findByTestId('roster-group-waiting-research');
    expect(groupWaiting.textContent).toBe('2 waiting for you');

    // Fold the research group
    const toggle = screen.getByTestId('roster-group-toggle-research');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('roster-page-r1')).toBeNull();
    // Waiting total stays visible while folded
    expect(screen.getByTestId('roster-group-waiting-research').textContent).toBe('2 waiting for you');

    // Remount and verify fold persisted
    first.unmount();
    render(<RosterPage onNewChat={vi.fn()} />);
    const remountedToggle = await screen.findByTestId('roster-group-toggle-research');
    expect(remountedToggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('roster-page-r1')).toBeNull();
    expect(screen.getByTestId('roster-group-waiting-research').textContent).toBe('2 waiting for you');

    // Searching reveals match inside the folded group
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Alice' } });
    expect(screen.getByTestId('roster-page-r1')).toBeTruthy();
  });

  it('⑤ keeps internal wake instruction out of roster line, expanded titles, and roster search', async () => {
    useAppStore.setState({ language: 'en' });
    const secretPhrase = 'INTERNAL_WAKE_SECRET_PHRASE_9941';
    const sanitized = sanitizeLastWork(`- 2026-12-24 | 主动巡检(cadence) | ${secretPhrase} | why: internal`);
    expect(sanitized).not.toContain(secretPhrase);

    const entries: RolePanelEntry[] = [
      role('analyst', { displayName: 'Alice', lastWork: sanitized || null }),
      role('r2', { displayName: 'Bob' }),
      role('r3', { displayName: 'Clara' }),
      role('r4', { displayName: 'David' }),
      role('r5', { displayName: 'Eve' }),
      role('r6', { displayName: 'Frank' }),
    ];
    const activity: ExpertRosterActivity = {
      analyst: [
        { sessionId: 's-1', title: 'Weekly summary', workspace: 'Proj', updatedAt: 100, kind: 'home', busy: false, waiting: false },
      ],
    };
    setupMocks(entries, activity);

    render(<RosterPage onNewChat={vi.fn()} />);
    const expandBtn = await screen.findByTestId('roster-expand-analyst');
    fireEvent.click(expandBtn);

    expect(screen.getByTestId('roster-page').textContent).not.toContain(secretPhrase);

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: secretPhrase } });
    expect(screen.queryByTestId('roster-page-analyst')).toBeNull();
  });

  it('⑥ keeps plain rows, shows retry sentence and no zero on failed read, then recovers on retry', async () => {
    useAppStore.setState({ language: 'en' });
    const entries = [role('analyst', { displayName: 'Alice' })];
    setupMocks(entries, new Error('DB_OFFLINE'));

    render(<RosterPage onNewChat={vi.fn()} />);
    const alert = await screen.findByTestId('roster-activity-error');
    expect(alert.textContent).toContain('Could not load teammate activity. Try again.');
    // Plain row stays visible and no zero waiting badge is shown
    expect(screen.getByTestId('roster-page-analyst')).toBeTruthy();
    expect(screen.queryByTestId('roster-waiting-analyst')).toBeNull();
    expect(screen.getByTestId('roster-page').textContent).not.toContain('0 waiting');

    // Retry succeeds
    setupMocks(entries, {
      analyst: [{ sessionId: 's-1', title: 'Main', workspace: 'Proj', updatedAt: 100, kind: 'home', busy: true, waiting: true }],
    });
    fireEvent.click(screen.getByTestId('roster-activity-retry'));

    await waitFor(() => {
      expect(screen.queryByTestId('roster-activity-error')).toBeNull();
    });
    expect(screen.getByTestId('roster-waiting-analyst').textContent).toBe('1 waiting for you');
  });

  it('G1: does not add back a loaded unbound idle chat from the store in a bound workspace, while keeping an unbound draft chat and unbound-workspace chats reachable', async () => {
    const memDb = new Database(':memory:');
    applyTestSessionSchema(memDb);
    memDb.prepare('INSERT INTO projects(id, name, created_at, updated_at) VALUES (?, ?, 1, 1)').run('proj-a', 'Workspace Alpha');
    memDb.prepare('INSERT INTO projects(id, name, created_at, updated_at) VALUES (?, ?, 1, 1)').run('proj-a-dup', 'Workspace Alpha');

    const insertRow = (id: string, title: string, projectId: string, updatedAt: number) => {
      memDb.prepare(`INSERT INTO sessions(id, title, user_id, project_id, status, is_deleted, metadata, created_at, updated_at, model_provider, model_name)
        VALUES (?, ?, 'owner-1', ?, 'idle', 0, ?, ?, ?, 'test', 'test')`).run(
        id,
        title,
        projectId,
        JSON.stringify({ expertThread: { roleId: 'analyst', setAt: updatedAt }, projectPinned: true }),
        updatedAt,
        updatedAt,
      );
    };

    insertRow('home-bound', 'Bound Main', 'proj-a', 500);
    insertRow('unbound-idle', 'Older Unbound Idle', 'proj-a', 300);
    insertRow('unbound-draft', 'Older Unbound With Draft', 'proj-a', 250);
    insertRow('unbound-ws-chat', 'Same Name Unbound Workspace', 'proj-a-dup', 400);

    memDb.prepare('INSERT INTO expert_homes(owner_key, workspace_key, role_id, session_id) VALUES (?, ?, ?, ?)')
      .run(JSON.stringify('owner-1'), 'project:proj-a', 'analyst', 'home-bound');

    // Write an unsent draft for unbound-draft
    writeComposerDraft(composerDraftStorageKey('unbound-draft', false), 'Unsent draft note');

    const readFromDb = (): ExpertRosterActivity => {
      const byRole: ExpertRosterActivity = {};
      for (const c of listExpertRosterCandidates(memDb, 'owner-1')) {
        if (c.kind === 'wake' || c.kind === 'other') continue;
        (byRole[c.roleId] ??= []).push({
          sessionId: c.sessionId,
          title: c.title,
          workspace: c.workspace,
          updatedAt: c.updatedAt,
          kind: c.kind,
          busy: false,
          waiting: false,
          ...(c.workspaceKey !== undefined ? { workspaceKey: c.workspaceKey } : {}),
          ...(c.bound ? { bound: true } : {}),
        });
      }
      return byRole;
    };

    try {
      useAppStore.setState({ language: 'en' });
      // All 4 sessions are loaded in the renderer store — including unbound-idle!
      useSessionStore.setState({
        sessions: [
          {
            id: 'home-bound',
            title: 'Bound Main',
            projectId: 'proj-a',
            status: 'idle',
            updatedAt: 500,
            createdAt: 500,
            metadata: { expertThread: { roleId: 'analyst', setAt: 500 }, projectPinned: true },
          },
          {
            id: 'unbound-idle',
            title: 'Older Unbound Idle',
            projectId: 'proj-a',
            status: 'idle',
            updatedAt: 300,
            createdAt: 300,
            metadata: { expertThread: { roleId: 'analyst', setAt: 300 }, projectPinned: true },
          },
          {
            id: 'unbound-draft',
            title: 'Older Unbound With Draft',
            projectId: 'proj-a',
            status: 'idle',
            updatedAt: 250,
            createdAt: 250,
            metadata: { expertThread: { roleId: 'analyst', setAt: 250 }, projectPinned: true },
          },
          {
            id: 'unbound-ws-chat',
            title: 'Same Name Unbound Workspace',
            projectId: 'proj-a-dup',
            status: 'idle',
            updatedAt: 400,
            createdAt: 400,
            metadata: { expertThread: { roleId: 'analyst', setAt: 400 }, projectPinned: true },
          },
        ] as never,
      });

      setupMocks([role('analyst', { displayName: 'Alice' })], readFromDb);
      render(<RosterPage onNewChat={vi.fn()} />);

      const expandBtn = await screen.findByTestId('roster-expand-analyst');
      fireEvent.click(expandBtn);

      await waitFor(() => {
        expect(screen.getByTestId('roster-chat-home-bound')).toBeTruthy();
      });

      const chatList = screen.getByTestId('roster-chats-analyst');
      const chatIds = within(chatList)
        .getAllByRole('button')
        .filter((btn) => btn.dataset.testid?.startsWith('roster-chat-'))
        .map((btn) => btn.dataset.testid);

      // Bound main chat, unbound-workspace chat, and unbound draft chat appear; loaded unbound-idle is NOT added back
      expect(chatIds).toEqual([
        'roster-chat-home-bound',
        'roster-chat-unbound-ws-chat',
        'roster-chat-unbound-draft',
      ]);
      expect(screen.queryByTestId('roster-chat-unbound-idle')).toBeNull();
      expect(screen.queryByTestId('roster-view-all-analyst')).toBeNull();
      // Only main chats show the workspace label; unbound-draft shows Draft badge and no workspace label
      expect(screen.getByTestId('roster-chat-workspace-home-bound').textContent).toBe('Workspace Alpha');
      expect(screen.getByTestId('roster-chat-workspace-unbound-ws-chat').textContent).toBe('Workspace Alpha');
      expect(screen.queryByTestId('roster-chat-workspace-unbound-draft')).toBeNull();
      expect(screen.getByTestId('roster-chat-unbound-draft').textContent).toContain('Draft');
    } finally {
      memDb.close();
    }
  });
});
