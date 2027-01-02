#!/usr/bin/env npx tsx
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TestCase } from '@host/testing/types';
import { createCleanEvalSandbox } from '../lib/eval-sandbox';
import { createIsolatedEvalState } from '../lib/eval-isolated-state';
import { orders, oracle } from './dashboard-oracle';
import { checkDashboard, dashboardJson } from './dashboard-browser';

const id = 'data-dashboard-offline';
const sources = ['data-csv-aggregate', 'data-cleaning'];
const prompt = 'Use orders.csv to build a self-contained offline dashboard.html. Keep the first row for each order ID and omit blank amounts. Sales add, refunds subtract. Show net sales overall and by region to two decimals, a live regional bar chart with a zero baseline, matching legend and labeled values, and order-level details with ID, region and signed amount. Let me filter All, East, West or North. Update the chart, legend, totals and rows together.';
const artifact = 'dashboard.html';

async function loadCase(): Promise<TestCase> {
  const { loadTestSuite } = await import('@host/testing/testCaseLoader');
  const suite = await loadTestSuite(path.resolve('.claude/test-cases/08-data-analysis-tests.yaml'));
  const selected = sources.map(source => {
    const found = suite.cases.filter(c => c.id === source);
    if (found.length !== 1) throw new Error('Expected exactly one ' + source);
    return found[0];
  });
  const { type, category } = selected[0];
  if (type !== 'task' || !category || selected.some(c => c.type !== type || c.category !== category)) {
    throw new Error('Incompatible source cases');
  }
  const { default_timeout: timeout, default_max_cost_usd: max_cost_usd } = suite;
  if (!timeout || !max_cost_usd || timeout <= 0 || max_cost_usd <= 0) throw new Error('Missing suite limits');
  return {
    id, type, category, description: 'Offline regional order dashboard', prompt,
    tags: [...new Set(selected.flatMap(c => [...(c.inheritedTags ?? []), ...(c.tags ?? [])]))],
    timeout, max_cost_usd, expect: { file_exists: [artifact] },
  };
}

const credentials = [process.env.AUTO_TEST_API_KEY, process.env.XIAOMI_API_KEY]
  .filter((value): value is string => Boolean(value));

function subscription() {
  const env = process.env;
  const provider = env.AUTO_TEST_PROVIDER ?? 'xiaomi';
  const model = env.AUTO_TEST_MODEL ?? env.XIAOMI_MODEL;
  const [apiKey] = credentials;
  const baseUrl = env.AUTO_TEST_BASE_URL ?? env.XIAOMI_API_URL;
  if (provider !== 'xiaomi' || model !== 'neohorse-1.5-flash-preview' ||
      baseUrl !== 'https://tokenrhythm.studio/v1' || !apiKey) {
    throw new Error('Missing or mismatched Xiaomi subscription injection');
  }
  return { provider, model, apiKey, baseUrl };
}

function redact(value: unknown) {
  return dashboardJson(value, credentials);
}

async function main(args: string[]) {
  if (args.length !== 2 || args[0] !== '--ids' || args[1] !== id) {
    throw new Error('Required selector --ids ' + id);
  }
  const runId = 'dashboard-' + Date.now().toString(36);
  const evidence = fs.mkdtempSync(path.join(os.tmpdir(), runId + '-'));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-db-'));
  process.env.CODE_AGENT_DATA_DIR = data;
  const sandbox = createCleanEvalSandbox(process.cwd());
  const decisions: unknown[] = [];
  const failures: string[] = [];
  const report: Record<string, unknown> = {
    runId, evidence: path.basename(evidence), sources, artifact, decisions, failures,
    version: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    input: orders, sha256: createHash('sha256').update(orders).digest('hex'), prompt,
    runner: 'NOT_RUN', browser: 'NOT_RUN',
  };
  let state: Awaited<ReturnType<typeof createIsolatedEvalState>> | undefined;
  let agent: import('@host/testing/agentAdapter').StandaloneAgentAdapter | undefined;
  let runnerPassed = false;
  let browserPassed = false;
  try {
    fs.writeFileSync(path.join(sandbox.dir, 'orders.csv'), orders, { flag: 'wx', mode: 0o400 });
    report.staged = fs.readdirSync(sandbox.dir);
    const task = await loadCase();
    report.task = task;
    const modelConfig = subscription();
    const { requireScriptedRunPermissionHandler } = await import('@host/permissions/scriptedRunPermissionPolicy');
    const permission = requireScriptedRunPermissionHandler();
    const { getProtocolRegistry } = await import('@host/tools/protocolRegistry');
    getProtocolRegistry();
    state = await createIsolatedEvalState(data);
    const { StandaloneAgentAdapter, EVAL_AGENT_DEFAULTS } = await import('@host/testing/agentAdapter');
    const { TestRunner, createDefaultConfig } = await import('@host/testing/testRunner');
    agent = new StandaloneAgentAdapter({
      ...EVAL_AGENT_DEFAULTS, ...state, modelConfig, workingDirectory: sandbox.dir,
      sessionType: 'eval', includeClaudeLegacySkills: false, maxSystemPromptTokens: 12_000,
      restrictWritesToWorkspace: true,
      requestPermission: async request => {
        const decision = await permission(request);
        decisions.push({ tool: request.tool, type: request.type, approved: decision.approved });
        return decision;
      },
    });
    const info = agent.getAgentInfo();
    report.identity = { provider: info.provider, model: info.model };
    if (info.provider !== modelConfig.provider || info.model !== modelConfig.model ||
        info.endpoint !== new URL(modelConfig.baseUrl).host) throw new Error('Effective route mismatch');
    const runner = new TestRunner(createDefaultConfig(sandbox.dir), agent);
    try {
      const result = await runner.runSingleTest(task);
      // A runner result can include session identifiers, private paths and entire tool payloads.
      const { status, invalid, duration, costUsd, costLimitUsd, usageStatus, failureReason, errors } = result;
      report.runner = {
        status, invalid, duration, costUsd, costLimitUsd, usageStatus, failureReason, errors,
        responses: result.responses.length,
        toolExecutions: result.toolExecutions.map(({ tool, success, permissionDenied, error }) =>
          ({ tool, success, permissionDenied, error })),
      };
      runnerPassed = result.status === 'passed' && !result.invalid;
    } catch (error) {
      failures.push('runner: ' + String(error));
    }
    try {
      const browser = await checkDashboard(path.join(sandbox.dir, artifact), evidence);
      report.browser = {
        passed: browser.passed, sha256: browser.sha256, errors: browser.errors,
        states: browser.states.map(({ capture, filter, total, rows, failures }) =>
          ({ capture, filter, total, rows, failures })),
      };
      browserPassed = browser.passed;
    } catch (error) {
      failures.push('inspection: ' + String(error));
    }
  } catch (error) {
    failures.push('infrastructure: ' + String(error));
  } finally {
    report.oracle = ['All', 'West', 'East', 'North'].map(filter => ({ filter, ...oracle(filter) }));
    try {
      await agent?.finalizeSession();
    } catch (error) {
      failures.push('session: ' + String(error));
    }
    report.passed = runnerPassed && browserPassed && !failures.length;
    const output = redact(report);
    fs.writeFileSync(path.join(evidence, 'run.json'), output);
    console.log(output);
    state?.database.close();
    sandbox.cleanup();
    fs.rmSync(data, { recursive: true, force: true });
    if (!report.passed) process.exitCode = 1;
  }
}

main(process.argv.slice(2)).catch(error => {
  console.error(redact(String(error)));
  process.exitCode = 1;
});
