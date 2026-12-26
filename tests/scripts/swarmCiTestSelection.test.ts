import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { load as loadYaml } from 'js-yaml';
import { describe, expect, it } from 'vitest';

const repoRoot = resolve(import.meta.dirname, '../..');
const testsRoot = resolve(repoRoot, 'tests');
const workflowsRoot = resolve(repoRoot, '.github/workflows');

type WorkflowStep = { name?: string; run?: string; if?: string };
type WorkflowJob = {
  'timeout-minutes'?: number;
  strategy?: { 'fail-fast'?: boolean; matrix?: { shard?: number[] } };
  if?: string;
  needs?: string[];
  'runs-on'?: string;
  steps?: WorkflowStep[];
};
type Workflow = {
  on?: Record<string, unknown>;
  jobs?: Record<string, WorkflowJob>;
};

function readWorkflow(name: string): Workflow {
  return loadYaml(readFileSync(resolve(workflowsRoot, name), 'utf8')) as Workflow;
}

function containsVitestFile(directory: string): boolean {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .some((entry) => entry.isFile() && /\.test\.tsx?$/.test(entry.name));
}

const intentionalExclusions: Record<string, string> = {
  e2e: 'Playwright tests run through the full job, not Vitest.',
  manual: 'Manual tests require an explicit operator-driven run.',
  smoke: 'Desktop-mutating smoke tests are excluded in vitest.config.ts.',
};

const platformRoutes = [
  {
    file: 'tests/integration/delegate-reminders/delegateRemindersCreateFaultInjection.test.ts',
    job: 'darwin',
    reason: 'reminders_create is registered only on Darwin; #3526 Ubuntu shard 3 failed before the injected tool call.',
  },
  {
    file: 'tests/integration/sandbox/bubblewrapWrap.test.ts',
    job: 'linux-sandbox',
    reason: 'Real Linux user/network namespaces need a host with bubblewrap, absent in the Playwright container (#3526 shard 1).',
  },
];

const preMergeRunCommands = readdirSync(workflowsRoot, { withFileTypes: true })
  .filter((entry) => entry.isFile() && /\.ya?ml$/.test(entry.name))
  .flatMap((entry) => {
    const workflow = readWorkflow(entry.name);
    if (!workflow.on || (!('pull_request' in workflow.on) && !('merge_group' in workflow.on))) return [];
    return Object.values(workflow.jobs ?? {}).flatMap((job) => job.steps ?? []);
  })
  .map((step) => step.run ?? '')
  .filter((run) => run.includes('vitest'));

