import { describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';

import { projectResolvedParkedApprovals } from '../../../src/host/services/sessionAutomation/resolvedParkedApprovalReceipts';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { PermissionDecisionRepository } from '../../../src/host/services/core/repositories/PermissionDecisionRepository';

describe('resolved parked approval receipts (real SQLite)', () => {
  it('reads production permission rows and projects only human resolutions for the requested session', () => {
    const db = new Database(':memory:');
    try {
      applySchema(db, { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never);
      const repo = new PermissionDecisionRepository(db);
      repo.append({ sessionId: 'run-1', toolName: 'Bash', summary: 'npm test', finalOutcome: 'allow', historyOutcome: 'ask-approved', reason: 'user', durationMs: 5, recordedAt: 100 });
      repo.append({ sessionId: 'run-1', toolName: 'Bash', summary: 'rm temp.log', finalOutcome: 'deny', historyOutcome: 'ask-denied', reason: 'user', durationMs: 6, recordedAt: 200 });
      repo.append({ sessionId: 'run-1', toolName: 'Read', summary: 'notes.md', finalOutcome: 'allow', historyOutcome: 'auto-approve', reason: 'unattended-readonly', durationMs: 1, recordedAt: 300 });
      repo.append({ sessionId: 'run-1', toolName: 'Bash', summary: 'sleep 1', finalOutcome: 'deny', historyOutcome: 'ask-denied', reason: 'timeout', durationMs: 7, recordedAt: 400 });
      repo.append({ sessionId: 'run-2', toolName: 'Bash', summary: 'other', finalOutcome: 'allow', historyOutcome: 'ask-approved', reason: 'user', durationMs: 2, recordedAt: 500 });

      expect(projectResolvedParkedApprovals(repo.getBySession('run-1'))).toEqual([
        { id: 1, decision: 'approved', toolName: 'Bash', summary: 'npm test', resolvedAt: 100 },
        { id: 2, decision: 'rejected', toolName: 'Bash', summary: 'rm temp.log', resolvedAt: 200 },
      ]);
    } finally {
      db.close();
    }
  });
});
