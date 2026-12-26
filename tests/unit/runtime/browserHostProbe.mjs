// Run each case in a fresh Node VM, outside the checkout's module resolution tree.
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import Module, { createRequire } from 'node:module';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import console from 'node:console';
import { buildSync, build as bundle } from 'esbuild';

const loadModule = createRequire(import.meta.url);
const scenario = process.argv[2];
// Standalone latency measurements need a full second on each side. Functional
// tests only need to prime the 10 ms histogram and drain it after the job.
const samplePaddingMs = process.argv.includes('--functional') ? 50 : 1000;
const isSmoke = scenario.endsWith('-smoke') || scenario.startsWith('playability-') || scenario === 'visual-missing' || scenario === 'visual-invalid';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-probe-'));
const repo = process.cwd();
const entry = path.join(root, 'server.cjs');
const hosts = [];
const loads = [];
const pattern = /(?:^|[/\\])playwright(?:-core)?(?:[/\\]|$)/;
let installs = 0;

function build() {
  const mock = path.join(root, 'update.cjs');
  fs.writeFileSync(mock, 'module.exports = globalThis.mockUpdateService');
  globalThis.mockUpdateService = {
    isUpdateServiceInitialized: () => scenario === 'install' || scenario === 'playability-prepare-missing',
    prepareRuntimeAssetOnDemand: async id => {
      assert.equal(id, 'playwright-browser-runtime');
      installs++;
      if (scenario === 'playability-prepare-missing') return new Promise(() => {});
      const runtime = path.join(root, 'runtime');
      const installed = path.join(runtime, 'browser');
      fs.mkdirSync(path.join(installed, 'node_modules'), { recursive: true });
      fs.writeFileSync(path.join(runtime, 'active.json'), JSON.stringify({
        kind: 'agent_neo_runtime_assets_active', assets: { [id]: { root: installed } },
      }));
      fs.symlinkSync(path.join(repo, 'node_modules/playwright'), path.join(installed, 'node_modules/playwright'), 'dir');
    },
  };
  const options = {
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'error',
    external: ['playwright', 'playwright-core', '../services/cloud/updateService'],
  };
  buildSync({
    ...options,
    entryPoints: ['src/host/runtime/browserHost/child.ts'],
    outfile: path.join(root, 'browserHost.cjs'),
  });
  return bundle({
    ...options,
    stdin: {
      resolveDir: repo,
      contents: `
        ${isSmoke ? `
          export { runRuntimeSmoke } from './src/host/agent/runtime/gameArtifactRuntimeSmoke';
          export { runLightPlayabilitySmoke } from './src/host/agent/runtime/browser/lightPlayabilitySmoke';
          export { runBrowserVisualSmoke } from './src/host/agent/runtime/browser/visualSmoke';
          export { validateGameArtifact } from './src/host/agent/runtime/gameArtifactValidator';
        ` : ''}
        export { runArtifactPreviewHealth } from './src/host/agent/runtime/browser/artifactPreviewHealth';
        export { BROWSER_HOST_TIMEOUTS } from './src/shared/constants/timeouts';
        export { htmlToPdf } from './src/host/services/design/pdfExport';
        export { runBrowserJob } from './src/host/runtime/browserHost/client';
      `,
    },
    external: ['playwright', 'playwright-core'],
    alias: { pdfkit: 'pdfkit/js/pdfkit.standalone.js' },
    outfile: entry,
    // No token and explicit locale. Fail if either unused service gets called.
    plugins: [{
      name: 'mock-update',
      setup(api) {
        api.onResolve({ filter: /services\/(infra\/browserPool|core\/configService)$/ }, () => ({ path: 'unused', namespace: 'probe' }));
        api.onLoad({ filter: /.*/, namespace: 'probe' }, () => ({
          contents: 'export function getBrowserService(){throw Error("unexpected pool")} export const getConfigService=getBrowserService;',
        }));
        api.onResolve({ filter: /services\/cloud\/updateService$/ }, () => ({ path: mock }));
      },
    }],
  });
}

