// Run each case in a fresh Node VM, outside the checkout's module resolution tree.
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import Module, { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import console from 'node:console';
import { buildSync, build as bundle } from 'esbuild';

const loadModule = createRequire(import.meta.url);
const scenario = process.argv[2];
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
    isUpdateServiceInitialized: () => scenario === 'install',
    prepareRuntimeAssetOnDemand: async id => {
      assert.equal(id, 'playwright-browser-runtime');
      installs++;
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
        export { htmlToPdf } from './src/host/services/design/pdfExport';
        export { runBrowserJob } from './src/host/runtime/browserHost/client';
      `,
    },
    external: ['playwright', 'playwright-core'],
    alias: { pdfkit: 'pdfkit/js/pdfkit.standalone.js' },
    outfile: entry,
    // Only the parent update service is replaced.
    plugins: [{
      name: 'mock-update',
      setup(api) {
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
    if (scenario === 'hang' || scenario === 'queue') child.kill('SIGSTOP');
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

async function main() {
  await build();
  process.chdir(root);
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('AGENT_NEO_')) delete process.env[key];
  }
  process.env.CODE_AGENT_DATA_DIR = root;
  process.env.AGENT_NEO_BUNDLED_RUNTIME_ROOT = ['isolation', 'launch'].includes(scenario) ? repo : root;
  if (scenario === 'launch') process.env.PLAYWRIGHT_BROWSERS_PATH = root;
  process.env.NODE_OPTIONS = '--require=must-not-be-inherited';
  process.env.CODE_AGENT_WEB_AUTH_TOKEN = 'sentinel';
  instrument();
  const { htmlToPdf, runBrowserJob } = loadModule(entry);
  const expectError = async (promise, pattern) => {
    await assert.rejects(promise, error => {
      console.log(error.message);
      return pattern.test(error.message);
    });
  };
  const job = options => runBrowserJob('htmlToPdf', { html: 'test' }, options);
  if (scenario === 'isolation') {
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
