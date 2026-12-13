const TASK_URL_RE = /<(https?:\/\/[^\s<>]+)>|https?:\/\/[^\s<>"'`。，；：！？、）》」]+/gi;

function cutAtUnbalancedParen(url: string): string {
  let depth = 0;
  for (let i = 0; i < url.length; i += 1) {
    if (url[i] === '(') depth += 1;
    else if (url[i] === ')' && --depth < 0) return url.slice(0, i);
  }
  return url;
}

export function extractTaskUrls(task: string): string[] {
  return Array.from(task.matchAll(TASK_URL_RE), ([raw, delimited]) =>
    delimited ?? cutAtUnbalancedParen(raw).replace(/[.,;:!?]+$/, ''));
}
