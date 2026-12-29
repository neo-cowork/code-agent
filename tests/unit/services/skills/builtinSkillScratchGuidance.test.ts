import { describe, expect, it } from 'vitest';
import type { ParsedSkill } from '../../../../src/shared/contract/agentSkill';
import { BUILTIN_SKILLS } from '../../../../src/host/services/skills/builtinSkillsData';
import { FRONTEND_SLIDES_BUILTIN_SKILLS } from '../../../../src/host/services/skills/builtinFrontendSlides';
import {
  buildSkillInvocationContext,
  resolveSkillInvocationFromSkills,
} from '../../../../src/host/services/skills/skillInvocationResolver';

const ALL_BUILTIN_SKILLS: ParsedSkill[] = [...BUILTIN_SKILLS, ...FRONTEND_SLIDES_BUILTIN_SKILLS];

describe('built-in skill shared ./.work/ scratch guidance', () => {
  it.each([
    ['xlsx', '/xlsx read sales.xlsx and save region-summary.xlsx'],
    ['ppt', '/ppt make a 3-slide progress deck from weekly.md'],
    ['frontend-slides', '/frontend-slides make a 3-slide progress deck from weekly.md'],
  ] as const)(
    'appends shared ./.work/ scratch guidance for built-in Bash skill /%s',
    async (skillName, prompt) => {
      const resolved = resolveSkillInvocationFromSkills(prompt, ALL_BUILTIN_SKILLS);
      expect(resolved?.skill.name).toBe(skillName);

      const { block } = await buildSkillInvocationContext(resolved!, '/tmp/skill-work');
      expect(block).toContain('./.work/');
      expect(block).toContain('/tmp');
      expect(block).toContain('$TMPDIR');
      expect(block).toContain('save only the requested file outside `./.work/`');
    },
  );

  it.each([
    ['meeting-summary', '/meeting-summary turn transcript.txt into minutes.md'],
    ['research-brief-and-split', '/research-brief-and-split split open questions into brief.md'],
  ] as const)(
    'does not append scratch guidance for built-in non-Bash skill /%s',
    async (skillName, prompt) => {
      const resolved = resolveSkillInvocationFromSkills(prompt, ALL_BUILTIN_SKILLS);
      expect(resolved?.skill.name).toBe(skillName);

      const { block } = await buildSkillInvocationContext(resolved!, '/tmp/skill-work');
      expect(block).not.toContain('Scratch files: put helper scripts and intermediate files in `./.work/`');
    },
  );

  it('does not append built-in scratch guidance for project or user skills even when they allow Bash', async () => {
    for (const source of ['project', 'user'] as const) {
      const customSkill: ParsedSkill = {
        name: `custom-${source}-bash`,
        description: 'Custom skill with bash',
        promptContent: 'Run a custom workflow.',
        basePath: `/workspace/.agents/skills/custom-${source}-bash`,
        allowedTools: ['bash', 'read_file'],
        disableModelInvocation: false,
        userInvocable: true,
        executionContext: 'inline',
        source,
        loaded: true,
      };
      const resolved = resolveSkillInvocationFromSkills(`/${customSkill.name} run`, [customSkill]);
      const { block } = await buildSkillInvocationContext(resolved!, '/workspace');
      expect(block).not.toContain('Scratch files: put helper scripts and intermediate files in `./.work/`');
    }
  });

  it('includes recalculated-value and source-row-coverage guidance in the built-in xlsx skill', async () => {
    const resolved = resolveSkillInvocationFromSkills('/xlsx summarize sales.xlsx', ALL_BUILTIN_SKILLS);
    expect(resolved?.skill.name).toBe('xlsx');
    const { block } = await buildSkillInvocationContext(resolved!, '/tmp/skill-work');
    expect(block).toContain('重算后的公式计算值');
    expect(block).toContain('覆盖全部源数据行');
  });
});
