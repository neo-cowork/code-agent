// Evidence class: hermetic-protocol (in-memory credential store; denial registry real).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearParkedCallApprovals, recordParkedCallApproval, resolveParkedCallApproval } from '../../../../src/host/permissions/parkedCallApproval';
import { PARKED_CALL_APPROVAL_TTL_MS } from '../../../../src/shared/constants/envResume';

const args = { subject: 'S', to: ['a@x.com'], content: 'body' };
const ask = (over: Partial<Parameters<typeof resolveParkedCallApproval>[0]> = {}) => resolveParkedCallApproval({
  toolName: 'mail_draft', params: args, sessionId: 's', runId: 'r', blockedByOtherGate: false, ...over,
});
afterEach(() => { clearParkedCallApprovals('r'); clearParkedCallApprovals('r2'); vi.useRealTimers(); });

describe('parked call approval credential', () => {
  it('is consumed once, key order does not matter', () => {
    recordParkedCallApproval({ sessionId: 's', runId: 'r', tool: 'mail_draft', args });
    expect(ask({ params: { content: 'body', to: ['a@x.com'], subject: 'S' } })?.ledgerReason).toBe('parked_call_approval');
    expect(ask()).toBeNull();
  });
  it('mail_send cannot reuse confirmation without a qualifying blocker', () => {
    recordParkedCallApproval({ sessionId: 's', runId: 'r', tool: 'mail_send', args });
    expect(ask({ toolName: 'mail_send' })).toBeNull();
  });
  it('any other hard gate still wins and keeps the credential', () => {
    recordParkedCallApproval({ sessionId: 's', runId: 'r', tool: 'mail_draft', args });
    expect(ask({ blockedByOtherGate: true })).toBeNull();
    expect(ask()).not.toBeNull();
  });
  it('different run or session never matches', () => {
    recordParkedCallApproval({ sessionId: 's', runId: 'r', tool: 'mail_draft', args });
    expect(ask({ runId: 'r2' })).toBeNull();
    expect(ask({ sessionId: 's2' })).toBeNull();
  });
  it('expires after the TTL and is cleared with the run', () => {
    vi.useFakeTimers();
    recordParkedCallApproval({ sessionId: 's', runId: 'r', tool: 'mail_draft', args });
    vi.advanceTimersByTime(PARKED_CALL_APPROVAL_TTL_MS + 1);
    expect(ask()).toBeNull();
    recordParkedCallApproval({ sessionId: 's', runId: 'r', tool: 'mail_draft', args });
    clearParkedCallApprovals('r');
    expect(ask()).toBeNull();
  });
});

describe('Automation continuation credentials', () => {
  it('mail_send asks again: a parked Automation write has no reusable credential', () => {
    recordParkedCallApproval({ sessionId: 's', runId: 'r', tool: 'mail_send', args, blockerClass: 'perm_automation' });
    expect(ask({ toolName: 'mail_send' })).toBeNull();
  });
  it.each(['mail', 'reminders'])('%s changed arguments ask again without spending the original credential', (tool) => {
    const original = { action: tool === 'mail' ? 'list_messages' : 'list_reminders', limit: 3 };
    recordParkedCallApproval({ sessionId: 's', runId: 'r', tool, args: original, blockerClass: 'perm_automation' });
    expect(ask({ toolName: tool, params: { ...original, limit: 5 } })).toBeNull();
    expect(ask({ toolName: tool, params: original })?.ledgerReason).toBe('parked_call_approval');
    expect(ask({ toolName: tool, params: original })).toBeNull();
  });
});

describe('login_expired parked call credential (ADR-075 revision 6)', () => {
  const readArgs = { month: 'December', topic: 'volunteer meeting' };
  const record = (tool = 'mcp__x__read') => recordParkedCallApproval({ sessionId: 's', runId: 'r', tool, args: readArgs, blockerClass: 'login_expired' });

  it('a login_expired credential for any tool is consumed exactly once', () => {
    record();
    expect(ask({ toolName: 'mcp__x__read', params: { topic: 'volunteer meeting', month: 'December' } })?.ledgerReason).toBe('parked_call_approval');
    expect(ask({ toolName: 'mcp__x__read', params: readArgs })).toBeNull();
  });
  it('the same arguments with a different tool name never match', () => {
    record();
    expect(ask({ toolName: 'mcp__x__write', params: readArgs })).toBeNull();
    expect(ask({ toolName: 'mcp__y__read', params: readArgs })).toBeNull();
    expect(ask({ toolName: 'mcp__x__read', params: readArgs })?.ledgerReason).toBe('parked_call_approval');
  });
  it('different arguments never match', () => {
    record();
    expect(ask({ toolName: 'mcp__x__read', params: { ...readArgs, month: 'November' } })).toBeNull();
    expect(ask({ toolName: 'mcp__x__read', params: { month: 'December' } })).toBeNull();
  });
  it('a non-mail tool parked for any other reason records nothing', () => {
    recordParkedCallApproval({ sessionId: 's', runId: 'r', tool: 'mcp__x__read', args: readArgs, blockerClass: 'perm_automation' });
    recordParkedCallApproval({ sessionId: 's', runId: 'r', tool: 'mcp__x__read', args: readArgs });
    expect(ask({ toolName: 'mcp__x__read', params: readArgs })).toBeNull();
  });
  it('the mail_draft credential is keyed by tool name too (mail_send with the same arguments never matches)', () => {
    recordParkedCallApproval({ sessionId: 's', runId: 'r', tool: 'mail_draft', args });
    expect(ask({ toolName: 'mail_send' })).toBeNull();
    expect(ask()?.ledgerReason).toBe('parked_call_approval');
  });
  it('other hard gates, run/session scope and the TTL apply unchanged', () => {
    vi.useFakeTimers();
    record();
    expect(ask({ toolName: 'mcp__x__read', params: readArgs, blockedByOtherGate: true })).toBeNull();
    expect(ask({ toolName: 'mcp__x__read', params: readArgs, runId: 'r2' })).toBeNull();
    vi.advanceTimersByTime(PARKED_CALL_APPROVAL_TTL_MS + 1);
    expect(ask({ toolName: 'mcp__x__read', params: readArgs })).toBeNull();
    record();
    expect(ask({ toolName: 'mcp__x__read', params: readArgs, sessionId: 's2' })).toBeNull();
    expect(ask({ toolName: 'mcp__x__read', params: readArgs })).toBeNull();
  });
});
