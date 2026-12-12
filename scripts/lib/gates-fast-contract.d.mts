interface FastPolicy {
  baseline: string[];
  rules: Array<{ id: string; paths: string[]; files: string[] }>;
  packages: string[];
  sharedPackageInputs: string[];
  testsTypecheckInputs: string[];
}
interface Regression {
  paths: string[];
  files: string[];
  reason: string;
}
interface FastReport {
  success: boolean;
  numTotalTests: number;
  numPassedTests: number;
  numFailedTests?: number;
  numFailedTestSuites?: number;
  numRuntimeErrorTestSuites?: number;
  unhandledErrors?: unknown[];
  testResults: Array<{ name: string; status: string; assertionResults: Array<{ status: string }> }>;
}
export function digest(value: string | Uint8Array): string;
export function assertExactFiles(expected: string[], actual: string[], phase: string): void;
interface VitestDeferred {
  reason: 'over-cap';
  selected: number;
  maxFiles: number;
  files: string[];
  localFiles: string[];
}
export function validateFiles(root: string, files: string[], maxFiles: number): void;
export function planVitest(root: string, files: string[], policy: { maxFiles: number; deferMaxFiles: number; ciCoveredPrefixes: string[]; ciNotRunExact: string[] }): {
  mode: 'all-local' | 'deferred'; selected: number; cap: number; localFiles: string[]; deferredFiles: string[];
};
export function selectTests(policy: FastPolicy, changed: string[], regressions?: Regression[], deletedFiles?: string[]): {
  files: string[]; matchedRules: string[]; packages: string[]; testsTypecheck: boolean;
};
export function validateReport(expected: string[], report: FastReport, root: string): {
  files: number; tests: number; passed: number; hash: string;
};
/** FB-409: failed tests from a vitest json report, `file::test: first line`; [] when none/unreadable. */
export function summarizeVitestFailures(report: unknown, root: string, limit?: number): string[];
/** Snapshot comparison for the gates:fast end-of-run inputs check; [] = unchanged. */
export function changedInputs(initial: Record<string, string>, current: Record<string, string>): string[];
export function renderReceipt(receipt: {
  status: string; schemaVersion: number; headSha: string; baseSha: string;
  receiptId: string; ci: { status: string }; prNumber: number | null; error?: string;
  srcTypecheckDeferred?: { reason: 'local-over-budget'; budgetMs: number };
  testsTypecheckDeferred?: { reason: 'local-over-budget'; budgetMs: number };
  vitestDeferred?: VitestDeferred;
}): string[];
interface BudgetPolicy {
  heavySlotWaitMaxMs: number;
  budgetMs: number;
  budgetsMs?: Record<string, number>;
}
interface CommandDeadline {
  limit: 'gate' | 'total';
  limitMs: number;
  remainingMs: number;
  gateId: string | null;
}
export function validateBudgetPolicy(policy: BudgetPolicy, outerMs?: number): void;
export function scaleBudgetPolicy<P extends BudgetPolicy>(policy: P, env?: Record<string, string | undefined>): { policy: P; scale: number; outerMs: number };
export function extractGateIds(source: string): string[];
export function validateGateBudgetCoverage(policy: BudgetPolicy, gateIds: string[], outerMs?: number): void;
export function commandDeadline(policy: Omit<BudgetPolicy, 'heavySlotWaitMaxMs'>, gateId: string | null | undefined, runElapsedMs: number, gateElapsedMs: number): CommandDeadline;
export function budgetFailure(deadline: CommandDeadline, argv: string[]): string;
export function heavySlotLimit(env: Record<string, string | undefined>): number | null;
export function acquireHeavySlot(gate: string, limit: number, deadline: number): Promise<{ release: () => void } | { holders: number[] }>;
