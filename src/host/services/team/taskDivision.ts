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
    taskTemplate: copy.duty(source) + '\nWrite only this section. Include the exact source label ' + source
      + '. Ignore other investigation lines.\n{topic}',
  }));
  const recipe: TeamRecipe = {
    id: 'division-' + crypto.randomUUID(), category: 'research', name: copy.title, description: copy.hint,
    members: [...authors, { roleId: 'reviewer', taskTemplate: copy.review, dependsOn: authors.map(a => a.id) }],
    lead: { roleId: 'plan', briefTemplate: plan.saveBrief ? copy.save : copy.chat },
  };
  return { recipe, sources, plan };
}
