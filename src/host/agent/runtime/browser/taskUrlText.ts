const TASK_URL_RE = /<(https?:\/\/[^\s<>]+)>|https?:\/\/[^\s<>"'`。，；：！？、）》」]+/gi;

function bareUrlLength(raw: string): number {
  let depth = 0;
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] === '(') depth += 1;
    else if (raw[i] === ')') {
      depth -= 1;
      if (depth < 0) return i;
      if (depth === 0 && raw.charCodeAt(i + 1) > 0x7f) return i + 1;
    }
  }
  return raw.length;
}

export function extractTaskUrls(task: string): string[] {
  const re = new RegExp(TASK_URL_RE);
  const urls: string[] = [];
  for (let match = re.exec(task); match; match = re.exec(task)) {
    if (match[1]) {
      urls.push(match[1]);
      continue;
    }
    const length = bareUrlLength(match[0]);
    re.lastIndex = match.index + length;
    urls.push(match[0].slice(0, length).replace(/[.,;:!?]+$/, ''));
  }
  return urls;
}
