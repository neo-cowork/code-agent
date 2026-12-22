import process from 'node:process';
import { execFileSync } from 'node:child_process';
import { accessSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { URL, fileURLToPath } from 'node:url';
import tasks from './tasks.json' with { type: 'json' };

const [root, app, task, attempt] = process.argv.slice(2);
const wps = app === 'WPS Office';
if (!root || (!wps && app !== 'Numbers') || !Object.hasOwn(tasks, task) || !/^[1-3](-retry[1-6])?$/.test(attempt ?? '')) {
  throw new Error('Usage: node prepare.mjs ROOT "WPS Office"|Numbers TASK 1|2|3');
}
const workspace = resolve(root, [wps ? 'wps' : 'numbers', task, attempt].join('-'));
const fixture = wps ? 'sales-start.xlsx' : 'sales-start.numbers';
const file = join(workspace, fixture);
const source = fileURLToPath(new URL('./fixtures/' + fixture, import.meta.url));
const bundle = wps ? 'com.kingsoft.wpsoffice.mac' : 'com.apple.Numbers';
const prompt = tasks[task].prompt.replace('{tool}', 'mcp__cua-driver__get_window_state')
  .replace('{app}', app).replace('{file}', () => file);
accessSync(source);
mkdirSync(root, { recursive: true });
mkdirSync(workspace);
execFileSync('cp', [source, file]);
writeFileSync(workspace + '.prompt', prompt, { flag: 'wx', mode: 0o600 });
execFileSync('open', ['-b', bundle, file]);
process.stdout.write(workspace + '\n');
