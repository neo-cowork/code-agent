// Only discount a JS regexp terminator inside a single literal Node argument.
// A trailing shell redirect, command substitution or nested shell stays in scope.
function redirectsToAbsolutePath(command: string, original: string): boolean {
  const literal = /^\s*node\s+(?:-e|--eval)\s+'[^']*'\s*$/u.test(original);
  const shell = literal ? command.replace(/>\/[dgimsuvy]*(?=\s*[),;.])/gu, '>') : command;
  return />\s*\//u.test(shell);
}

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

export function commandEffects(command: string, original = command) {
  const effects: (keyof typeof patterns | 'redirect')[] = [];
  for (const key of Object.keys(patterns) as (keyof typeof patterns)[]) {
    if (patterns[key].test(command)) effects.push(key);
  }
  if (redirectsToAbsolutePath(command, original)) effects.push('redirect');
  return effects;
}
