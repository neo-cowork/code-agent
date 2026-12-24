import { z } from 'zod';

// Only the goal, selected lines and delivery choice cross the boundary. Roles,
// tools, limits and the destination are never supplied by the client.
export const taskDivision = z.object({
  goal: z.string().trim().min(1).max(4000),
  lines: z.array(z.number().int().min(0).max(1)).min(1).max(2),
  review: z.literal(true),
  saveBrief: z.boolean(),
}).strict().refine(({ goal, lines }) => {
  const count = divisionSources(goal).length;
  return count <= 2 && lines.every((line, i) => line < count && (!i || line > lines[i - 1]));
});

export function divisionSources(goal: string): string[] {
  // An ASCII filename can touch Chinese verbs and conjunctions on either side.
  const files = [...new Set(goal.replace(/([\p{Script=Han}])(?=[a-z0-9_-])/giu, '$1 ').match(/[a-z0-9_-][a-z0-9._-]*\.md\b|[\p{L}\p{N}_-]+\.md\b/giu))];
  return files.length ? files : ['1', '2'];
}
