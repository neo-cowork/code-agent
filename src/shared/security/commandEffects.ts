const patterns = {
  push: /git\s+push/,
  reset: /git\s+reset/,
  history: /git\s+(?:rebase|merge)/,
  admin: /sudo\s/,
  permissions: /(?:chmod|chown)\s/,
  move: /mv\s.*\//,
  publish: /npm\s+(?:publish|deprecate)/,
  container: /docker\s+(?:rm|rmi|stop|kill)/,
};

export function commandEffects(command: string, redirectSource = command) {
  const effects: (keyof typeof patterns | 'redirect')[] = [];
  for (const key of Object.keys(patterns) as (keyof typeof patterns)[]) {
    if (patterns[key].test(command)) effects.push(key);
  }
  if (/>\s*\//u.test(redirectSource)) effects.push('redirect');
  return effects;
}
