import { divisionSources, taskDivision } from '@shared/contract/taskDivision';
import { divisionCopy } from '@shared/i18n/taskDivision';
import type { TeamRecipe } from '@shared/contract/teamRecipe';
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
    // The host accepts a review only if it repeats a passage that holds both the quote and its source.
    taskTemplate: copy.duty(source) + '\nWrite only this section. Begin each finding on its own line with the exact source label '
      + source + ': and keep its quote on that same line. Ignore other investigation lines. Leave out tools and folder paths.\n{topic}',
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
