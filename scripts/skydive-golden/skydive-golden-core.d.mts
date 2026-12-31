export type StepStatus = 'pending' | 'pass' | 'fail' | 'skip';
export type OverallReceiptStatus = 'PASS' | 'INCOMPLETE' | 'FAIL';
export type RunMode = 'dry-run' | 'web-e2e' | 'packaged-acceptance';

export interface GoldenFailureScenario {
  id: string;
  name: string;
  defectFamily: string;
  locales: string[];
  webE2eLocales: string[];
  videoRequired: boolean;
  specs: string[];
  unitTests: string[];
  calibrationIds: string[];
  packagedStepIds: string[];
  gates: string[];
  expectedOutcome: string;
}

export interface GoldenMultiStateMatrix {
  id: string;
  name: string;
  viewport: { width: number; height: number } | null;
  locales: string[];
  webE2eLocales: string[];
  videoRequired: boolean;
  specs: string[];
  calibrationManifest: string | null;
  gates: string[];
}

export interface PackagedAcceptanceStepDef {
  id: string;
  order: number;
  title: string;
  relatedPrs: string[];
  defectFamily: string;
  locales: string[];
  howToVerify: string;
  passCriteria: string;
  requiredEvidenceTypes: string[];
}

export interface PackagedAcceptanceTask {
  schemaVersion: number;
  taskId: string;
  version: string;
  title: string;
  description: string;
  platform: string;
  steps: PackagedAcceptanceStepDef[];
}

export interface GoldenSuiteManifest {
  schemaVersion: number;
  suiteVersion: string;
  title: string;
  description: string;
  locales: string[];
  videoRequired: boolean;
  specConfigs?: {
    defaultConfig: string;
    defaultProject: string;
    overrides?: Record<string, { config: string; project: string | null }>;
  };
  gates: {
    deterministic: string[];
    vlm: {
      evaluatorScript: string;
      calibrationRunner: string;
      calibrationManifest: string;
      rubricItems: number;
      reasoningEffort: string;
      crossFamilyRequired: boolean;
      glmForbidden: boolean;
    };
  };
  failureScenarios: GoldenFailureScenario[];
  multiStateMatrices: GoldenMultiStateMatrix[];
  packagedAcceptanceTask: {
    id: string;
    manifestFile: string;
    requiredSteps: number;
    locales: string[];
    ownerLaunchMode: string;
  };
}

export interface LoadedGoldenSuite {
  suite: GoldenSuiteManifest;
  packagedTask: PackagedAcceptanceTask;
  suitePortablePath: string;
  packagedTaskPortablePath: string;
}

export interface VerifiedEvidenceEntry {
  kind: 'screenshot' | 'video';
  ext: string;
  path: string;
  basename: string;
  sha256: string;
  bytes: number;
  width?: number;
  height?: number;
}

export interface AppBundleIdentity {
  portablePath: string | null;
  buildVersion: string | null;
  pathFingerprint: string | null;
  bundleFingerprint: string | null;
  fingerprintSource: string | null;
}

export interface WebE2eSpecCoverageResult {
  topLevelErrors: number;
  flakyTotal: number;
  missingSpecs: string[];
  skippedSpecs: string[];
  failedSpecs: string[];
  flakySpecs: string[];
  perSpec: Array<{
    spec: string;
    executed: number;
    passed: number;
    failed: number;
    skipped: number;
    flaky: number;
  }>;
  complete: boolean;
}

export interface PackagedStepReceipt {
  id: string;
  order: number;
  title: string;
  defectFamily: string;
  status: StepStatus;
  recordedAt: string | null;
  note: string | null;
  evidence: VerifiedEvidenceEntry[];
}

export interface PackagedAcceptanceReceipt {
  schemaVersion: 1;
  mode: 'packaged-acceptance';
  taskId: string;
  suiteVersion: string;
  generatedAt: string;
  platform: string;
  commitSha: string;
  branch: string | null;
  app: AppBundleIdentity;
  overallStatus: OverallReceiptStatus;
  passed: boolean;
  counts: {
    total: number;
    pass: number;
    fail: number;
    skip: number;
    pending: number;
  };
  steps: PackagedStepReceipt[];
}

