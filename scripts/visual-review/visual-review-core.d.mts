export type ReviewMode = 'single' | 'triptych' | 'sequence';
export type AuthorFamily = 'google' | 'openai' | 'anthropic';
export type ReviewerFamily = 'google' | 'openai' | 'anthropic' | 'glm' | 'unknown';
export type ReviewVerdict = 'PASS' | 'REJECT';

export class DimensionMismatchError extends Error {}

export interface RubricItem {
  id: string;
  name: string;
  criterion: string;
  goldSource?: string;
}

export interface Rubric {
  version?: string;
  items: RubricItem[];
  [key: string]: unknown;
}

export interface ReviewItem {
  rubricId: string;
  status: 'PASS' | 'RED' | 'NA';
  reason: string;
  region: string;
}

export interface ReviewDraft {
  draftOnly: boolean;
  verdict?: ReviewVerdict;
  mode: ReviewMode;
  recommendHumanOpen: boolean;
  summary: string;
  items: ReviewItem[];
}

export interface FileDigestReceipt {
  path: string;
  basename: string;
  sha256: string;
  bytes: number;
}

export interface SensorContextLoadResult {
  parsed: unknown;
  summaryText: string;
  truncated: boolean;
  receipt: FileDigestReceipt;
}

export interface PromptOptions {
  gate?: boolean;
  sensorSummary?: string;
  frameLabels?: string[];
}

export interface ValidateReviewOptions {
  expectedDraftOnly?: boolean;
  requireVerdict?: boolean;
}

export interface ReviewerComplianceInput {
  model?: string | null;
  authorFamily?: string | null;
  gate?: boolean;
  engine?: string;
  requireExplicitModel?: boolean;
}

export interface ReviewerComplianceResult {
  model: string;
  explicitModel: string | null;
  reviewerFamily: ReviewerFamily;
  authorFamily: AuthorFamily | null;
}

export interface CodexTranscriptInspection {
  models: string[];
  endpoints: string[];
  forbiddenMatches: string[];
}

export interface RuntimeTranscriptCheckResult extends CodexTranscriptInspection {
  resolvedModel: string;
  resolvedFamily: ReviewerFamily;
  verificationSource: 'runtime-transcript' | 'cli-pinned-model' | 'unverified-default';
}

export interface PlaywrightAttachmentRef {
  name: string;
  contentType: string;
  path?: string;
  archived?: boolean;
}

export interface PlaywrightTestCaseResult {
  id: string;
  specId?: string;
  projectId?: string;
  projectName?: string;
  browserName?: string | null;
  browserVerifiedAtRuntime?: boolean;
  status: string;
  resultStatuses: string[];
  attachments?: PlaywrightAttachmentRef[];
  isAssertionFailure: boolean;
  isTimeout: boolean;
  isInfraError: boolean;
  isPassed: boolean;
  isSkipped: boolean;
}

export interface PlaywrightTestStats {
  topLevelErrors: number;
  expected: number;
  unexpected: number;
  flaky: number;
  skipped: number;
  projectBrowsers?: Record<string, string>;
  projectBrowsersById?: Record<string, string>;
  projectIdsByName?: Record<string, string[]>;
  tests: PlaywrightTestCaseResult[];
}

export interface RedGreenArtifactEntry {
  file: string;
  basename?: string;
  sha256: string;
  bytes: number;
  width?: number;
  height?: number;
}

export interface RedGreenPhaseArtifacts {
  log?: string;
  screenshots: RedGreenArtifactEntry[];
  videos: RedGreenArtifactEntry[];
}

export interface RedGreenContractInput {
  baseSha: string;
  headSha: string;
  baseRef?: string;
  headRef?: string;
  spec: string;
  config: string;
  project?: string;
  browser?: string | null;
  baseExitCode: number;
  headExitCode: number;
  baseTestStats: PlaywrightTestStats;
  headTestStats: PlaywrightTestStats;
  before: RedGreenPhaseArtifacts;
  after: RedGreenPhaseArtifacts;
  diffs?: Array<Record<string, unknown>>;
  platform?: string;
  formal?: boolean;
}

export interface RedGreenReceipt {
  schemaVersion: 2;
  mode: 'red-green';
  generatedAt: string;
  contractPassed: true;
  formal: boolean;
  evidenceTier: 'ci-linux-formal' | 'local-preview';
  platform: string;
  browser: string;
  project: string;
  baseSha: string;
  headSha: string;
  baseRef: string;
  headRef: string;
  spec: string;
  config: string;
  baseExpected: 'FAIL';
  baseActual: 'FAIL';
  baseExitCode: number;
  baseTestStats: PlaywrightTestStats;
  headExpected: 'PASS';
  headActual: 'PASS';
  headExitCode: number;
  headTestStats: PlaywrightTestStats;
  before: RedGreenPhaseArtifacts;
  after: RedGreenPhaseArtifacts;
  diffs: Array<Record<string, unknown>>;
}

export interface CalibrationManifestExample {
  id: string;
  file: string;
  mode?: ReviewMode;
  kind: 'anti-example' | 'boundary-anti-example' | 'positive-control' | string;
  expectedVerdict: 'PASS' | 'FAIL' | string;
  expectedRecommendHumanOpen?: boolean;
  mustRedRubricIds?: string[];
  mustRedMode?: string;
  suggestedExtensionRubricIds?: string[];
}

export interface CalibrationManifest {
  version?: string;
  examples: CalibrationManifestExample[];
}

