import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AgentFactory, IsolatedTestExecutionFactory, TestExecutionContext } from './testRunnerAgentInterface';

// Both setup scripts write CommonJS .js files. Keep their package scope local to one trial.
export const COMMON_JS_CASE = 'modify-verify-modify';

export async function runInCommonJsWorkspace<T>(
  parent: string,
  factory: AgentFactory | undefined,
  isolated: IsolatedTestExecutionFactory | undefined,
  run: (context: TestExecutionContext) => Promise<T>,
): Promise<T> {
  const workingDirectory = await mkdtemp(path.join(parent, 'mvm-'));
  try {
    await writeFile(path.join(workingDirectory, 'package.json'), '{"type":"commonjs"}\n');
    if (isolated) {
      const context = await isolated(workingDirectory);
      try {
        if (context.workingDirectory !== workingDirectory) throw new Error('CommonJS workspace mismatch');
        return await run(context);
      } finally {
        await context.cleanup();
      }
    }
    if (!factory) throw new Error('CommonJS workspace requires an agent factory');
    const agent = await factory({ workingDirectory });
    try {
      return await run({ agent, workingDirectory });
    } finally {
      await agent.finalizeSession?.();
    }
  } finally {
    await rm(workingDirectory, { recursive: true, force: true });
  }
}
