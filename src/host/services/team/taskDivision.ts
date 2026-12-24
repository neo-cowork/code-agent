import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { divisionSources, taskDivision } from '@shared/contract/taskDivision';
import { divisionCopy } from '@shared/i18n/taskDivision';
import type { TeamRecipe } from '@shared/contract/teamRecipe';
import { hiddenRoles } from '../../agent/teamSubmission';
import { getHostUiLocale } from '../../config/hostUiLocale';

export function compileDivision(input: unknown) {
  const parsed = taskDivision.safeParse(input);
  if (!parsed.success) return;
  const plan = parsed.data;
  const copy = divisionCopy[getHostUiLocale()];
  const choices = divisionSources(plan.goal);
  const sources = plan.lines.map(i => /\.md$/i.test(choices[i]) ? choices[i] : copy.lines[i]);
  const authors = sources.map((source, i) => ({
    id: 'line-' + i, roleId: 'explore',
    // The host publishes these lines and nothing around them. A review must repeat one of them whole.
    taskTemplate: copy.duty(source) + '\nCover only this part. Begin each finding on its own line with the exact source label '
      + source + ': then, on that same line, ' + (/\.md$/i.test(source)
        ? 'the passage in quotation marks, a dash and what it means. Use each passage once, with one or two sentences about it. '
          + 'Only lines in this form are published.\n'
        : 'the statement and what it rests on.\n')
      + 'The request follows for context. How it is divided and reviewed is already arranged, so write about neither.\n{topic}',
  }));
  const recipe: TeamRecipe = {
    id: 'division-' + crypto.randomUUID(), category: 'research', name: copy.title, description: copy.hint,
    members: [...authors, {
      roleId: 'reviewer', dependsOn: authors.map(a => a.id),
      taskTemplate: copy.review + '\nYou have no tools. Judge only the submissions included below. '
        + 'As evidence, copy one whole line that starts with the source label from that submission, unchanged.',
    }],
    lead: { roleId: 'plan', briefTemplate: plan.saveBrief ? copy.save : copy.chat },
  };
  return { recipe, sources, plan };
}

/** Checked against the material once, before launch, so a word the user's own files contain is never treated as internal. */
export function divisionHiddenRoles({ recipe, sources, plan }: NonNullable<ReturnType<typeof compileDivision>>, folder: string): string[] {
  const texts = sources.map(source => {
    if (!/\.md$/i.test(source)) return '';
    try { return readFileSync(join(folder, source), 'utf8'); } catch { return ''; }
  });
  return hiddenRoles(recipe.members.map(m => m.roleId), [plan.goal, ...texts].join('\n'));
}