export interface ParsedDefectRecord {
  id: string;
  owner: string;
  severity: 'P0' | 'P1' | 'P2' | 'P3';
  status: string;
  reportedAt: string;
  reportedMs: number;
  resolvedAt: string | null;
  resolvedMs: number | null;
  defectFamily: string | null;
  reopened: boolean;
}

export interface UxMetricsReport {
  schemaVersion: 1;
  generatedAt: string;
  hasData: boolean;
  receiptsSummary: {
    total: number;
    byStatus: { PASS: number; INCOMPLETE: number; FAIL: number };
    byMode: Record<string, number>;
    latest: {
      mode: string | null;
      commitSha: string | null;
      overallStatus: string | null;
      generatedAt: string | null;
      counts: Record<string, number> | null;
    } | null;
  };
  defectsSummary: {
    total: number;
    weeklyByOwner: Array<{
      isoWeek: string;
      owner: string;
      P0: number;
      P1: number;
      P2: number;
      P3: number;
      total: number;
    }>;
    highPriority48hClearance: {
      total: number;
      maturedTotal: number;
      resolvedWithin48h: number;
      resolvedOver48h: number;
      openWithin48h: number;
      openOver48h: number;
      rate: number | null;
      maturedRate: number | null;
    };
    recurrence: {
      totalDefects: number;
      recurredDefects: number;
      recurredDefectIds: string[];
      recurrenceRate: number | null;
      closedFamilies: number;
      recurredFamilies: number;
      familyRecurrenceRate: number | null;
    };
  };
}

export const VALID_STEP_STATUSES: readonly StepStatus[];
export const VALID_RUN_MODES: readonly RunMode[];
export const VALID_LOCALES: readonly string[];
export const ACCEPTED_EVIDENCE_EXTENSIONS: readonly string[];

export function loadGoldenSuite(
  suitePath: string,
  repoRoot?: string,
): Promise<LoadedGoldenSuite>;

export function verifyEvidenceFile(
  filePath: string,
  repoRoot?: string,
  options?: { acceptedExtensions?: readonly string[] },
): Promise<VerifiedEvidenceEntry>;

export function computeAppBundleIdentity(
  appPath: string,
  repoRoot?: string,
  explicitBuildVersion?: string | null,
): Promise<AppBundleIdentity>;

export function evaluateWebE2eSpecCoverage(
  expectedSpecs: string[],
  parsedReports: Array<Record<string, unknown> | null>,
): WebE2eSpecCoverageResult;

export function parseKeyValueBindings(
  rawItems: string[],
  validKeys: Set<string>,
  optionName: string,
): Map<string, string[]>;

export function parseStepStatusUpdates(
  rawRecords: string[],
  validStepIds: Set<string>,
): Map<string, 'pass' | 'fail' | 'skip'>;

export function buildPackagedAcceptanceReceipt(input: {
  commitSha: string;
  branch?: string | null;
  appPath?: string | null;
  appBuildVersion?: string | null;
  appIdentity?: AppBundleIdentity | null;
  suiteVersion: string;
  packagedTask: PackagedAcceptanceTask;
  existingReceipt?: PackagedAcceptanceReceipt | null;
  stepUpdates?: Map<string, 'pass' | 'fail' | 'skip'>;
  evidenceByStep?: Map<string, VerifiedEvidenceEntry[]>;
  notesByStep?: Map<string, string>;
  repoRoot?: string;
  recordedAt?: string;
}): PackagedAcceptanceReceipt;

export function toIsoWeekKey(isoTimestamp: string): string;

export function parseDefectsJsonl(
  rawText: string,
  sourceLabel?: string,
): ParsedDefectRecord[];

export function computeUxMetrics(input: {
  receipts?: Array<Record<string, unknown>>;
  defects?: ParsedDefectRecord[];
  nowIso?: string;
}): UxMetricsReport;

export function renderUxMetricsMarkdown(metrics: UxMetricsReport): string;

export function sanitizeErrorMessage(error: unknown): string;
