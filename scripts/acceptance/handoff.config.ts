import base from '../../vitest.config';

export default {
  ...base,
  test: {
    ...base.test,
    include: ['scripts/acceptance/handoff.eval.ts'],
    // Keep private inputs out of diagnostic logs, including provider and FTS traces.
    onConsoleLog: (line: string) => line.startsWith('[HandoffEval]') ? undefined : false,
    testTimeout: 24 * 60 * 60 * 1000,
  },
};