export interface CalibrationSummary {
  totalExamples: number;
  allAntiExamples: {
    total: number;
    detected: number;
    missed: number;
    recall: number;
  };
  antiExamples: {
    total: number;
    detected: number;
    missed: number;
    recall: number;
  };
  boundaryAntiExamples: {
    total: number;
    detected: number;
    ownership: 'deterministic-sensor-primary';
  };
  unanchoredExtensionExamples: {
    total: number;
    detected: number;
    ids: string[];
  };
  positiveControls: {
    total: number;
    passed: number;
    falsePositives: number;
    missing: number;
    falsePositiveRate: number;
    present: boolean;
  };
  extensionRubricCoverage: {
    targeted: number;
    hit: number;
    rate: number;
    requiredTotal: number;
    requiredHit: number;
    requiredPassed: boolean;
    byRubricId: Record<string, { targeted: number; hit: number }>;
  };
  zeroFalsePositivePassed: boolean;
  requiredExtensionPassed: boolean;
  entries: Array<{
    id: string;
    kind: string;
    expectedVerdict: string;
    actualVerdict: string;
    missingResult: boolean;
    flagged: boolean;
    redRubricIds: string[];
    mustRedRubricIds: string[];
    mustRedMode: string;
    mustRedPassed: boolean;
    suggestedExtensionRubricIds: string[];
    hitExtensionRubricIds: string[];
    extensionRequired: boolean;
    extensionPassed: boolean;
    matchedExpectation: boolean;
  }>;
}

export const VALID_REVIEW_MODES: readonly ReviewMode[];
export const VALID_AUTHOR_FAMILIES: readonly AuthorFamily[];
export const DEFAULT_REASONING_EFFORT: 'high';
export const STANDARD_RUBRIC_IDS: readonly string[];

export function parseRepeatedArgs(argv: string[]): Record<string, unknown> & {
  positional: string[];
};

export function getSingleStringArg(
  args: Record<string, unknown>,
  name: string,
): string | null;

export function getBooleanFlag(
  args: Record<string, unknown>,
  name: string,
  defaultValue?: boolean,
): boolean;

export function assertAllowedArgs(
  args: Record<string, unknown>,
  allowedKeys: readonly string[],
  options?: { allowPositional?: boolean },
): void;

export function toPortablePath(targetPath: string, baseDir?: string): string;

export function asStringList(value: unknown): string[];

export function isMaskPixel(data: Uint8Array, offset: number): boolean;

export function validatePngBuffer(buffer: Buffer, label?: string): {
  width: number;
  height: number;
};

export function validateVideoBuffer(buffer: Buffer, ext?: string, label?: string): {
  bytes: number;
};

export function createPixelDiff(beforeBuffer: Buffer, afterBuffer: Buffer): {
  buffer: Buffer;
  width: number;
  height: number;
  changedPixels: number;
  maskedPixels: number;
  scoredPixels: number;
  changedRatio: number;
};

export function isForbiddenGlmModel(model: unknown): boolean;

export function isTrustedOpenAiEndpoint(endpoint: unknown): boolean;

export function redactCredentialsInText(text: unknown): string;

export function inferModelFamily(model: unknown): ReviewerFamily;

export function normalizeAuthorFamily(authorFamily: unknown): AuthorFamily | null;

export function assertCompliantEnvironment(
  env?: Record<string, string | undefined>,
  options?: { strictEndpoint?: boolean },
): void;

export function assertCompliantReviewerModel(
  input: ReviewerComplianceInput,
): ReviewerComplianceResult;

export function inspectCodexTranscript(
  stdoutText: unknown,
  stderrText?: unknown,
): CodexTranscriptInspection;

export function assertCompliantRuntimeTranscript(input: {
  stdoutText: unknown;
  stderrText?: unknown;
  requestedCompliance: ReviewerComplianceResult;
  gate?: boolean;
}): RuntimeTranscriptCheckResult;

export function sha256File(
  filePath: string,
  options?: { baseDir?: string },
): Promise<FileDigestReceipt>;

export function loadSensorContext(
  sensorJsonPath: string,
  options?: { baseDir?: string },
): Promise<SensorContextLoadResult>;

export function extractModelFromCodexJsonl(rawJsonl: unknown): string | null;

export function readRubric(
  rubricPath: string,
  options?: { allowCustomIds?: boolean },
): Promise<Rubric>;

export function assertStandardRubricAlignment(
  rubric: Rubric,
  schema: Record<string, unknown>,
): void;

export function appendRubricToPrompt(
  template: string,
  rubric: Rubric,
  mode: ReviewMode,
  options?: PromptOptions,
): string;

export function validateReviewAgainstSchema(
  payload: unknown,
  schema: Record<string, unknown>,
  options?: { allowMissingVerdict?: boolean; allowCustomIds?: boolean },
): Record<string, unknown>;

export function validateReviewDraft(
  draft: unknown,
  rubric: Rubric,
  mode: ReviewMode,
  options?: ValidateReviewOptions,
): ReviewDraft;

export function parsePlaywrightJsonReport(report: unknown): PlaywrightTestStats;

export function sanitizeTestStatsForReceipt(
  testStats: PlaywrightTestStats,
  archivedPathMap?: Map<string, string>,
): PlaywrightTestStats;

export function evaluateRedGreenContract(input: RedGreenContractInput): RedGreenReceipt;

export function assertSafeRepoRelativePath(
  repoRoot: string,
  relativePath: string,
  optionName?: string,
): string;

export function escapePlaywrightSpecFilter(relativePath: string): string;

export function summarizeCalibrationResults(
  manifest: CalibrationManifest,
  resultsById: Map<string, ReviewDraft>,
): CalibrationSummary;

export function listPngFiles(directory: string): Promise<string[]>;
