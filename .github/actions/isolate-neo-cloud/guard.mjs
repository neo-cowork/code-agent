import { execFileSync } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

if (process.env.GITHUB_ACTIONS !== 'true' || process.env.NEO_RUNNER_ENVIRONMENT !== 'github-hosted') {
  throw new Error('Neo CI isolation requires a disposable GitHub-hosted runner');
}

const hosts = [
  'agentneo.vercel.app',
  'code-agent-beta.vercel.app',
  'xepbunahzbmexsmmiqyq.supabase.co',
];
const input = '\n' + hosts.map(host => `127.0.0.1 ${host} # neo-ci-isolation\n`).join('');
// Playwright jobs are non-root. Docker installs their mappings at creation.
if (process.platform === 'win32') {
  appendFileSync(join(process.env.SystemRoot, 'System32/drivers/etc/hosts'), input);
} else if (!existsSync('/.dockerenv')) {
  execFileSync('sudo', ['-n', 'tee', '-a', '/etc/hosts'], { input });
}

for (const host of hosts) {
  const addresses = await lookup(host, { all: true });
  if (!addresses.length || addresses.some(({ address }) => address !== '127.0.0.1')) {
    throw new Error(`Production hostname still reachable: ${host}`);
  }
}
