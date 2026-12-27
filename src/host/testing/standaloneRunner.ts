import type { ModelConfig } from '../../shared/contract/model';
import { StandaloneAgentAdapter } from './agentAdapter';
import { TestRunner } from './testRunner';
import type { TestRunnerConfig } from './types';

/** Keep the suite's model selection while binding each worker or blind trial to its own directory. */
export function createStandaloneTestRunner(config: TestRunnerConfig, modelConfig: ModelConfig): TestRunner {
  const createAgent = ({ workingDirectory }: { workingDirectory: string }) =>
    new StandaloneAgentAdapter({ workingDirectory, modelConfig: { ...modelConfig } });
  return new TestRunner(config, createAgent(config), createAgent);
}
