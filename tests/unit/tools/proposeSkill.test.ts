import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanUseToolFn, ToolContext } from '../../../src/host/protocol/tools';
import type { SkillDraftMeta } from '../../../src/host/services/skills/skillDraftQueue';
import { enqueueSkillDraft } from '../../../src/host/services/skills/skillDraftQueue';
import { proposeSkillModule } from '../../../src/host/tools/modules/skill/proposeSkill';
import { checkNeoTagToolGuard } from '../../../src/host/tools/neoTagToolGuard';

vi.mock('../../../src/host/services/skills/skillDraftQueue', () => ({ enqueueSkillDraft: vi.fn() }));

const args = {
  name: 'compare-purchase-quotes',
  description: 'Compare purchase quotes',
  whenToUse: 'Comparing offers from suppliers',
  steps: '1. Check prices and currencies.',
};

const draft: SkillDraftMeta = {
  id: 'draft-1',
  name: args.name,
  description: args.description,
  patternKey: 'user-described:compare-purchase-quotes',
  origin: 'user-described',
  sessionId: 'session-1',
  toolSequence: [],
  occurrences: 0,
  createdAt: 1,
  status: 'pending',
};

async function execute(input = args, permit: CanUseToolFn = async () => ({ allow: true })) {
  const emit = vi.fn();
  const ctx: ToolContext = {
    sessionId: 'session-1',
    agentId: 'agent-1',
    workingDir: process.cwd(),
    abortSignal: new AbortController().signal,
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    emit,
  };
  const handler = await proposeSkillModule.createHandler();
  return { result: await handler.execute(input, ctx, permit), emit };
}

describe('propose_skill', () => {
  beforeEach(() => vi.mocked(enqueueSkillDraft).mockReset());

  it('checks permission, enqueues a preview, and emits only the draft summary', async () => {
    vi.mocked(enqueueSkillDraft).mockResolvedValue(draft);
    const permit = vi.fn<CanUseToolFn>().mockResolvedValue({ allow: true });
    const { result, emit } = await execute(args, permit);
    expect(permit).toHaveBeenCalledWith('propose_skill', args);
    expect(enqueueSkillDraft).toHaveBeenCalledWith({
      name: args.name,
      description: args.description,
      body: '[IF Comparing offers from suppliers]\n\n1. Check prices and currencies.',
      origin: 'user-described',
      patternKey: draft.patternKey,
      sessionId: draft.sessionId,
    });
    expect(emit).toHaveBeenCalledExactlyOnceWith({
      type: 'skill_draft_pending',
      data: {
        sessionId: draft.sessionId,
        drafts: [{
          id: draft.id,
          name: draft.name,
          description: draft.description,
          toolSequence: [],
          occurrences: 0,
          origin: 'user-described',
        }],
      },
    });
    expect(result).toMatchObject({ ok: true, output: expect.stringContaining('Do not assert that the card is visible') });
  });

  it('reports a rejected name without emitting a draft', async () => {
    vi.mocked(enqueueSkillDraft).mockResolvedValue(null);
    const { result, emit } = await execute();
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('No draft was created') });
    expect(emit).not.toHaveBeenCalled();
  });

  it('does not enqueue on invalid input or denied permission', async () => {
    expect((await execute({ ...args, name: '../skills' })).result).toMatchObject({ code: 'INVALID_ARGS' });
    expect((await execute({ ...args, whenToUse: ' ' })).result).toMatchObject({ code: 'INVALID_ARGS' });
    expect((await execute(args, async () => ({ allow: false, reason: 'denied' }))).result).toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(enqueueSkillDraft).not.toHaveBeenCalled();
  });

  it('is blocked in Neo Tag work cards', () => {
    expect(checkNeoTagToolGuard(proposeSkillModule.schema.name, args)).toMatchObject({ allowed: false });
  });
});
