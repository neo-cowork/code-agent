import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { grade, readWorkbook, stageBlindInput, type Group, type Verdict } from '../../src/host/testing/excel59196Grader';
import { blindPrompt } from '../../src/host/testing/excel59196';
import { loadTestSuite } from '../../src/host/testing/testCaseLoader';
import type { AgentFactory } from '../../src/host/testing/testRunnerAgentInterface';

const INPUT = 'test-59196.xlsx';
const OUTPUT = 'result.xlsx';
const VARIANTS = [1, 2, 3] as const;

/** Run one group with a fresh model workspace per variant. The adapter gets only cwd and prompt. */
export async function runExcel59196(repoRoot: string, group: Group, createAgent: AgentFactory) {
  const suite = await loadTestSuite(path.join(repoRoot, '.claude/test-cases/18-excel-benchmark-tests.yaml'));
  const testCase = suite.cases.find(item => item.id === 'excel-bench-59196');
  if (!testCase) throw new Error('Missing excel-bench-59196');
  const fixtures = path.join(repoRoot, 'benchmarks/excel-benchmark');
  let prompt = testCase.prompt.trimEnd();
  if (group === 'example') {
    const examples = await fs.readFile(path.join(fixtures, 'training-examples.md'), 'utf8');
    const example = examples.split('## excel-bench-59196\n')[1]?.split('\n## ')[0]?.trim();
    if (!example) throw new Error('Missing 59196 training example');
    prompt = example;
  } else {
    prompt = blindPrompt(prompt, group);
  }

  const outcomes: { variant: typeof VARIANTS[number]; verdict: Verdict }[] = [];
  const variants = group === 'example' ? [VARIANTS[0]] : VARIANTS;
  for (const variant of variants) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'excel-59196-'));
    try {
      const work = path.join(root, 'work');
      await fs.mkdir(work);
      const pair = path.join(fixtures, 'selected_10/59196', `${variant}_59196`);
      const inputPath = path.join(work, INPUT);
      if (group === 'example') await (await readWorkbook(`${pair}_input.xlsx`)).xlsx.writeFile(inputPath);
      else await stageBlindInput(`${pair}_input.xlsx`, inputPath);
      const stagedInput = await readWorkbook(inputPath);
      const agent = await createAgent({ workingDirectory: work });
      await agent.reset();
      const response = await agent.sendMessage(prompt);
      const verdict = response.errors.length
        ? 'agent-error'
        : await grade(stagedInput, path.join(work, OUTPUT), `${pair}_answer.xlsx`, group);
      outcomes.push({ variant, verdict });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }
  return outcomes;
}
