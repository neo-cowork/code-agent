// @vitest-environment node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { load } from 'js-yaml';
import { expect, it } from 'vitest';

const read = (file: string) => fs.readFileSync(file, 'utf8');
type Step = { run?: string; env?: Record<string, string>; if?: string };
const steps = (load(read('.github/workflows/build-windows-test.yml')) as {
  jobs: Record<string, { steps: Step[] }>;
}).jobs['build-windows-test'].steps;
const selector = steps.find(step => step.env?.SCENARIO === '${{ inputs.scenario }}');
const unsigned = steps.find(step => step.run?.includes('cargo tauri build') && step.run.includes('realrun-unsigned'));
const feature = 'windows-realrun-attach';

it('Windows shell attach and daemon lock are both enabled by default', () => {
  const shell = read('src-tauri/src/resident_host_windows.rs');
  const host = read('src/shared/constants/webServer.ts');
  expect({
    shell: shell.includes('pub const WINDOWS_ATTACH_ENABLED: bool = cfg!(windows);'),
    host: host.includes('WINDOWS_LOCK_ENABLED: true,'),
  }).toEqual({ shell: true, host: true });
  expect(read('esbuild.config.ts')).not.toContain('NEO_WINDOWS_REALRUN_ATTACH_BUILD');
});

const scenarios = ['', 'build-only', 'ctrl-p-ctrl-f-session-search', 'resident-host-quit-cim-baseline', 'resident-host-attach-lifecycle', 'resident-host-nonascii-path', 'stop-and-quit-resume'];
it.each(scenarios.flatMap(scenario => [false, true].map(withFeature => ({ scenario, withFeature }))))(
  'pairs packaged web and Rust compile inputs for "$scenario" (feature=$withFeature)', ({ scenario, withFeature }) => {
    const enabled = scenario === 'resident-host-attach-lifecycle' || scenario === 'resident-host-nonascii-path';
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'win-build-'));
    try {
      const envFile = path.join(dir, 'env');
      const env: NodeJS.ProcessEnv = { ...process.env, GITHUB_ENV: envFile, SCENARIO: scenario };
      delete env.NEO_WINDOWS_TEST_FEATURE;
      if (scenario) {
        execFileSync('bash', ['-ec', selector!.run!], { env });
        const assignment = read(envFile).trim();
        expect(assignment).toBe('NEO_WINDOWS_TEST_FEATURE=' + (enabled ? feature : ''));
        env.NEO_WINDOWS_TEST_FEATURE = assignment.split('=')[1];
      }
      const build = steps.find(step => step.run?.includes('npm run build'));
      expect(steps.indexOf(selector!)).toBeLessThan(steps.indexOf(build!));
      expect(read('package.json')).toContain('tsx esbuild.config.ts web');
      const shell = !scenario || scenario === 'build-only'
        ? steps.find(step => step.if === "inputs.scenario == 'build-only'" && step.run?.includes('cargo tauri build'))
        : unsigned;
      const args = execFileSync('bash', ['-ec', 'cargo() { printf "%s\\n" "$@"; }\n' + shell!.run!], { env, encoding: 'utf8' }).trim().split('\n');
      expect(args.includes('--features')).toBe(enabled);
      expect(args.includes(feature)).toBe(enabled);
      expect(read('src-tauri/Cargo.toml')).toContain(feature + ' = []');
      expect(read('src-tauri/src/resident_host_windows.rs')).toContain(
        'WINDOWS_ATTACH_ENABLED: bool = cfg!(windows);');

      // Keep the workflow assertions above, then exercise both build inputs per scenario.
      if (withFeature) env.NEO_WINDOWS_TEST_FEATURE = feature;
      else delete env.NEO_WINDOWS_TEST_FEATURE;
      // Run the actual bundler in isolation, with a small web entry exposing the production constant.
      for (const sub of ['src/web', 'scripts/ci']) fs.mkdirSync(path.join(dir, sub), { recursive: true });
      for (const input of ['node_modules', 'src/host', 'src/shared', 'scripts/lib']) {
        fs.symlinkSync(path.resolve(input), path.join(dir, input), 'junction');
      }
      for (const file of ['esbuild.config.ts', 'src/web/webServerBootstrap.cjs', 'scripts/ci/check-no-dev-fault-in-release.mjs']) {
        fs.copyFileSync(file, path.join(dir, file));
      }
      fs.writeFileSync(path.join(dir, 'scripts/generate-game-skill-content.mjs'), '');
      fs.writeFileSync(path.join(dir, 'src/web/devFaultInject.ts'), '');
      fs.copyFileSync('src/shared/constants/webServer.ts', path.join(dir, 'src/web/constants.ts'));
      fs.writeFileSync(path.join(dir, 'src/web/webServer.ts'), "export { WEB_DAEMON } from './constants'; export { PROMPT_VERSION } from '../shared/constants/agent'");
      execFileSync(process.execPath, ['--import', 'tsx', 'esbuild.config.ts', 'web'], { cwd: dir, env });
      const bundled = fs.readFileSync(path.join(dir, 'dist/web/webServer.bundle.cjs'), 'utf8');
      expect(bundled).toMatch(/sys-[0-9a-f]{16}/);
      expect(bundled).not.toContain('__NEO_PROMPT_VERSION__');
      const host = 'dist/web/browserHost.cjs';
      expect(fs.statSync(path.join(dir, host)).size).toBeGreaterThan(0);
      expect(JSON.parse(read('src-tauri/tauri.conf.json')).bundle.resources['../' + host]).toBe(host);
      const payload = 'dist/web/webServer.bundle.cjs';
      expect(read(path.join(dir, 'dist/web/webServer.cjs'))).toContain(path.basename(payload));
      expect(JSON.parse(read('src-tauri/tauri.conf.json')).bundle.resources['../' + payload]).toBe(payload);
      const result = execFileSync(process.execPath, ['-p', "require('./" + payload + "').WEB_DAEMON.WINDOWS_LOCK_ENABLED"], {
        cwd: dir, encoding: 'utf8', env: { ...env, NEO_WINDOWS_TEST_FEATURE: withFeature ? '' : feature },
      });
      expect(result.trim()).toBe('true');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 30000,
);