function instrument() {
  const load = Module._load;
  Module._load = function (id, ...args) {
    if (pattern.test(id)) loads.push(id);
    return load.call(this, id, ...args);
  };
  const fork = cp.fork;
  cp.fork = function (...args) {
    const child = fork(...args);
    hosts.push(child);
    assert.equal(args[2].env.NODE_OPTIONS, undefined);
    assert.equal(args[2].env.CODE_AGENT_WEB_AUTH_TOKEN, undefined);
    assert.deepEqual(args[2].execArgv, []);
    if (scenario === 'playability-hang' || scenario === 'preview-hang' || scenario === 'hang' || scenario === 'queue') child.kill('SIGSTOP');
    if (scenario === 'hang') {
      // Darwin terminates stopped processes on TERM. Simulate lost TERM to require escalation.
      const kill = child.kill.bind(child);
      child.kill = signal => {
        console.log('signal', signal);
        return signal === 'SIGTERM' || kill(signal);
      };
    }
    child.on('message', message => {
      if (message.type !== 'prepare') return;
      if (scenario === 'kill') child.kill('SIGKILL');
      if (scenario === 'cancel') controller.abort();
    });
    return child;
  };
}

const controller = new globalThis.AbortController();

async function isolation(htmlToPdf) {
  let hits = 0;
  const server = http.createServer((_req, res) => { hits++; res.end(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const html = '<!doctype html><meta charset="utf-8"><p>第一页 Alpha</p>' +
      `<img src="http://127.0.0.1:${server.address().port}/blocked"><p style="break-before:page">第二页 Beta</p>`;
    const pdf = await htmlToPdf(html);
    const cache = Object.keys(loadModule.cache).filter(key => pattern.test(key));
    const pages = pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length;
    console.log(JSON.stringify({
      pid: process.pid, children: hosts.map(h => h.pid), loads, cache,
      header: pdf.subarray(0, 5).toString(), pages, externalRequests: hits,
    }));
    assert.equal(loads.length, 0, 'Playwright loaded on main thread');
    assert.deepEqual(cache, []);
    assert.equal(hosts.length, 1);
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    assert.equal(pages, 2);
    assert.equal(hits, 0);
  } finally {
    server.close();
  }
}

async function preview({ runArtifactPreviewHealth, BROWSER_HOST_TIMEOUTS }) {
  delete process.env.CODE_AGENT_WEB_AUTH_TOKEN;
  process.env.CODE_AGENT_BROWSER_PROVIDER = 'playwright-bundled';
  const hang = scenario === 'preview-hang';
  const kill = scenario === 'preview-kill';
  const missing = scenario === 'preview-missing';
  if (hang) BROWSER_HOST_TIMEOUTS.job = 250;
  const server = http.createServer((_req, res) => {
    hosts[0].kill('SIGKILL');
    res.end();
  });
  const delay = monitorEventLoopDelay({ resolution: 10 });
  try {
    if (kill) await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const img = kill ? `<img src="http://127.0.0.1:${server.address().port}/loaded">` : '';
    const file = path.join(root, 'index.html');
    fs.writeFileSync(file, `<!doctype html><html><body><main>Spring book club meets on Saturday.${img}</main></body></html>`);
    delay.enable();
    await sleep(samplePaddingMs);
    const start = Date.now();
    const summary = await runArtifactPreviewHealth(file, { locale: 'en', timeoutMs: hang ? 100 : undefined });
    const elapsed = Date.now() - start;
    await sleep(samplePaddingMs);
    delay.disable();
    const cache = Object.keys(loadModule.cache).filter(key => pattern.test(key));
    const { route, passed, checkerFailed, skipped, attempted, failures, checks } = summary;
    console.log(JSON.stringify({
      scenario, pid: process.pid, children: hosts.map(h => h.pid), loads, cache,
      route, passed, checkerFailed, skipped, attempted, failures, checks, elapsed,
      maxMs: delay.max / 1e6, medianMs: delay.percentile(50) / 1e6, p95Ms: delay.percentile(95) / 1e6,
    }));
    assert.equal(loads.length, 0, 'Playwright loaded on main thread');
    assert.deepEqual(cache, []);
    assert.equal(hosts.length, 1);
    assert.equal(route, 'self-started-chrome');
    assert.match(summary.fallbackReason, /webServer auth token is missing/);
    assert.equal(attempted, !missing);
    assert.equal(passed, !kill && !hang);
    assert.equal(skipped, missing || undefined);
    assert.equal(checkerFailed, (kill || hang) || undefined);
    if (kill || hang) assert.deepEqual(failures, ['Unable to run artifact preview health: Browser unavailable.']);
    if (kill) assert.equal(hosts[0].signalCode, 'SIGKILL');
    if (hang) assert.ok(elapsed >= 350);
    if (missing) {
      assert.match(checks.join(' '), /Playwright package is unavailable/);
      assert.equal(installs, 0);
    }
  } finally {
    delay.disable();
    if (kill) server.close();
  }
}

async function smoke(api) {
  if (scenario === 'playability-prepare-missing') {
    api.BROWSER_HOST_TIMEOUTS.job = 2000;
    const preparing = api.runLightPlayabilitySmoke('game.html', 6000);
    api.BROWSER_HOST_TIMEOUTS.job = 100;
    const queued = await api.runRuntimeSmoke('game.html', 7000);
    const summaries = [queued, await preparing];
    console.log(JSON.stringify({ scenario, summaries }));
    assert.equal(installs, 1);
    assert.equal(hosts.length, 1);
    for (const summary of summaries) {
      assert.equal(summary.attempted, false);
      assert.equal(summary.skipped, true);
      assert.equal(summary.passed, true);
    }
    return;
  }
  if (scenario === 'playability-bad-provider') {
    api.BROWSER_HOST_TIMEOUTS.job = 15_000;
    const file = path.join(root, 'page.html');
    fs.writeFileSync(file, '<p>Ready</p>');
    process.env.CODE_AGENT_BROWSER_PROVIDER = 'chromium';
    const rejected = await Promise.all([
      api.runLightPlayabilitySmoke(file, 6000), api.runRuntimeSmoke(file, 7000),
    ]);
    delete process.env.CODE_AGENT_BROWSER_PROVIDER;
    // A request that cannot be built must release the serial slot.
    const gone = path.join(root, 'gone');
    fs.mkdirSync(gone);
    process.chdir(gone);
    fs.rmdirSync(gone);
    const unbuilt = await api.runLightPlayabilitySmoke(file, 6000);
    process.chdir(root);
    const recovered = await api.runLightPlayabilitySmoke(file, 6000);
    console.log(JSON.stringify({ scenario, children: hosts.map(h => h.pid), rejected, unbuilt, recovered }));
    // Same summaries as the in-process smokes returned for an unsupported setting.
    const reason = 'Unsupported managed browser provider: chromium';
    assert.deepEqual(rejected, [`无法运行可玩性冒烟: ${reason}`, `无法运行交互 smoke 验收: ${reason}`]
      .map(failure => ({ attempted: true, passed: false, failures: [failure], checks: [] })));
    assert.equal(unbuilt.skipped, true);
    assert.equal(recovered.attempted, true, 'browser queue stayed blocked after an unbuilt request');
    assert.equal(recovered.passed, true, JSON.stringify(recovered.failures));
    assert.equal(hosts.length, 3);
    assert.deepEqual(loads, []);
    return;
  }
  if (scenario === 'mixed-steps-smoke') {
    const file = path.join(root, 'steps.html');
    fs.writeFileSync(file, '<button id="start">Start</button>');
    // The selector gets its own wait budget even with a short host deadline.
    api.BROWSER_HOST_TIMEOUTS.job = 250;
    const result = await api.runBrowserVisualSmoke(file, {
      allowComputerUseFallback: false,
      interactions: [
        { viewport: 'desktop', action: { type: 'click', selector: '#start' } },
        { viewport: 'desktop', action: { type: 'click-selector', selector: '#start' }, expect: { textVisible: 'Start' } },
      ],
    });
    assert.equal(result.attempted, true);
    assert.equal(result.passed, false);
    const steps = result.diagnostics.interactions;
    assert.deepEqual(steps.map(step => step.passed), [false, true]);
    assert.match(steps[0].failures[0], /Invalid action arguments/);
    assert.deepEqual(loads, []);
    return;
  }
  if (scenario === 'visual-missing' || scenario === 'visual-invalid') {
    const invalid = scenario === 'visual-invalid';
    if (invalid) {
      const pkg = path.join(root, 'node_modules', 'playwright');
      fs.mkdirSync(pkg, { recursive: true });
      fs.writeFileSync(path.join(pkg, 'index.js'), 'module.exports = {};');
    }
    // Only the parent sees this opt-out. Prove the fallback route without touching a desktop.
    process.env.CODE_AGENT_BROWSER_PROVIDER = 'playwright-bundled';
    process.env.CODE_AGENT_BROWSER_VISUAL_SMOKE_COMPUTER_FALLBACK = '0';
    const file = path.join(root, 'missing.html');
    const disabled = await api.runBrowserVisualSmoke(file, { allowComputerUseFallback: false });
    assert.equal(disabled.skipped, true);
    assert.match(disabled.checks[0], /Computer Use fallback disabled for this validation/);
    const allowed = await api.runBrowserVisualSmoke(file, { allowComputerUseFallback: true });
    assert.equal(allowed.skipped, true);
    assert.match(allowed.checks[0], /CODE_AGENT_BROWSER_VISUAL_SMOKE_COMPUTER_FALLBACK/);
    const reason = invalid
      ? 'Playwright package loaded from [path] has no chromium export.'
      : 'Playwright package is unavailable in this runtime; prepare local browser automation components or use system Chrome after the package is present.';
    console.log(JSON.stringify({ scenario, disabled: disabled.checks, allowed: allowed.checks, fallback: allowed.diagnostics.computerUseFallback }));
    assert.equal(disabled.checks[0], `browser visual smoke skipped: ${reason} Computer Use fallback disabled for this validation.`);
    assert.equal(allowed.checks[1], `Playwright/browser reason: ${reason}`);
    assert.equal(allowed.diagnostics.computerUseFallback.reason, reason);
    assert.equal(hosts.length, 2);
    assert.deepEqual(loads, []);
    return;
  }
  const kill = scenario === 'playability-kill';
  const hang = scenario === 'playability-hang';
  const missing = scenario === 'playability-missing';
  const validator = scenario === 'validator-smoke';
  const server = http.createServer((_req, res) => {
    hosts[0].kill('SIGKILL');
    res.end();
  });
  const delay = monitorEventLoopDelay({ resolution: 10 });
  try {
    if (hang) api.BROWSER_HOST_TIMEOUTS.job = 250;
    if (kill) await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const img = kill ? `<img src="http://127.0.0.1:${server.address().port}/loaded">` : '';
    // The contract fixture normally exercises the simulation only. Paint a visible playfield too.
    const html = fs.readFileSync(path.join(repo, 'tests/unit/agent/breakout.html'), 'utf8')
      .replace('min(100vw - 16px, 800px)', 'min(100vw - 16px, 125dvh)')
      // Draw the first frame synchronously with the canvas, before the simulation
      // script. A slow first navigation must never expose an unpainted playfield.
      .replace('</canvas>', `</canvas><script>
        const ctx = document.querySelector('canvas').getContext('2d', { willReadFrequently: true });
        function paint() {
          const paddleX = window.__GAME_TEST__?.snapshot().paddleX ?? 350;
          ctx.fillStyle = 'navy'; ctx.fillRect(0, 0, 800, 600);
          ctx.fillStyle = 'yellow'; ctx.fillRect(100, 100, 600, 100);
          ctx.fillRect(paddleX % 700, 540, 100, 16);
        }
        ctx.canvas.addEventListener('contextrestored', paint);
        paint();
        requestAnimationFrame(function redraw() {
          paint();
          requestAnimationFrame(redraw);
        });
      </script>`)
      .replace('</body>', `${img}</body>`);
    const file = path.join(root, 'arkanoid.html');
    fs.writeFileSync(file, html);
    delay.enable();
    await sleep(samplePaddingMs);
    const start = Date.now();
    let result;
    if (validator) {
      result = await api.validateGameArtifact(file, {
        runRuntimeSmoke: true, runBrowserVisualSmoke: true, runLightPlayabilitySmoke: true,
        allowBrowserVisualComputerFallback: false,
      });
    } else if (scenario === 'visual-smoke') {
      result = await api.runBrowserVisualSmoke(file, {
        allowComputerUseFallback: false,
        interactions: [{ action: { type: 'press', key: 'Space' }, expect: { nonblankCanvasMin: 1 } }],
      });
    } else if (scenario === 'runtime-smoke') {
      result = await api.runRuntimeSmoke(file, 7000);
    } else {
      result = await api.runLightPlayabilitySmoke(file, 6000);
    }
    const elapsed = Date.now() - start;
    await sleep(samplePaddingMs);
    delay.disable();
    const cache = Object.keys(loadModule.cache).filter(key => pattern.test(key));
    const summaries = validator ? [result.runtimeSmoke, result.browserVisualSmoke, result.playabilitySmoke] : [result];
    console.log(JSON.stringify({
      scenario, pid: process.pid, children: hosts.map(h => h.pid), loads, cache, elapsed,
      maxMs: delay.max / 1e6, medianMs: delay.percentile(50) / 1e6, p95Ms: delay.percentile(95) / 1e6,
      passed: result.passed, failures: result.failures,
      summaries: summaries.map(s => ({ attempted: s?.attempted, passed: s?.passed, skipped: s?.skipped, checks: s?.checks.slice(0, 1) })),
    }));
    assert.equal(loads.length, 0, 'Playwright loaded on main thread');
    assert.deepEqual(cache, []);
    assert.equal(hosts.length, validator ? 3 : 1);
    assert.equal(result.passed, !hang, JSON.stringify({ failures: result.failures, diagnostics: result.diagnostics }));
    for (const summary of summaries) {
      assert.equal(summary.attempted, !kill && !missing);
      assert.equal(summary.skipped, kill || missing || undefined);
      assert.equal(summary.passed, !hang);
    }
    if (scenario === 'visual-smoke') assert.equal(result.diagnostics.interactions.length, 2);
    if (kill) assert.equal(hosts[0].signalCode, 'SIGKILL');
    if (hang) assert.match(result.failures.join(' '), /timed out/);
    if (missing) assert.match(result.checks.join(' '), /Playwright package is unavailable/);
  } finally {
    delay.disable();
    if (kill) server.close();
  }
}

async function main() {
  await build();
  process.chdir(root);
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('AGENT_NEO_')) delete process.env[key];
  }
  process.env.CODE_AGENT_DATA_DIR = root;
  process.env.AGENT_NEO_BUNDLED_RUNTIME_ROOT = (isSmoke && !scenario.endsWith('-missing') && scenario !== 'visual-invalid')
    || ['isolation', 'launch', 'preview', 'preview-kill'].includes(scenario) ? repo : root;
  if (scenario === 'launch') process.env.PLAYWRIGHT_BROWSERS_PATH = root;
  process.env.NODE_OPTIONS = '--require=must-not-be-inherited';
  process.env.CODE_AGENT_WEB_AUTH_TOKEN = 'sentinel';
  instrument();
  const api = loadModule(entry);
  const { htmlToPdf, runBrowserJob } = api;
  const expectError = async (promise, pattern) => {
    await assert.rejects(promise, error => {
      console.log(error.message);
      return pattern.test(error.message);
    });
  };
  const job = options => runBrowserJob('htmlToPdf', { html: 'test' }, options);
  if (isSmoke) {
    await smoke(api);
  } else if (scenario.startsWith('preview')) {
    await preview(api);
  } else if (scenario === 'isolation') {
    await isolation(htmlToPdf);
  } else if (scenario === 'launch') {
    await expectError(htmlToPdf('test'), /^host-job-failed$/);
  } else if (scenario === 'missing') {
    await expectError(htmlToPdf('test'), /PDF 导出需要 Playwright Chromium：Playwright package is unavailable/);
    assert.equal(installs, 0);
  } else if (scenario === 'install') {
    const results = await Promise.all([htmlToPdf('one'), htmlToPdf('two')]);
    assert.equal(installs, 1);
    assert.equal(hosts.length, 2);
    for (const result of results) assert.equal(result.subarray(0, 5).toString(), '%PDF-');
  } else if (scenario === 'kill') {
    await expectError(job(), /host-crashed/);
    assert.equal(hosts[0].signalCode, 'SIGKILL');
  } else if (scenario === 'hang') {
    const start = Date.now();
    await expectError(job({ deadline: start + 250 }), /host-timeout/);
    console.log(Date.now() - start, hosts[0].signalCode);
    assert.ok(Date.now() - start >= 3240); // allow timer rounding
    assert.equal(hosts[0].signalCode, 'SIGKILL');
  } else if (scenario === 'cancel') {
    await expectError(job({ signal: controller.signal }), /host-cancelled/);
  } else if (scenario === 'queue') {
    const first = assert.rejects(job(), /host-crashed/);
    const second = job({ signal: controller.signal });
    controller.abort();
    await assert.rejects(second, /host-cancelled/);
    await expectError(job({ deadline: Date.now() + 100 }), /host-timeout/);
    assert.equal(hosts.length, 1);
    hosts[0].kill('SIGKILL');
    await first;
  }
  assert.ok(hosts.length);
  for (const host of hosts) assert.throws(() => process.kill(host.pid, 0), { code: 'ESRCH' });
  console.log(scenario, 'passed', hosts.map(h => [h.pid, h.exitCode, h.signalCode]), { installs });
}

await main().finally(() => {
  process.chdir(repo);
  for (const host of hosts) {
    if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
  }
  fs.rmSync(root, { recursive: true, force: true });
});
