import type { ToolSchema } from '../../../protocol/tools';

export const proposeSkillSchema: ToolSchema = {
  name: 'propose_skill',
  description:
    'Draft a new skill from a workflow the user described. Use when the user asks to draft or preview a skill before saving it. ' +
    'Call this tool to prepare the preview in chat instead of pasting a text draft or calling SkillCreate. ' +
    'The user must confirm before the skill is installed.',
  outputSchema: { type: 'string' },
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Specific lowercase kebab-case identifier, up to 64 characters.' },
      description: { type: 'string', description: "One line in the user's language. Start with a short title for the workflow." },
      whenToUse: { type: 'string', description: "One line describing when to use this skill, in the user's language." },
      steps: { type: 'string', description: "The workflow steps in Markdown, in the user's language." },
    },
    required: ['name', 'description', 'whenToUse', 'steps'],
  },
  category: 'fs',
  permissionLevel: 'write',
  readOnly: false,
  allowInPlanMode: false,
  accesses: [{ kind: 'write', expression: 'resource(skill, draft)' }],
};
