import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createStrictEvalSandbox, type EvalSandbox } from '../../../packages/internal/evaluation-center/scripts/lib/eval-sandbox';
import { createDefaultConfig, TestRunner, type AgentInterface } from '../../../src/host/testing/testRunner';
import type { TestCase } from '../../../src/host/testing/types';

function loadCase(file: string, id: string): TestCase {
  const suite = parse(readFileSync(path.join('.claude/test-cases', file), 'utf8'));
  const test = suite.cases.find((item: TestCase) => item.id === id);
  if (!test) throw new Error(id);
  return test;
}

const parity = loadCase('19-incremental-edit-tests.yaml', 'modify-verify-modify');
const read = loadCase('01-tool-tests.yaml', 'read-file-exists');
const manifest = (cwd: string) => readFileSync(path.join(cwd, 'package.json'), 'utf8');
const original = manifest(process.cwd());
let sandbox: EvalSandbox;

beforeAll(() => {
  sandbox = createStrictEvalSandbox(process.cwd());
}, 60000);
afterAll(() => sandbox?.cleanup(), 60000);

function probe(onMessage: (prompt: string) => void): AgentInterface {
  return {
    reset: async () => {},
    getAgentInfo: () => ({ name: 'probe', model: 'probe', provider: 'mock' }),
    async sendMessage(prompt) {
      onMessage(prompt);
      return { responses: ['probe'], toolExecutions: [], turnCount: 1, errors: [] };
    },
  };
}

it.each(['ordinary', 'isolated'])('first run reaches the parity assertion (%s)', async mode => {
  const root = sandbox.dir;
  const trials = new Set<string>();
  const cleanup = vi.fn();
  const runs: { status: number | null; stderr: string; type: string }[] = [];
  const turns: string[] = [];
  const reads: string[] = [];
  const bind = (cwd: string) => probe(prompt => {
    if (prompt === read.prompt) {
      reads.push(cwd);
      const { name, version } = JSON.parse(manifest(cwd));
      console.log(JSON.stringify({ mode, cwd, name, version }));
      return;
    }
    turns.push(prompt);
    if (prompt === parity.prompt) {
      trials.add(cwd);
      const { type } = JSON.parse(manifest(cwd));
      const { status, stdout, stderr } = spawnSync('node', ['test-mvm.test.js'], { cwd, encoding: 'utf8' });
      console.log(JSON.stringify({ mode, cwd, type, status, stdout, stderr }));
      runs.push({ status, stderr, type });
    }
  });
  const runner = new TestRunner(createDefaultConfig(root), bind(root),
    ({ workingDirectory }) => bind(workingDirectory), undefined,
    mode === 'isolated' ? (cwd = root) => ({ workingDirectory: cwd, agent: bind(cwd), cleanup }) : undefined);
  for (let trial = 1; trial <= 2; trial++) {
    const result = await runner.runIsolatedSingleTest(parity);
    expect(runs).toHaveLength(trial);
    const { status, stderr, type } = runs[trial - 1];
    expect(status).toBe(1);
    expect(stderr).toContain('AssertionError [ERR_ASSERTION]: 2 should be even');
    expect(stderr).not.toContain('require is not defined');
    expect(type).toBe('commonjs');
    expect(result.errors).toEqual([]);
    expect(turns.splice(0)).toEqual([parity.prompt, ...parity.follow_up_prompts!]);
    expect(trials.size).toBe(trial);
    for (const dir of trials) expect(existsSync(dir)).toBe(false);
    expect(cleanup).toHaveBeenCalledTimes(mode === 'isolated' ? trial : 0);
  }
  console.log(JSON.stringify({ mode, trials: [...trials], removed: [...trials].every(dir => !existsSync(dir)) }));
  await runner.runIsolatedSingleTest(read);
  expect(reads).toEqual([root]);
  expect(manifest(root)).toBe(original);
  expect(existsSync(path.join(root, 'test-mvm.js'))).toBe(false);
});

it('releases the workspace if agent construction fails', async () => {
  let allocated = '';
  const runner = new TestRunner(createDefaultConfig(sandbox.dir), probe(() => {}), ({ workingDirectory }) => {
    allocated = workingDirectory;
    throw new Error('factory failed');
  });
  await expect(runner.runSingleTest(parity)).rejects.toThrow('factory failed');
  expect(allocated).toBeTruthy();
  expect(existsSync(allocated)).toBe(false);
});

it('cleans up a mismatched isolated context before setup', async () => {
  const cleanup = vi.fn();
  const send = vi.fn();
  let allocated = '';
  const agent = probe(send);
  const runner = new TestRunner(createDefaultConfig(sandbox.dir), agent, undefined, undefined, cwd => {
    allocated = cwd ?? '';
    return { workingDirectory: sandbox.dir, agent, cleanup };
  });
  await expect(runner.runIsolatedSingleTest(parity)).rejects.toThrow('CommonJS workspace mismatch');
  expect(send).not.toHaveBeenCalled();
  expect(cleanup).toHaveBeenCalledOnce();
  expect(allocated).toBeTruthy();
  expect(existsSync(allocated)).toBe(false);
});
