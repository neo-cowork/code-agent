import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, readdirSync } from 'node:fs';
import { load } from 'js-yaml';
import { expect, it } from 'vitest';

type Step = { uses?: string; name?: string; run?: string; env?: Record<string, string> };
type Job = { steps: Step[]; container?: { options: string } };
const action = './.github/actions/isolate-neo-cloud';
const dir = '.github/workflows';
const hosts = ['agentneo.vercel.app', 'code-agent-beta.vercel.app', 'xepbunahzbmexsmmiqyq.supabase.co'];
function jobs(file: string) {
  return (load(readFileSync(`${dir}/${file}`, 'utf8')) as { jobs: Record<string, Job> }).jobs;
}

it('isolates ordinary tests before execution, including all Swarm containers', () => {
  const guard = readFileSync(`${action}/guard.mjs`, 'utf8');
  for (const host of hosts) expect(guard).toContain(host);
  for (const file of readdirSync(dir).filter(f => /\.ya?ml$/.test(f))) {
    for (const [id, { steps = [], container }] of Object.entries(jobs(file))) {
      const first = steps.findIndex(s => /\bvitest\b|test:|cargo test|acceptance[:/]|verify:webserver-boot|release-renderer-probe|perf:long-session|tsc-tests-ratchet/.test(s.run ?? ''));
      const swarm = file === 'swarm-ci.yml' && ['smoke', 'unit', 'full'].includes(id);
      if (first < 0 && !swarm) continue;
      const index = steps.findIndex(s => s.uses === action);
      expect(index, `${file}/${id} missing isolation`).toBeGreaterThanOrEqual(0);
      if (first >= 0) expect(index, `${file}/${id} late isolation`).toBeLessThan(first);
      if (container) {
        for (const host of hosts) expect(container.options).toContain(`--add-host=${host}:127.0.0.1`);
      }
    }
  }
});

it('keeps config smoke after deployment and checks deployed rollout policy before publication', () => {
  for (const [file, job, deploy] of [
    ['vercel-control-plane.yml', 'deploy', 'Deploy Vercel control-plane'],
    ['renderer-bundle.yml', 'publish-renderer-bundle', 'Upload renderer bundle to Aliyun OSS'],
  ]) {
    const steps = jobs(file)[job].steps;
    const deployed = steps.findIndex(s => s.name === deploy);
    expect(deployed).toBeGreaterThanOrEqual(0);
    const checks = steps.filter(s => /renderer:verify-production|node scripts\/control-plane-smoke/.test(s.run ?? ''));
    expect(checks.length).toBeGreaterThan(0);
    for (const step of checks) {
      if (step.name === 'Verify production renderer rollout control plane') {
        expect(steps.indexOf(step)).toBeLessThan(deployed);
        expect(step.run).toContain('--skip-renderer-bundle');
        expect(step.run).not.toContain('--full-control-plane-smoke');
      } else {
        expect(steps.indexOf(step)).toBeGreaterThan(deployed);
      }
      expect(step.env?.NEO_DEPLOY_SMOKE_RUN).toBe('${{ github.run_id }}');
    }
  }
});

it('serves no keys or redirects and prevents the update fallback', async () => {
  const child = spawn(process.execPath, [`${action}/fixture.mjs`], { stdio: 'pipe' });
  try {
    const [line] = await once(child.stdout, 'data');
    const url = String(line).trim();
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    for (const path of ['/api/v1/config', '/api/prompts', '/unknown']) {
      const response = await fetch(url + path, { redirect: 'error' });
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ success: false });
    }
    const update = await fetch(url + '/api/update?action=check');
    expect(await update.json()).toEqual({ success: true, hasUpdate: false });
  } finally {
    child.kill();
  }
});

it('triggers every pull_request workflow on ready_for_review so promoted cloud drafts run fresh CI', () => {
  const required = ['opened', 'synchronize', 'reopened', 'ready_for_review'];
  for (const file of readdirSync(dir).filter(f => /\.ya?ml$/.test(f))) {
    const doc = load(readFileSync(`${dir}/${file}`, 'utf8')) as {
      on?: Record<string, { types?: string[] } | null>;
    };
    if (!doc?.on || !Object.prototype.hasOwnProperty.call(doc.on, 'pull_request')) continue;
    const types = doc.on.pull_request?.types;
    expect(types, `${file} must declare pull_request.types including ready_for_review`).toEqual(
      expect.arrayContaining(required),
    );
  }
});
