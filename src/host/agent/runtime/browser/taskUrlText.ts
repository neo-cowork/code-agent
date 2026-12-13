const TASK_URL_RE = /https?:\/\/[^\s<>"'`)。，；：！？、）》」]+/gi;

export function extractTaskUrls(task: string): string[] {
  return (task.match(TASK_URL_RE) ?? []).map(url => url.replace(/[.,;:!?]+$/, ''));
}
