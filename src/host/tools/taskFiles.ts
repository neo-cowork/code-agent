// Command lines kept in files that another program starts: a Makefile, a package.json, a launchd job, a crontab.

/** A variable that holds itself twice would grow without end. */
const MAX_VALUE_CHARS = 10_000;

/** What `make x` runs, with what x needs first; without a name, the first target. Each line is a shell of its own. */
export function makeCommands(makefile: string, wanted: string[]): string[] {
  const rules = new Map<string, { needs: string[]; lines: string[] }>();
  const values = new Map<string, string>();
  const filled = (text: string) => text.replace(/\$\$|\$[({](\w+)[)}]/g, (_whole, name?: string) => (name ? values.get(name) ?? `\${${name}}` : '$'));
  let open: string[] = [];
  for (const line of makefile.replace(/\\\n/g, ' ').split('\n')) {
    const [, name, value] = /^(\w+) *[:?+]?= *(.*)$/.exec(line) ?? [];
    const [, targets, needs, first] = /^([^\s#:=][^#:=]*):(?!=)([^#;=]*)(?:;(.*))?/.exec(line) ?? [];
    if (line.startsWith('\t')) for (const target of open) rules.get(target)?.lines.push(filled(line.trim().replace(/^[@+-]+/, '')));
    else if (name) values.set(name, filled(value).slice(0, MAX_VALUE_CHARS));
    else if (targets) {
      open = targets.trim().split(/\s+/);
      for (const target of open) rules.set(target, { needs: needs.trim().split(/\s+/), lines: first ? [filled(first)] : [] });
    }
  }
  const lines: string[] = [];
  const seen = new Set<string>();
  const add = (target: string) => {
    const rule = seen.has(target) ? undefined : rules.get(target);
    seen.add(target);
    for (const need of rule?.needs ?? []) add(need);
    lines.push(...rule?.lines ?? []);
  };
  const targets = wanted.filter((word) => rules.has(word));
  for (const target of targets.length > 0 ? targets : [...rules.keys()].filter((name) => !name.startsWith('.')).slice(0, 1)) add(target);
  return lines;
}

/** What `npm run x` runs: the script with the ones before and after it. */
export function packageCommands(text: string, name: string): string[] {
  let scripts: unknown;
  try {
    scripts = (JSON.parse(text) as { scripts?: unknown } | null)?.scripts;
  } catch {
    return []; // npm cannot read it either.
  }
  if (typeof scripts !== 'object' || scripts === null) return [];
  const all = new Map<string, unknown>(Object.entries(scripts));
  return [`pre${name}`, name, `post${name}`].map((key) => all.get(key)).filter((line): line is string => typeof line === 'string');
}

/** The words a launchd job starts. */
export function launchdWords(plist: string): string[] {
  const [, list = ''] = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(plist) ?? [];
  const signs: Readonly<Record<string, string>> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
  return [...list.matchAll(/<string>([^<]*)<\/string>/g)].map(([, word]) => word.replace(/&(lt|gt|quot|apos|amp);/g, (_whole, sign: string) => signs[sign]));
}

/** The commands of a crontab without their times. */
export const cronCommands = (table: string): string => table.replace(/^[ \t]*(?:@\w+|(?:[\d*,/-]+[ \t]+){4}[\w*,/-]+)[ \t]+/gm, '');
