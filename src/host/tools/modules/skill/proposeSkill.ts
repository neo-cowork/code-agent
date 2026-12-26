import type { ToolModule } from '../../../protocol/tools';
import { enqueueSkillDraft } from '../../../services/skills/skillDraftQueue';
import { proposeSkillSchema } from './proposeSkill.schema';

export const proposeSkillModule: ToolModule<Record<string, unknown>, string> = {
  schema: proposeSkillSchema,
  createHandler() {
    return {
      schema: proposeSkillSchema,
      async execute(args, ctx, canUseTool) {
        const name = typeof args.name === 'string' ? args.name.trim() : '';
        const description = typeof args.description === 'string' ? args.description.trim() : '';
        const whenToUse = typeof args.whenToUse === 'string' ? args.whenToUse.trim() : '';
        const steps = typeof args.steps === 'string' ? args.steps.trim() : '';
        if (name.length > 64 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(name)) {
          return { ok: false, code: 'INVALID_ARGS', error: 'A lowercase kebab-case name of up to 64 characters is required.' };
        }
        if (!description || description.length > 1024 || !whenToUse || whenToUse.includes(']') || !steps || /[\r\n\u0085\u2028\u2029]/.test(description + whenToUse)) {
          return { ok: false, code: 'INVALID_ARGS', error: 'Provide a one-line description (up to 1024 characters), a one-line usage condition without closing brackets, and workflow steps.' };
        }

        const permit = await canUseTool(proposeSkillSchema.name, args);
        if (!permit.allow) {
          return { ok: false, error: `permission denied: ${permit.reason}`, code: 'PERMISSION_DENIED' };
        }
        if (ctx.abortSignal.aborted) {
          return { ok: false, error: 'aborted', code: 'ABORTED' };
        }

        const draft = await enqueueSkillDraft({
          name,
          description,
          body: `[IF ${whenToUse}]\n\n${steps}`,
          origin: 'user-described',
          patternKey: `user-described:${name}`,
          sessionId: ctx.sessionId,
        });
        if (!draft) {
          return {
            ok: false,
            code: 'DRAFT_REJECTED',
            error: 'No draft was created. The name may already be in use, recently discarded, or too generic. Ask the user for a more specific name.',
          };
        }

        ctx.emit({
          type: 'skill_draft_pending',
          data: {
            sessionId: draft.sessionId,
            drafts: [{
              id: draft.id,
              name: draft.name,
              displayName: draft.displayName,
              description: draft.description,
              toolSequence: draft.toolSequence,
              occurrences: draft.occurrences,
              origin: draft.origin,
            }],
          },
        });
        return {
          ok: true,
          output:
            'The skill draft is ready and will be saved as a skill only after the user confirms. ' +
            'Use the workflow’s readable title and the user’s language. Tell the user to use the draft’s Accept action (采纳 in Chinese) to save it. ' +
            'Do not ask them to confirm by replying in chat. Do not assert that the card is visible. ' +
            'Ask the user to tell you if they cannot see the preview.',
        };
      },
    };
  },
};