describe('pre-merge Vitest selection', () => {
  it('keeps all six shards independent with room for slow merge groups', () => {
    const unit = readWorkflow('swarm-ci.yml').jobs?.unit;
    expect(unit?.strategy?.matrix?.shard).toEqual([1, 2, 3, 4, 5, 6]);
    expect(unit?.strategy?.['fail-fast']).toBe(false);
    expect(unit?.['timeout-minutes']).toBe(35);
  });

  it('keeps platform-routed files selected by required jobs after excluding them from Ubuntu shards', () => {
    const swarm = readWorkflow('swarm-ci.yml');
    const unitRun = swarm.jobs?.unit?.steps?.find((step) => step.run?.includes('npx vitest run'))?.run ?? '';
    const gate = swarm.jobs?.['merge-queue-gate'];
    const gateRun = gate?.steps?.[0]?.run ?? '';
    for (const { file, job, reason } of platformRoutes) {
      expect(reason).not.toBe('');
      expect(unitRun, file).toContain(`--exclude '${file}'`);
      const platformRun = swarm.jobs?.[job]?.steps?.find((step) => step.run?.includes('npx vitest run'))?.run ?? '';
      expect(platformRun, file).toContain(file);
      expect(platformRun, file).not.toContain(`--exclude '${file}'`);
      expect(gate?.needs, file).toContain(job);
      expect(gateRun, file).toContain(`test "\${{ needs.${job}.result }}" = success`);
    }
    const linux = swarm.jobs?.['linux-sandbox'];
    expect(linux?.['runs-on']).toBe('ubuntu-22.04');
    expect(linux?.if).toBe("needs.queue-scope.outputs.docs == 'false'");
    expect(linux?.steps?.some((step) => step.run?.includes('apt-get install -y bubblewrap'))).toBe(true);
    const steps = linux?.steps ?? [];
    const dependencyIndex = steps.findIndex((step) => step.name === 'Install dependencies');
    expect(steps[dependencyIndex]?.run).toContain('npm ci --ignore-scripts');
    const nodeIndex = steps.findIndex((step) => step.run?.includes('/usr/local/bin/node'));
    expect(dependencyIndex).toBeGreaterThan(-1);
    expect(nodeIndex).toBeGreaterThan(dependencyIndex);
    expect(steps[nodeIndex]?.run).toBe('sudo install -m 0755 "$(command -v node)" /usr/local/bin/node');
    expect(steps.map((step) => step.run ?? '').join('\n')).not.toMatch(/\bcp\b[^\n]*\/usr\/local/);
  });

  it('covers every top-level test directory or records why it is excluded', () => {
    const directories = readdirSync(testsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && containsVitestFile(resolve(testsRoot, entry.name)))
      .map((entry) => entry.name)
      .sort();
    const uncovered = directories.filter((directory) => {
      if (intentionalExclusions[directory]) return false;
      const wholeDirectory = new RegExp(`(?<![\\w/-])tests/${directory}(?![\\w/-])`);
      return !preMergeRunCommands.some((run) => wholeDirectory.test(run));
    });

    expect(uncovered, `uncovered directories: ${uncovered.join(', ')}`).toEqual([]);
    expect(Object.keys(intentionalExclusions).sort()).toEqual(
      Object.keys(intentionalExclusions).filter((directory) => directories.includes(directory)).sort(),
    );
  });

  it('runs every Darwin-gated Vitest file on macOS and gates the merge queue on it', () => {
    const swarm = readWorkflow('swarm-ci.yml');
    const darwin = swarm.jobs?.darwin;
    expect(darwin?.if).toBe("github.event_name == 'merge_group' && needs.queue-scope.outputs.docs == 'false'");
    expect(darwin?.['runs-on']).toBe('macos-latest');
    const run = darwin?.steps?.find((step) => step.run?.includes('npx vitest run'))?.run ?? '';
    const darwinGatedFiles = readdirSync(testsRoot, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.test\.tsx?$/.test(entry.name))
      .map((entry) => resolve(entry.parentPath, entry.name))
      .filter((file) => file !== import.meta.filename)
      .filter((file) => /(?:skipIf|runIf)\([^\n]*darwin|darwin[^\n]*(?:skipIf|runIf)/.test(readFileSync(file, 'utf8')))
      .map((file) => file.slice(testsRoot.length + 1))
      .filter((file) => !file.startsWith('smoke/'));
    for (const file of darwinGatedFiles) expect(run, file).toContain(`tests/${file}`);

    expect(swarm.jobs?.['merge-queue-gate']?.needs).toContain('darwin');
    const gateRun = swarm.jobs?.['merge-queue-gate']?.steps?.[0]?.run ?? '';
    expect(gateRun).toContain('test "${{ needs.darwin.result }}" = success');
  });
});

describe('merge queue documentation lane', () => {
  const jobs = readWorkflow('swarm-ci.yml').jobs!;
  const scope = jobs['queue-scope'].steps!.find(step => step.run?.includes('group.diff'))!.run!;
  const python = scope.split("<<'PYTHON'\n")[1].split('\nPYTHON')[0];
  const gate = jobs['merge-queue-gate'].steps![0].run!;

  it('retains document-specific checks before the scope job can succeed', () => {
    const checks = jobs['queue-scope'].steps!.find(step => step.run?.includes('npx vitest run'));
    expect(checks?.if).toBe("steps.scope.outputs.docs == 'true'");
    for (const file of ['scripts/attention-budget-ratchet.mjs', 'tests/scripts/docVersionConsistency.test.ts',
      'tests/scripts/modelFacingDocs.test.ts', 'tests/unit/docs/intelX64Support.contract.test.ts']) {
      expect(checks?.run).toContain(file);
    }
  });

  it('classifies the complete NUL-delimited diff including type and old paths', () => {
    const modified = ':100644 100644 abc def M\0';
    const docs = modified + 'docs/architecture/overview.md\0';
    const classify = (input: string) =>
      spawnSync('python3', ['-c', python.replace('pathlib.Path(sys.argv[1]).read_bytes()', 'sys.stdin.buffer.read()')], { input }).status;
    expect(classify(docs + modified + 'README.md\0')).toBe(0);
    const added = ':000000 100644 000 def A\0';
    expect(classify(docs + added + 'docs/architecture/task-continuity.md\0')).toBe(0);
    expect(classify(added + 'docs/guides/calendar.md\0')).toBe(0);
    for (const entry of ['docs/guides/skill.md', 'docs/architecture/review.md', 'src/index.md',
      'docs/guides/tool.sh', 'docs/guides/agents.md', 'docs/guides/claude.md']) {
      expect(classify(docs + added + entry + '\0')).not.toBe(0);
    }
    for (const header of [added.replace('100644', '120000'), added.replace('100644', '100755'), added.replace(' A', ' M')]) {
      expect(classify(header + 'docs/guides/calendar.md\0')).not.toBe(0);
    }
    for (const extra of ['src/a.ts', 'REVIEW.md', 'docs/architecture/AGENTS.md', 'docs/guides/../x.md', 'docs/architecture/x.md\ny']) {
      expect(classify(docs + modified + extra + '\0')).not.toBe(0);
    }
    for (const input of ['', docs.replace('100644', '120000'), docs.replace(' M', ' D'), docs.slice(0,-1)]) {
      expect(classify(input)).not.toBe(0);
    }
  });

  it('rejects failed scope checks, missing outputs, and any skipped job on ordinary batches', () => {
    const run = (result: string, docs: string, rest: string) => {
      const script = gate.replaceAll('${{ needs.queue-scope.result }}', result)
        .replaceAll('${{ needs.queue-scope.outputs.docs }}', docs)
        .replace(/\$\{\{ needs\.[\w-]+\.result \}\}/g, rest);
      return spawnSync('bash', ['-c', script]).status;
    };
    expect(run('success','true','skipped')).toBe(0);
    expect(run('success','false','success')).toBe(0);
    expect(run('failure','true','skipped')).not.toBe(0);
    expect(run('success','','success')).not.toBe(0);
    expect(run('success','false','skipped')).not.toBe(0);
    expect(run('success','true','failure')).not.toBe(0);
  });
});
