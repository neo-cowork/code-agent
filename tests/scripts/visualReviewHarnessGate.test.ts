import { Buffer } from 'node:buffer';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  CalibrationManifest,
  ReviewDraft,
  ReviewItem,
} from '../../scripts/visual-review/visual-review-core.mjs';
import {
  appendRubricToPrompt,
  assertAllowedArgs,
  assertCompliantEnvironment,
  assertCompliantReviewerModel,
  assertCompliantRuntimeTranscript,
  assertSafeRepoRelativePath,
  escapePlaywrightSpecFilter,
  evaluateRedGreenContract,
  sanitizeTestStatsForReceipt,
  getBooleanFlag,
  inferModelFamily,
  isForbiddenGlmModel,
  parsePlaywrightJsonReport,
  parseRepeatedArgs,
  readRubric,
  redactCredentialsInText,
  summarizeCalibrationResults,
  toPortablePath,
  validatePngBuffer,
  validateReviewAgainstSchema,
  validateReviewDraft,
  validateVideoBuffer,
} from '../../scripts/visual-review/visual-review-core.mjs';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const { PNG } = require('playwright-core/lib/utilsBundle');

const repoRoot = process.cwd();
const reviewScript = path.join(repoRoot, 'scripts/visual-review/review-images-with-codex.mjs');
const triptychScript = path.join(repoRoot, 'scripts/visual-review/generate-triptych.mjs');
const calibrationScript = path.join(repoRoot, 'scripts/visual-review/run-calibration-suite.mjs');
const rubricPath = path.join(repoRoot, 'scripts/visual-review/rubric.json');
const schemaPath = path.join(repoRoot, 'scripts/visual-review/vlm-review-output.schema.json');

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeSolidPng(width: number, height: number, rgba: [number, number, number, number]): Buffer {
  const png = new PNG({ width, height });
  for (let offset = 0; offset < png.data.length; offset += 4) {
    png.data[offset] = rgba[0];
    png.data[offset + 1] = rgba[1];
    png.data[offset + 2] = rgba[2];
    png.data[offset + 3] = rgba[3];
  }
  return PNG.sync.write(png);
}

function makeValidWebm(tag: string): Buffer {
  // Structural WebM container: EBML + Segment + Tracks + Cluster (bounded VINT) containing SimpleBlock (0xA3)
  const framePayload = Buffer.from(`vp8-keyframe-${tag}`);
  const simpleBlockSize = 0x80 | framePayload.byteLength;
  const clusterBody = Buffer.concat([
    Buffer.from([0xe7, 0x81, 0x00]),
    Buffer.from([0xa3, simpleBlockSize]),
    framePayload,
  ]);
  const clusterSizeVint = 0x80 | clusterBody.byteLength;
  return Buffer.concat([
    Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01]),
    Buffer.from([0x18, 0x53, 0x80, 0x67, 0x01, 0x00, 0x00, 0x00]),
    Buffer.from([0x16, 0x54, 0xae, 0x6b, 0x84, 0xae, 0x82, 0xd7, 0x81, 0x01]),
    Buffer.from([0x1f, 0x43, 0xb6, 0x75, clusterSizeVint]),
    clusterBody,
  ]);
}

function makeValidMp4(): Buffer {
  const box = (type: string, body: Buffer) => {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(8 + body.byteLength, 0);
    header.write(type, 4, 4, 'ascii');
    return Buffer.concat([header, body]);
  };
  const trak = box('trak', Buffer.from('tkhd-stub-data'));
  return Buffer.concat([
    box('ftyp', Buffer.from('isom\0\0\0\0isom')),
    box('moov', trak),
    box('mdat', Buffer.from('encoded-video-frame-bytes')),
  ]);
}

function sha256Hex(buffer: Buffer | string): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

async function runCli(
  scriptPath: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const result = await execFileAsync(process.execPath, [scriptPath, ...args], {
      cwd: options.cwd ?? repoRoot,
      env: { ...process.env, ...options.env },
    });
    return { code: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const err = error as { code?: number; stdout?: string; stderr?: string };
    return {
      code: typeof err.code === 'number' ? err.code : 1,
      stdout: err.stdout ?? '',
      stderr: err.stderr ?? '',
    };
  }
}

async function createFakeCodexBinary(
  dir: string,
  config: {
    responseByCall?: Array<ReviewDraft | Record<string, unknown>>;
    responseByImageSha256?: Record<string, ReviewDraft | Record<string, unknown>>;
    jsonlEvents?: Array<Record<string, unknown>>;
    stderrLines?: string[];
    captureDir?: string;
  },
): Promise<string> {
  const binPath = path.join(dir, 'fake-codex.mjs');
  const statePath = path.join(dir, 'fake-codex-state.json');
  await fs.writeFile(statePath, JSON.stringify({ callIndex: 0 }), 'utf8');
  const script = `#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const stdin = fs.readFileSync(0, 'utf8');
const statePath = ${JSON.stringify(statePath)};
const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
const idx = state.callIndex;
state.callIndex += 1;
fs.writeFileSync(statePath, JSON.stringify(state), 'utf8');

const captureDir = ${JSON.stringify(config.captureDir ?? null)};
if (captureDir) {
  fs.mkdirSync(captureDir, { recursive: true });
  fs.writeFileSync(
    path.join(captureDir, \`call-\${idx}.json\`),
    JSON.stringify({ args, stdin }, null, 2),
    'utf8',
  );
}

const outIdx = args.indexOf('--output-last-message');
if (outIdx === -1 || !args[outIdx + 1]) {
  console.error('Missing --output-last-message');
  process.exit(2);
}

const bySha = ${JSON.stringify(config.responseByImageSha256 ?? null)};
let response;
if (bySha) {
  const imgIdx = args.indexOf('--image');
  const imgPath = imgIdx !== -1 ? args[imgIdx + 1] : null;
  const imgSha = imgPath ? crypto.createHash('sha256').update(fs.readFileSync(imgPath)).digest('hex') : '';
  response = bySha[imgSha];
}
if (!response) {
  const responses = ${JSON.stringify(config.responseByCall ?? [])};
  response = responses[idx] ?? responses[responses.length - 1];
}
fs.writeFileSync(args[outIdx + 1], JSON.stringify(response, null, 2), 'utf8');

for (const line of ${JSON.stringify(config.stderrLines ?? [])}) {
  console.error(line);
}
for (const ev of ${JSON.stringify(config.jsonlEvents ?? [{ type: 'session_meta', model: 'gpt-5.4' }, { type: 'turn.completed', status: 'ok' }])}) {
  console.log(JSON.stringify(ev));
}
`;
  await fs.writeFile(binPath, script, 'utf8');
  await fs.chmod(binPath, 0o755);
  return binPath;
}

function build15ItemPayload(overrides: {
  draftOnly?: boolean;
  mode?: 'single' | 'triptych' | 'sequence';
  redIds?: string[];
  verdict?: 'PASS' | 'REJECT';
  omitVerdict?: boolean;
} = {}): ReviewDraft {
  const redSet = new Set(overrides.redIds ?? []);
  const items: ReviewItem[] = Array.from({ length: 15 }, (_, index) => {
    const id = `VR-${String(index + 1).padStart(2, '0')}`;
    const isRed = redSet.has(id);
    const status: ReviewItem['status'] = isRed ? 'RED' : (id === 'VR-13' ? 'PASS' : 'NA');
    return {
      rubricId: id,
      status,
      reason: isRed ? `检测到 ${id} 可见异常。` : `${id} 无可见异常。`,
      region: isRed ? '输入框上方状态条 / 中央浮层' : '全页',
    };
  });
  const hasRed = redSet.size > 0;
  const payload: ReviewDraft = {
    draftOnly: overrides.draftOnly ?? false,
    mode: overrides.mode ?? 'single',
    recommendHumanOpen: hasRed,
    summary: hasRed ? `发现 ${redSet.size} 项可见缺陷。` : '界面状态正常，未见缺陷。',
    items,
  };
  if (!overrides.omitVerdict) {
    payload.verdict = overrides.verdict ?? (hasRed ? 'REJECT' : 'PASS');
  }
  return payload;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('VLM reviewer model, env, transcript & schema compliance', () => {
  it('hard-rejects GLM/Zhipu/BigModel models, endpoints, and wrapped env vars', () => {
    for (const model of [
      'glm-4.5v',
      'glm-5',
      'GLM-4V-Plus',
      'zhipu/glm-4',
      'bigmodel-vision',
      'chatglm3-6b',
      'openai/glm-5-wrapper',
      'cogvlm2-llama3',
    ]) {
      expect(isForbiddenGlmModel(model)).toBe(true);
      expect(() => assertCompliantReviewerModel({ model, authorFamily: 'google' }))
        .toThrow(/GLM\/Zhipu\/BigModel/i);
    }

    expect(() => assertCompliantEnvironment({
      OPENAI_BASE_URL: 'https://open.bigmodel.cn/api/paas/v4',
    }, { strictEndpoint: true })).toThrow(/Forbidden GLM\/Zhipu\/BigModel/);

    expect(() => assertCompliantEnvironment({
      OPENAI_BASE_URL: 'https://proxy.example.com/v1',
    }, { strictEndpoint: true })).toThrow(/Untrusted custom reviewer endpoint/);

    expect(() => assertCompliantEnvironment({
      OPENAI_ENDPOINT: 'https://evil-wrapper.example.com/v1',
    }, { strictEndpoint: true })).toThrow(/Untrusted custom reviewer endpoint/);

    expect(() => assertCompliantEnvironment({
      OPENAI_API_BASE: 'https://evil-wrapper.example.com/v1',
    }, { strictEndpoint: true })).toThrow(/Untrusted custom reviewer endpoint/);

    // Local forwarding proxy (e.g. neo-worker 127.0.0.1:7897) MUST remain allowed while GLM proxy is blocked
    expect(() => assertCompliantEnvironment({
      HTTPS_PROXY: 'http://127.0.0.1:7897',
      HTTP_PROXY: 'http://127.0.0.1:7897',
      ALL_PROXY: 'socks5://127.0.0.1:7897',
    }, { strictEndpoint: true })).not.toThrow();

    expect(() => assertCompliantEnvironment({
      HTTPS_PROXY: 'https://open.bigmodel.cn:443',
    }, { strictEndpoint: true })).toThrow(/Forbidden GLM\/Zhipu\/BigModel/);

    // Error messages MUST NOT echo credentials, userinfo, or query strings from rejected env URLs
    let redactedError = '';
    try {
      assertCompliantEnvironment({
        OPENAI_BASE_URL: 'https://demo:SUPER_SECRET_TOKEN@example.invalid/v1?key=SECRET_QUERY',
      }, { strictEndpoint: true });
    } catch (err) {
      redactedError = err instanceof Error ? err.message : String(err);
    }
    expect(redactedError).toContain('OPENAI_BASE_URL');
    expect(redactedError).toContain('https://example.invalid');
    expect(redactedError).not.toContain('SUPER_SECRET_TOKEN');
    expect(redactedError).not.toContain('SECRET_QUERY');
    expect(redactedError).not.toContain('demo:');

    expect(() => assertCompliantEnvironment({
      OPENAI_BASE_URL: 'https://api.openai.com/v1',
    }, { strictEndpoint: true })).not.toThrow();
  });

  it('infers model families, requires explicit model in strict mode, and rejects same-family or transcript conflicts', () => {
    expect(inferModelFamily('gpt-5.4')).toBe('openai');
    expect(inferModelFamily('gpt-6.3-astra')).toBe('openai');
    expect(inferModelFamily('o3-pro')).toBe('openai');
    expect(inferModelFamily('claude-sonnet-4-5')).toBe('anthropic');
    expect(inferModelFamily('google/gemini-2.5-pro')).toBe('google');

    expect(() => assertCompliantReviewerModel({ model: null, authorFamily: 'google', gate: true }))
      .toThrow(/Explicit --model is required/);
    expect(() => assertCompliantReviewerModel({ model: 'gpt-5.4', authorFamily: 'openai' }))
      .toThrow(/Cross-family independence violation/);
    expect(() => assertCompliantReviewerModel({ model: 'mystery-vlm-1', authorFamily: 'google' }))
      .toThrow(/Unrecognized reviewer model family/);

    const compliance = assertCompliantReviewerModel({ model: 'gpt-5.4', authorFamily: 'google', gate: true });
    expect(compliance).toMatchObject({ model: 'gpt-5.4', reviewerFamily: 'openai', authorFamily: 'google' });

    // Transcript missing any model event fails closed when no explicit model was pinned
    expect(() => assertCompliantRuntimeTranscript({
      stdoutText: JSON.stringify({ type: 'turn.completed' }),
      requestedCompliance: {
        model: 'codex-default',
        explicitModel: null,
        reviewerFamily: 'openai',
        authorFamily: 'google',
      },
      gate: true,
    })).toThrow(/Unable to verify runtime reviewer model/);

    // Explicit CLI-pinned --model succeeds with real codex exec --json (no model field in thread.started)
    expect(assertCompliantRuntimeTranscript({
      stdoutText: [
        JSON.stringify({ type: 'thread.started', thread_id: 't-1' }),
        JSON.stringify({ type: 'turn.completed' }),
      ].join('\n'),
      requestedCompliance: compliance,
      gate: true,
    })).toMatchObject({
      resolvedModel: 'gpt-5.4',
      resolvedFamily: 'openai',
      verificationSource: 'cli-pinned-model',
    });

    // Multi-family conflict across JSONL events fails closed (neither matches authorFamily='google')
    expect(() => assertCompliantRuntimeTranscript({
      stdoutText: [
        JSON.stringify({ type: 'session_meta', model: 'gpt-5.4' }),
        JSON.stringify({ type: 'turn.started', model: 'claude-sonnet-4-5' }),
      ].join('\n'),
      requestedCompliance: compliance,
      gate: true,
    })).toThrow(/Conflicting reviewer model families/);

    // Disguised endpoint inside JSONL/stderr fails closed AND redacts credentials/tokens
    let transcriptErr = '';
    try {
      assertCompliantRuntimeTranscript({
        stdoutText: JSON.stringify({
          type: 'session_meta',
          model: 'gpt-5.4',
          base_url: 'https://user:TOP_SECRET_PASS@open.bigmodel.cn/v4?token=SECRET_TOK',
        }),
        stderrText: 'base_url: https://u2:PASS2@zhipu.cn/api?api_key=K2',
        requestedCompliance: compliance,
        gate: true,
      });
    } catch (err) {
      transcriptErr = err instanceof Error ? err.message : String(err);
    }
    expect(transcriptErr).toMatch(/Forbidden GLM\/Zhipu\/BigModel/);
    expect(transcriptErr).toContain('https://open.bigmodel.cn');
    expect(transcriptErr).not.toContain('TOP_SECRET_PASS');
    expect(transcriptErr).not.toContain('SECRET_TOK');
    expect(transcriptErr).not.toContain('PASS2');
    expect(transcriptErr).not.toContain('K2');
    expect(transcriptErr).not.toContain('user:');

    expect(
      redactCredentialsInText(
        'Authorization: Bearer\\tsk-secret-123 Bearer\\\\tSECOND_SECRET https://TOKEN_ONLY@host.test/v1?client_secret=xyz https://:EMPTY_USER_PASS@host2.test/v2?access-token=abc sk-bare-key-9999',
      ),
    ).toBe(
      'Authorization: Bearer\\t<redacted> Bearer\\\\t<redacted> https://<redacted>@host.test/v1?<redacted> https://<redacted>@host2.test/v2?<redacted> <redacted>',
    );

    expect(
      redactCredentialsInText(
        'https://host.test/v1?a=1\\nsk-SECRET123\\nBearer SECRET_AFTER_ESCAPED_NL',
      ),
    ).toBe('https://host.test/v1?<redacted>\\n<redacted>\\nBearer <redacted>');

    // Bare trusted OpenAI hostname (no scheme) in runtime transcript remains accepted
    expect(assertCompliantRuntimeTranscript({
      stdoutText: JSON.stringify({ type: 'session_meta', model: 'gpt-5.4', host: 'api.openai.com' }),
      requestedCompliance: compliance,
      gate: true,
    })).toMatchObject({
      resolvedModel: 'gpt-5.4',
      endpoints: ['api.openai.com'],
    });

    // Credential-bearing URL, embedded sk-, or multi-slash --model rejected with constant error (zero raw echo)
    for (const badModel of [
      'sk-leak-999999',
      'sk-glm-123456',
      'gpt-5.4/sk-CANARY123',
      'https://user:PASS@host.example/gpt-5.4?client_secret=MY_SECRET',
      'openai/../gpt-5.4',
    ]) {
      let modelErr = '';
      try {
        assertCompliantReviewerModel({ model: badModel, authorFamily: 'google', gate: true });
      } catch (err) {
        modelErr = err instanceof Error ? err.message : String(err);
      }
      expect(modelErr).toContain('Invalid reviewer --model format');
      expect(modelErr).not.toContain('sk-leak-999999');
      expect(modelErr).not.toContain('CANARY123');
      expect(modelErr).not.toContain('MY_SECRET');
      expect(modelErr).not.toContain('user:PASS');
      expect(inferModelFamily(badModel)).toBe('unknown');
    }

    // Bare sk-... string in endpoint must redact to <redacted> rather than echoing raw secret
    let bareSecretErr = '';
    try {
      assertCompliantEnvironment({ OPENAI_BASE_URL: 'sk-proj-secret-abcdef123' }, { strictEndpoint: true });
    } catch (err) {
      bareSecretErr = err instanceof Error ? err.message : String(err);
    }
    expect(bareSecretErr).toContain('OPENAI_BASE_URL');
    expect(bareSecretErr).toContain('<redacted>');
    expect(bareSecretErr).not.toContain('sk-proj-secret');

    // model_slug in JSONL & JSON line in stderr both caught
    expect(() => assertCompliantRuntimeTranscript({
      stdoutText: JSON.stringify({ type: 'turn.started', model_slug: 'glm-4v' }),
      requestedCompliance: compliance,
      gate: true,
    })).toThrow(/Forbidden GLM\/Zhipu\/BigModel/);

    expect(() => assertCompliantRuntimeTranscript({
      stdoutText: JSON.stringify({ type: 'turn.completed' }),
      stderrText: JSON.stringify({ model: 'glm-5' }),
      requestedCompliance: compliance,
      gate: true,
    })).toThrow(/Forbidden GLM\/Zhipu\/BigModel/);
  });

  it('enforces full local JSON Schema constraints (summary, additionalProperties, lengths, draftOnly)', async () => {
    const [rubric, schemaRaw] = await Promise.all([
      readRubric(rubricPath),
      fs.readFile(schemaPath, 'utf8'),
    ]);
    const schema = JSON.parse(schemaRaw);
    const valid = build15ItemPayload({ redIds: ['VR-14', 'VR-15'], draftOnly: false });

    expect(() => validateReviewAgainstSchema(valid, schema)).not.toThrow();
    expect(validateReviewDraft(valid, rubric, 'single', { expectedDraftOnly: false, requireVerdict: true })).toBe(valid);

    // Missing summary
    const noSummary = { ...valid, summary: '' };
    expect(() => validateReviewAgainstSchema(noSummary, schema)).toThrow(/summary/);

    // Extra top-level property
    const extraProp = { ...valid, sneaky: true };
    expect(() => validateReviewAgainstSchema(extraProp, schema)).toThrow(/unexpected top-level property/);

    // Reason > 240 chars
    const longReason = {
      ...valid,
      items: valid.items.map((item, i) => (i === 0 ? { ...item, reason: 'x'.repeat(241) } : item)),
    };
    expect(() => validateReviewAgainstSchema(longReason, schema)).toThrow(/exceeds maxLength 240/);

    // Default validateReviewDraft without options preserves baseline expectedDraftOnly=true
    expect(() => validateReviewDraft(valid, rubric, 'single')).toThrow(/draftOnly must be true/);

    // draftOnly mismatch in --gate mode
    expect(() => validateReviewDraft({ ...valid, draftOnly: true }, rubric, 'single', {
      expectedDraftOnly: false,
      requireVerdict: true,
    })).toThrow(/draftOnly must be false/);

    // Duplicate rubricId (15x VR-01) rejected by schema validator
    const duplicateIds = {
      ...valid,
      items: Array.from({ length: 15 }, () => ({
        rubricId: 'VR-01',
        status: 'PASS',
        reason: 'ok',
        region: '全页',
      })),
    };
    expect(() => validateReviewAgainstSchema(duplicateIds, schema)).toThrow(/duplicate rubricId/);

    // Custom schema+payload substituting VR-99 for VR-15 rejected by default (and string "false" cannot bypass)
    const vr99Schema = structuredClone(schema);
    vr99Schema.properties.items.items.properties.rubricId.enum[14] = 'VR-99';
    const vr99Payload = {
      ...valid,
      items: valid.items.map((item, i) => (i === 14 ? { ...item, rubricId: 'VR-99' } : item)),
    };
    expect(() => validateReviewAgainstSchema(vr99Payload, vr99Schema)).toThrow(/standard VR-01\.\.VR-15/);
    expect(() => validateReviewAgainstSchema(
      vr99Payload,
      vr99Schema,
      { allowCustomIds: 'false' as unknown as boolean },
    )).toThrow(/standard VR-01\.\.VR-15/);

    // Legacy non-gate draft omitting verdict remains valid
    const legacyDraft = build15ItemPayload({ draftOnly: true, redIds: ['VR-14'], omitVerdict: true });
    expect(() => validateReviewAgainstSchema(legacyDraft, schema, { allowMissingVerdict: true })).not.toThrow();
    expect(validateReviewDraft(legacyDraft, rubric, 'single', { expectedDraftOnly: true, requireVerdict: false }))
      .toBe(legacyDraft);
  });
});

describe('review-images-with-codex.mjs CLI gate, sequence, compliance & failure injections', () => {
  it('blocks with non-zero exit in --gate mode on RED, pins reasoning_effort=high, and hashes images', async () => {
    const dir = await makeTempDir('vlm-gate-red-');
    const imgPath = path.join(dir, 'shot.png');
    const imgBuf = makeSolidPng(4, 4, [10, 20, 30, 255]);
    await fs.writeFile(imgPath, imgBuf);

    const captureDir = path.join(dir, 'capture');
    const fakeBin = await createFakeCodexBinary(dir, {
      responseByCall: [build15ItemPayload({ draftOnly: false, redIds: ['VR-14'] })],
      jsonlEvents: [{ type: 'session_meta', model: 'gpt-5.4' }, { type: 'turn.completed' }],
      captureDir,
    });
    const outPath = path.join(dir, 'review.json');

    const res = await runCli(reviewScript, [
      '--mode', 'single',
      '--image', imgPath,
      '--out', outPath,
      '--model', 'gpt-5.4',
      '--author-family', 'google',
      '--gate',
      '--binary', fakeBin,
    ]);

    expect(res.code).toBe(1);
    expect(res.stderr).toContain('[VLM-GATE] REJECT');
    expect(res.stderr).toContain('VR-14');

    const saved = JSON.parse(await fs.readFile(outPath, 'utf8'));
    expect(saved.draftOnly).toBe(false);
    expect(saved.verdict).toBe('REJECT');
    expect(saved.audit).toMatchObject({
      gateMode: true,
      model: 'gpt-5.4',
      reviewerFamily: 'openai',
      authorFamily: 'google',
      reasoningEffort: 'high',
      rubricItemCount: 15,
    });
    expect(saved.audit.images[0].sha256).toBe(sha256Hex(imgBuf));
    expect(saved.audit.images[0].path).toBe('shot.png');
    expect(saved.audit.images[0].path).not.toContain(os.tmpdir());

    const captured = JSON.parse(await fs.readFile(path.join(captureDir, 'call-0.json'), 'utf8'));
    expect(captured.args).toContain('-c');
    expect(captured.args).toContain('model_reasoning_effort="high"');
  });

  it('rejects --gate without --author-family, invalid boolean flags, and unknown CLI options', async () => {
    const dir = await makeTempDir('vlm-gate-flags-');
    const imgPath = path.join(dir, 'shot.png');
    await fs.writeFile(imgPath, makeSolidPng(2, 2, [0, 0, 0, 255]));

    const missingAuthor = await runCli(reviewScript, [
      '--mode', 'single',
      '--image', imgPath,
      '--out', path.join(dir, 'no-author.json'),
      '--model', 'gpt-5.4',
      '--gate',
    ]);
    expect(missingAuthor.code).toBe(1);
    expect(missingAuthor.stderr).toContain('--author-family');

    const badBool = await runCli(reviewScript, [
      '--mode', 'single',
      '--image', imgPath,
      '--out', path.join(dir, 'bad-bool.json'),
      '--model', 'gpt-5.4',
      '--author-family', 'google',
      '--gate', 'bogus',
    ]);
    expect(badBool.code).toBe(1);
    expect(badBool.stderr).toContain('Invalid boolean value for --gate');

    const unknownOpt = await runCli(reviewScript, [
      '--mode', 'single',
      '--image', imgPath,
      '--out', path.join(dir, 'unknown.json'),
      '--not-a-real-flag',
    ]);
    expect(unknownOpt.code).toBe(1);
    expect(unknownOpt.stderr).toContain('Unknown option: --not-a-real-flag');

    expect(getBooleanFlag(parseRepeatedArgs(['--gate=true']), 'gate')).toBe(true);
    expect(getBooleanFlag(parseRepeatedArgs(['--gate=false']), 'gate')).toBe(false);
    expect(() => assertAllowedArgs(parseRepeatedArgs(['--bogus']), ['gate'])).toThrow(/Unknown option/);
    expect(toPortablePath(path.join(repoRoot, 'scripts/visual-review/rubric.json'), repoRoot))
      .toBe('scripts/visual-review/rubric.json');
    expect(toPortablePath('/Users/example/secret/shot.png', repoRoot)).toBe('shot.png');
  });

  it('rejects --gate when model returns draftOnly:true, reasoning_effort override, duplicate scalar args, or untrusted OPENAI_BASE_URL', async () => {
    const dir = await makeTempDir('vlm-gate-hardening-');
    const imgPath = path.join(dir, 'shot.png');
    await fs.writeFile(imgPath, makeSolidPng(3, 3, [5, 5, 5, 255]));

    // 1. Duplicate --author-family cannot bypass cross-family check
    const dupAuthor = await runCli(reviewScript, [
      '--mode', 'single',
      '--image', imgPath,
      '--out', path.join(dir, 'dup.json'),
      '--model', 'gpt-5.4',
      '--author-family', 'google',
      '--author-family', 'openai',
      '--gate',
    ]);
    expect(dupAuthor.code).toBe(1);
    expect(dupAuthor.stderr).toContain('Duplicate scalar option --author-family');

    // 2. --gate forbids overriding model_reasoning_effort away from high
    const badEffort = await runCli(reviewScript, [
      '--mode', 'single',
      '--image', imgPath,
      '--out', path.join(dir, 'effort.json'),
      '--model', 'gpt-5.4',
      '--author-family', 'google',
      '--reasoning-effort', 'xhigh',
      '--gate',
    ]);
    expect(badEffort.code).toBe(1);
    expect(badEffort.stderr).toContain('pins model_reasoning_effort="high"');

    // 3. OPENAI_BASE_URL pointing to BigModel/GLM rejected
    const glmEnv = await runCli(reviewScript, [
      '--mode', 'single',
      '--image', imgPath,
      '--out', path.join(dir, 'glm-env.json'),
      '--model', 'gpt-5.4',
      '--author-family', 'google',
      '--gate',
    ], { env: { OPENAI_BASE_URL: 'https://open.bigmodel.cn/api/paas/v4' } });
    expect(glmEnv.code).toBe(1);
    expect(glmEnv.stderr).toMatch(/GLM\/Zhipu\/BigModel/i);

    // 4. --gate rejects model returning draftOnly: true (does NOT silently overwrite)
    const badDraftBin = await createFakeCodexBinary(dir, {
      responseByCall: [build15ItemPayload({ draftOnly: true, redIds: [] })],
      jsonlEvents: [{ type: 'session_meta', model: 'gpt-5.4' }],
    });
    const wrongDraftRes = await runCli(reviewScript, [
      '--mode', 'single',
      '--image', imgPath,
      '--out', path.join(dir, 'wrong-draft.json'),
      '--model', 'gpt-5.4',
      '--author-family', 'google',
      '--gate',
      '--binary', badDraftBin,
    ]);
    expect(wrongDraftRes.code).toBe(1);
    expect(wrongDraftRes.stderr).toContain('draftOnly must be false');

    // 5. Omitting CLI --model under --gate fails closed even when CODEX_MODEL env var is set
    const noModelRes = await runCli(reviewScript, [
      '--mode', 'single',
      '--image', imgPath,
      '--out', path.join(dir, 'no-model.json'),
      '--author-family', 'google',
      '--gate',
    ], { env: { CODEX_MODEL: 'gpt-5.4' } });
    expect(noModelRes.code).toBe(1);
    expect(noModelRes.stderr).toContain('Explicit CLI --model is required');

    // 5b. Custom rubric with 15 duplicate VR-01 items rejected under --gate
    const dupRubricPath = path.join(dir, 'dup-rubric.json');
    await fs.writeFile(
      dupRubricPath,
      JSON.stringify({
        version: 'dup',
        items: Array.from({ length: 15 }, () => ({
          id: 'VR-01',
          name: 'dup',
          criterion: 'dup',
        })),
      }),
      'utf8',
    );
    const dupRubricRes = await runCli(reviewScript, [
      '--mode', 'single',
      '--image', imgPath,
      '--out', path.join(dir, 'dup-rubric-out.json'),
      '--rubric', dupRubricPath,
      '--model', 'gpt-5.4',
      '--author-family', 'google',
      '--gate',
    ]);
    expect(dupRubricRes.code).toBe(1);
    expect(dupRubricRes.stderr).toContain('duplicate item ID');

    // 6. Disguised GLM model reported inside runtime JSONL fails closed even when --model was gpt-5.4
    const disguisedDir = path.join(dir, 'disguised-bin');
    await fs.mkdir(disguisedDir, { recursive: true });
    const disguisedBin = await createFakeCodexBinary(disguisedDir, {
      responseByCall: [build15ItemPayload({ draftOnly: false, redIds: [] })],
      jsonlEvents: [
        { type: 'thread.started', thread_id: 't-1' },
        { type: 'turn.started', model: 'bigmodel-glm-5' },
      ],
    });
    const disguisedRes = await runCli(reviewScript, [
      '--mode', 'single',
      '--image', imgPath,
      '--out', path.join(dir, 'disguised.json'),
      '--model', 'gpt-5.4',
      '--author-family', 'google',
      '--gate',
      '--binary', disguisedBin,
    ]);
    expect(disguisedRes.code).toBe(1);
    expect(disguisedRes.stderr).toMatch(/GLM\/Zhipu\/BigModel/i);
  });

  it('keeps legacy non-gate draft mode compatible (verdict omitted) while rejecting bad --frame-label and duplicate --sensor-json', async () => {
    const dir = await makeTempDir('vlm-draft-compat-');
    const f1 = path.join(dir, 'f1.png');
    const f2 = path.join(dir, 'f2.png');
    const b1 = makeSolidPng(3, 3, [1, 2, 3, 255]);
    const b2 = makeSolidPng(3, 3, [4, 5, 6, 255]);
    await Promise.all([fs.writeFile(f1, b1), fs.writeFile(f2, b2)]);

    const sensor1 = path.join(dir, 's1.json');
    const sensor2 = path.join(dir, 's2.json');
    await fs.writeFile(sensor1, '{"consoleErrors":1}', 'utf8');
    await fs.writeFile(sensor2, '{"consoleErrors":2}', 'utf8');

    // Mismatched --frame-label count fails explicitly
    const badLabels = await runCli(reviewScript, [
      '--mode', 'sequence',
      '--image', f1,
      '--image', f2,
      '--frame-label', 'only-one',
      '--out', path.join(dir, 'bad-label.json'),
    ]);
    expect(badLabels.code).toBe(1);
    expect(badLabels.stderr).toContain('--frame-label count (1) must match --image count (2)');

    // Duplicate --sensor-json fails explicitly
    const dupSensor = await runCli(reviewScript, [
      '--mode', 'sequence',
      '--image', f1,
      '--image', f2,
      '--sensor-json', sensor1,
      '--sensor-json', sensor2,
      '--out', path.join(dir, 'dup-sensor.json'),
    ]);
    expect(dupSensor.code).toBe(1);
    expect(dupSensor.stderr).toContain('Duplicate scalar option --sensor-json');

    // Legacy draft without verdict succeeds in non-gate mode and derives verdict
    const legacyBin = await createFakeCodexBinary(dir, {
      responseByCall: [build15ItemPayload({ draftOnly: true, mode: 'sequence', redIds: ['VR-14'], omitVerdict: true })],
      jsonlEvents: [{ type: 'session_meta', model: 'gpt-5.4' }],
    });
    const outPath = path.join(dir, 'legacy-draft.json');
    const okRes = await runCli(reviewScript, [
      '--mode', 'sequence',
      '--image', f1,
      '--image', f2,
      '--frame-label', 'before',
      '--frame-label', 'after',
      '--sensor-json', sensor1,
      '--model', 'gpt-5.4',
      '--author-family', 'google',
      '--binary', legacyBin,
      '--out', outPath,
    ]);
    expect(okRes.code).toBe(0);
    const saved = JSON.parse(await fs.readFile(outPath, 'utf8'));
    expect(saved.draftOnly).toBe(true);
    expect(saved.verdict).toBe('REJECT');
    expect(saved.audit.sensorContext.sha256).toBe(sha256Hex('{"consoleErrors":1}'));

    const rubric = await readRubric(rubricPath);
    const directPrompt = appendRubricToPrompt('基础提示。', rubric, 'sequence', {
      gate: true,
      sensorSummary: '{"consoleErrors":1}',
      frameLabels: ['前', '后'],
    });
    expect(directPrompt).toContain('前 → 后');
    expect(directPrompt).toContain('draftOnly 必须为 false');
  });
});

describe('generate-triptych.mjs --mode red-green hardened contract & security proofs', () => {
  async function createMiniGitRepo(
    dir: string,
    options: { specName?: string; binaryFixture?: Buffer; configSource?: string; specSource?: string } = {},
  ): Promise<{
    repoDir: string;
    baseSha: string;
    headSha: string;
    specRel: string;
  }> {
    const repoDir = path.join(dir, 'repo');
    const specRel = options.specName ?? 'tests/e2e/widget+fix[1].spec.ts';
    await fs.mkdir(path.join(repoDir, 'src'), { recursive: true });
    await fs.mkdir(path.join(repoDir, 'tests/e2e'), { recursive: true });

    const git = async (args: string[]) => execFileAsync('git', args, {
      cwd: repoDir,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.com',
      },
    });

    await git(['init', '-q']);
    await fs.writeFile(path.join(repoDir, 'src/widget.ts'), 'export const fixed = false;\n', 'utf8');
    await fs.writeFile(
      path.join(repoDir, 'tests/e2e/playwright.e2e.config.ts'),
      options.configSource ?? 'export default { use: { video: "retain-on-failure" } };\n',
      'utf8',
    );
    await git(['add', '.']);
    await git(['commit', '-q', '-m', 'base: broken widget']);
    const baseSha = (await git(['rev-parse', 'HEAD'])).stdout.trim();

    await fs.writeFile(path.join(repoDir, 'src/widget.ts'), 'export const fixed = true;\n', 'utf8');
    await fs.writeFile(path.join(repoDir, specRel), options.specSource ?? '// regression spec added in head\n', 'utf8');
    if (options.binaryFixture) {
      await fs.writeFile(path.join(repoDir, 'tests/e2e/fixture.bin'), options.binaryFixture);
    }
    await git(['add', '.']);
    await git(['commit', '-q', '-m', 'head: fix widget + regression spec']);
    const headSha = (await git(['rev-parse', 'HEAD'])).stdout.trim();

    return { repoDir, baseSha, headSha, specRel };
  }

  async function createFakePlaywrightBinary(
    dir: string,
    mode:
      | 'red-then-green'
      | 'base-unexpected-pass'
      | 'head-unexpected-fail'
      | 'missing-head-video'
      | 'fake-12byte-webm'
      | 'missing-head-png'
      | 'corrupt-png'
      | 'base-infra-crash'
      | 'base-page-crash'
      | 'base-click-with-expect-snippet'
      | 'base-webkit-project-mismatch'
      | 'base-timeout'
      | 'head-skip-escape'
      | 'head-empty-results'
      | 'multi-test-attachment-pairing'
      | 'snapshot-assertion-mixed-pngs',
    expectedBinaryFixtureSha?: string,
  ): Promise<string> {
    const binPath = path.join(dir, `fake-pw-${mode}.mjs`);
    const beforePngB64 = makeSolidPng(4, 4, [200, 30, 30, 255]).toString('base64');
    const afterPngB64 = makeSolidPng(4, 4, [30, 200, 30, 255]).toString('base64');
    const beforeWebmB64 = makeValidWebm('before-video-stream').toString('base64');
    const afterWebmB64 = makeValidWebm('after-video-stream').toString('base64');
    const fake12ByteWebmB64 = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0]).toString('base64');
    const badgePngB64 = makeSolidPng(2, 2, [30, 60, 220, 255]).toString('base64');
    const script = `#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const outIdx = args.indexOf('--output');
const outDir = outIdx !== -1 ? args[outIdx + 1] : process.env.RED_GREEN_ARTIFACT_DIR;
const cfgIdx = args.indexOf('--config');
const cfgPath = cfgIdx !== -1 ? args[cfgIdx + 1] : '';
const projArg = args.find((a) => a.startsWith('--project='));
const requestedProject = projArg ? projArg.slice('--project='.length) : '';
const phase = process.env.RED_GREEN_PHASE;
const specRel = process.env.RED_GREEN_SPEC;
const reportPath = process.env.PLAYWRIGHT_JSON_OUTPUT_NAME;
const widgetSrc = fs.readFileSync(path.join(process.cwd(), 'src/widget.ts'), 'utf8');

if (!fs.existsSync(path.join(process.cwd(), specRel))) {
  console.error('Regression spec missing in worktree');
  process.exit(99);
}

// Load real wrapper config in Node (just as Playwright's config loader does)
const wrapperAbs = path.join(process.cwd(), cfgPath);
if (!fs.existsSync(wrapperAbs) || !fs.readFileSync(wrapperAbs, 'utf8').includes("video: 'on'")) {
  console.error('Expected red-green wrapper config with video: on');
  process.exit(98);
}
const origCfg = fs.readFileSync(path.join(process.cwd(), 'tests/e2e/playwright.e2e.config.ts'), 'utf8');
if (!origCfg.includes('retain-on-failure') && !origCfg.includes('browserName')) {
  console.error('Original playwright.e2e.config.ts was mutated');
  process.exit(97);
}
const loadedConfig = (await import(pathToFileURL(wrapperAbs).href)).default;
const configProjects = Array.isArray(loadedConfig?.projects) ? loadedConfig.projects : [];
if (!requestedProject) {
  console.error('Missing --project=<name> in Playwright args: ' + args.join(' '));
  process.exit(96);
}
const matchedProjects = configProjects.filter((p) => p.name === requestedProject);
if (matchedProjects.length === 0) {
  console.error('Project(s) "' + requestedProject + '" not found. Available projects: ' + configProjects.map((p) => '"' + p.name + '"').join(', '));
  process.exit(1);
}
const specSourceText = fs.readFileSync(path.join(process.cwd(), specRel), 'utf8');
const hasFileUseWebkit = specSourceText.includes('test.use({ browserName: "webkit" })');
const hasExtendNonOptionWebkit = specSourceText.includes('base.extend({ browserName: "webkit" })');
const hasExtendCustomBrowserFn = specSourceText.includes('base.extend({ browser: async');
const hasRootEmptyFixtures = specSourceText.includes('// rootTestType-empty-fixtures');
if (process.env.PLAYWRIGHT_JSON_OUTPUT_FILE !== reportPath) {
  console.error('PLAYWRIGHT_JSON_OUTPUT_FILE was not set to reportPath');
  process.exit(94);
}
const specFilterArg = args[4];
if (!new RegExp(specFilterArg).test(path.join(process.cwd(), specRel))) {
  console.error('Escaped spec filter did not match spec path: ' + specFilterArg);
  process.exit(96);
}

const expectedBinSha = ${JSON.stringify(expectedBinaryFixtureSha ?? null)};
if (expectedBinSha) {
  const actualSha = crypto.createHash('sha256')
    .update(fs.readFileSync(path.join(process.cwd(), 'tests/e2e/fixture.bin')))
    .digest('hex');
  if (actualSha !== expectedBinSha) {
    console.error('Binary fixture corrupted during copy');
    process.exit(95);
  }
}

fs.mkdirSync(outDir, { recursive: true });
const mode = ${JSON.stringify(mode)};
const isFixed = widgetSrc.includes('fixed = true');

const writePng = (buf, name = 'state.png') => {
  const dest = path.join(outDir, name);
  fs.writeFileSync(dest, buf);
  return dest;
};
const writeWebm = (buf) => {
  const dest = path.join(outDir, 'recording.webm');
  fs.writeFileSync(dest, buf);
  return dest;
};

let pngPath = '';
let alwaysGreenPngPath = '';
if (mode === 'corrupt-png' && phase === 'after') {
  pngPath = writePng(Buffer.from('not-a-valid-png-at-all'));
  writeWebm(Buffer.from(${JSON.stringify(afterWebmB64)}, 'base64'));
} else if (mode === 'missing-head-png' && phase === 'after') {
  writeWebm(Buffer.from(${JSON.stringify(afterWebmB64)}, 'base64'));
} else if (mode === 'missing-head-video' && phase === 'after') {
  pngPath = writePng(Buffer.from(${JSON.stringify(afterPngB64)}, 'base64'));
} else if (mode === 'fake-12byte-webm' && phase === 'after') {
  pngPath = writePng(Buffer.from(${JSON.stringify(afterPngB64)}, 'base64'));
  writeWebm(Buffer.from(${JSON.stringify(fake12ByteWebmB64)}, 'base64'));
} else if (mode === 'multi-test-attachment-pairing') {
  alwaysGreenPngPath = writePng(Buffer.from(${JSON.stringify(beforePngB64)}, 'base64'), 'always-green-finished-1.png');
  pngPath = writePng(
    Buffer.from(phase === 'before' ? ${JSON.stringify(beforePngB64)} : ${JSON.stringify(afterPngB64)}, 'base64'),
    phase === 'before' ? 'test-failed-1.png' : 'test-finished-2.png',
  );
  writeWebm(Buffer.from(phase === 'before' ? ${JSON.stringify(beforeWebmB64)} : ${JSON.stringify(afterWebmB64)}, 'base64'));
} else if (mode === 'snapshot-assertion-mixed-pngs') {
  pngPath = writePng(
    Buffer.from(phase === 'before' ? ${JSON.stringify(beforePngB64)} : ${JSON.stringify(afterPngB64)}, 'base64'),
    phase === 'before' ? 'test-failed-1.png' : 'test-finished-1.png',
  );
  writeWebm(Buffer.from(phase === 'before' ? ${JSON.stringify(beforeWebmB64)} : ${JSON.stringify(afterWebmB64)}, 'base64'));
} else {
  pngPath = writePng(Buffer.from(phase === 'before' ? ${JSON.stringify(beforePngB64)} : ${JSON.stringify(afterPngB64)}, 'base64'));
  writeWebm(Buffer.from(phase === 'before' ? ${JSON.stringify(beforeWebmB64)} : ${JSON.stringify(afterWebmB64)}, 'base64'));
}

const expandSpecsAcrossMatchedProjects = (specs) => specs.map((sp, spIdx) => {
  const specId = sp.id ?? ('spec-' + (spIdx + 1));
  const expandedTests = [];
  for (const origT of sp.tests ?? []) {
    if (origT.projectName && origT.projectName !== requestedProject) {
      expandedTests.push({
        ...origT,
        projectId: origT.projectId ?? origT.projectName,
      });
    } else {
      for (const mp of matchedProjects) {
        expandedTests.push({
          ...origT,
          projectName: mp.name,
          projectId: mp.metadata?.redGreenProjectId ?? mp.name,
        });
      }
    }
  }
  return { ...sp, id: specId, tests: expandedTests };
});

const runRealGeneratedRuntimeReporter = async (expandedSpecs) => {
  const reporterModulePath = process.env.RED_GREEN_RUNTIME_REPORTER_PATH;
  if (!reporterModulePath) return;
  const ReporterClass = (await import(pathToFileURL(reporterModulePath).href)).default;
  const reporter = new ReporterClass();
  const builtinPassThrough = ({ defaultBrowserType }, use) => use(defaultBrowserType);
  const builtinBrowser = async () => {};
  const baseTypeFixtures = [
    { fixtures: {} },
    {
      fixtures: {
        defaultBrowserType: ['chromium', { scope: 'worker', option: true }],
        browserName: [builtinPassThrough, { scope: 'worker', option: true }],
        browser: [builtinBrowser, { scope: 'worker' }],
      },
    },
    ...(hasExtendNonOptionWebkit ? [{ fixtures: { browserName: 'webkit' } }] : []),
    ...(hasExtendCustomBrowserFn ? [{ fixtures: { browser: async () => ({}) } }] : []),
  ];
  const simulatedTests = [];
  for (const sp of expandedSpecs) {
    for (const t of sp.tests ?? []) {
      const mp = configProjects.find((p) => (p.metadata?.redGreenProjectId ?? p.name) === t.projectId) ?? {
        name: t.projectName,
        use: {},
      };
      const projectSuite = {
        _type: 'project',
        title: t.projectName,
        _use: [],
        _fullProject: {
          project: {
            __projectId: t.projectId,
            name: t.projectName,
            use: mp.use ?? {},
          },
        },
        parent: { _type: 'root', title: '', _use: [] },
      };
      const fileSuite = {
        _type: 'file',
        title: specRel,
        _use: hasFileUseWebkit ? [{ fixtures: { browserName: 'webkit' } }] : [],
        parent: projectSuite,
      };
      simulatedTests.push({
        id: sp.id,
        title: sp.title,
        _projectId: t.projectId,
        _testType: { fixtures: hasRootEmptyFixtures ? [] : baseTypeFixtures },
        location: { file: path.join(process.cwd(), specRel), line: 1, column: 1 },
        parent: fileSuite,
      });
    }
  }
  reporter.onBegin({ rootDir: process.cwd() }, { allTests: () => simulatedTests });
  for (const st of simulatedTests) reporter.onTestEnd(st);
  reporter.onEnd();
};

const makeReport = async (specs, stats, errors = []) => {
  const expandedSpecs = expandSpecsAcrossMatchedProjects(specs);
  await runRealGeneratedRuntimeReporter(expandedSpecs);
  return {
    config: {
      projects: configProjects.map((p) => ({
        id: p.metadata?.redGreenProjectId ?? p.name,
        name: p.name,
        metadata: p.metadata,
      })),
    },
    errors,
    stats,
    suites: [{ title: specRel, file: specRel, specs: expandedSpecs }],
  };
};

const pngAttachment = pngPath ? [{ name: 'screenshot', contentType: 'image/png', path: pngPath }] : [];
const greenAttachment = alwaysGreenPngPath ? [{ name: 'screenshot', contentType: 'image/png', path: alwaysGreenPngPath }] : [];
const traceZipPath = path.join(outDir, 'trace.zip');
fs.writeFileSync(traceZipPath, 'PK-stub-trace');

let exitCode = isFixed ? 0 : 1;
let report = isFixed
  ? await makeReport(
      [{ title: 'fixes widget regression', tests: [{ projectName: requestedProject, status: 'expected', results: [{ status: 'passed', attachments: pngAttachment }] }] }],
      { expected: 1, unexpected: 0, flaky: 0, skipped: 0 },
    )
  : await makeReport(
      [{
        title: 'fixes widget regression',
        tests: [{
          projectName: requestedProject,
          status: 'unexpected',
          results: [{
            status: 'failed',
            attachments: [...pngAttachment, { name: 'trace', contentType: 'application/zip', path: traceZipPath }],
            error: { message: 'expect(received).toBe(true)', stack: 'Error: expect...\\n    at widget.spec.ts:10:5' },
          }],
        }],
      }],
      { expected: 0, unexpected: 1, flaky: 0, skipped: 0 },
    );

if (mode === 'snapshot-assertion-mixed-pngs') {
  const badgeExpected = writePng(Buffer.from(${JSON.stringify(badgePngB64)}, 'base64'), 'badge-expected.png');
  const badgeActual = writePng(Buffer.from(${JSON.stringify(badgePngB64)}, 'base64'), 'badge-actual.png');
  const badgeDiff = writePng(Buffer.from(${JSON.stringify(badgePngB64)}, 'base64'), 'badge-diff.png');
  exitCode = isFixed ? 0 : 1;
  report = isFixed
    ? await makeReport(
        [{ title: 'fixes widget regression', tests: [{ projectName: requestedProject, status: 'expected', results: [{ status: 'passed', attachments: pngAttachment }] }] }],
        { expected: 1, unexpected: 0, flaky: 0, skipped: 0 },
      )
    : await makeReport(
        [{
          title: 'fixes widget regression',
          tests: [{
            projectName: requestedProject,
            status: 'unexpected',
            results: [{
              status: 'failed',
              attachments: [
                { name: 'badge-expected.png', contentType: 'image/png', path: badgeExpected },
                { name: 'badge-actual.png', contentType: 'image/png', path: badgeActual },
                { name: 'badge-diff.png', contentType: 'image/png', path: badgeDiff },
                ...pngAttachment,
                { name: 'trace', contentType: 'application/zip', path: traceZipPath },
              ],
              error: { message: 'expect(locator).toHaveScreenshot(expected)', matcherResult: { pass: false } },
            }],
          }],
        }],
        { expected: 0, unexpected: 1, flaky: 0, skipped: 0 },
      );
}

if (mode === 'multi-test-attachment-pairing') {
  exitCode = isFixed ? 0 : 1;
  report = isFixed
    ? await makeReport(
        [
          { title: 'always green smoke', tests: [{ projectName: 'chromium', status: 'expected', results: [{ status: 'passed', attachments: greenAttachment }] }] },
          { title: 'fixes widget regression', tests: [{ projectName: 'chromium', status: 'expected', results: [{ status: 'passed', attachments: pngAttachment }] }] },
        ],
        { expected: 2, unexpected: 0, flaky: 0, skipped: 0 },
      )
    : await makeReport(
        [
          { title: 'always green smoke', tests: [{ projectName: 'chromium', status: 'expected', results: [{ status: 'passed', attachments: greenAttachment }] }] },
          {
            title: 'fixes widget regression',
            tests: [{
              projectName: 'chromium',
              status: 'unexpected',
              results: [{
                status: 'failed',
                attachments: pngAttachment,
                error: { message: 'expect(received).toBe(true)', matcherResult: { pass: false } },
              }],
            }],
          },
        ],
        { expected: 1, unexpected: 1, flaky: 0, skipped: 0 },
      );
} else if (mode === 'base-click-with-expect-snippet' && phase === 'before') {
  exitCode = 1;
  report = await makeReport(
    [{
      title: 'fixes widget regression',
      tests: [{
        projectName: 'chromium',
        status: 'unexpected',
        results: [{
          status: 'failed',
          attachments: pngAttachment,
          error: {
            message: [
              'Error: locator.click: Element is not attached to the DOM',
              '  10 | await btn.click();',
              '> 11 | expect(status).toBe("ready");',
              '    at widget.spec.ts:10:5',
            ].join('\\n'),
          },
        }],
      }],
    }],
    { expected: 0, unexpected: 1, flaky: 0, skipped: 0 },
  );
} else if (mode === 'base-webkit-project-mismatch') {
  exitCode = isFixed ? 0 : 1;
  report = isFixed
    ? await makeReport(
        [{ title: 'fixes widget regression', tests: [{ projectName: 'webkit', status: 'expected', results: [{ status: 'passed', attachments: pngAttachment }] }] }],
        { expected: 1, unexpected: 0, flaky: 0, skipped: 0 },
      )
    : await makeReport(
        [{
          title: 'fixes widget regression',
          tests: [{
            projectName: 'webkit',
            status: 'unexpected',
            results: [{ status: 'failed', attachments: pngAttachment, error: { message: 'expect(received).toBe(true)' } }],
          }],
        }],
        { expected: 0, unexpected: 1, flaky: 0, skipped: 0 },
      );
} else if (mode === 'base-unexpected-pass') {
  exitCode = 0;
  report = await makeReport(
    [{ title: 'fixes widget regression', tests: [{ projectName: 'chromium', status: 'expected', results: [{ status: 'passed' }] }] }],
    { expected: 1, unexpected: 0, flaky: 0, skipped: 0 },
  );
} else if (mode === 'head-unexpected-fail') {
  exitCode = 1;
  report = await makeReport(
    [{
      title: 'fixes widget regression',
      tests: [{
        projectName: 'chromium',
        status: 'unexpected',
        results: [{ status: 'failed', error: { message: 'expect(received).toBe(true)' } }],
      }],
    }],
    { expected: 0, unexpected: 1, flaky: 0, skipped: 0 },
  );
} else if (mode === 'base-infra-crash' && phase === 'before') {
  exitCode = 1;
  report = await makeReport([], { expected: 0, unexpected: 0, flaky: 0, skipped: 0 }, [{ message: 'Cannot find module playwright' }]);
} else if (mode === 'base-page-crash' && phase === 'before') {
  exitCode = 1;
  report = await makeReport(
    [{
      title: 'fixes widget regression',
      tests: [{
        projectName: 'chromium',
        status: 'unexpected',
        results: [{ status: 'failed', error: { message: 'Page crashed' } }],
      }],
    }],
    { expected: 0, unexpected: 1, flaky: 0, skipped: 0 },
  );
} else if (mode === 'head-empty-results' && phase === 'after') {
  exitCode = 0;
  report = await makeReport(
    [{ title: 'fixes widget regression', tests: [{ projectName: 'chromium', status: 'expected', results: [] }] }],
    { expected: 1, unexpected: 0, flaky: 0, skipped: 0 },
  );
} else if (mode === 'base-timeout' && phase === 'before') {
  exitCode = 1;
  report = await makeReport(
    [{ title: 'fixes widget regression', tests: [{ projectName: 'chromium', status: 'unexpected', results: [{ status: 'timedOut' }] }] }],
    { expected: 0, unexpected: 1, flaky: 0, skipped: 0 },
  );
} else if (mode === 'head-skip-escape' && phase === 'after') {
  exitCode = 0;
  report = await makeReport(
    [
      { title: 'fixes widget regression', tests: [{ projectName: 'chromium', status: 'skipped', results: [{ status: 'skipped' }] }] },
      { title: 'unrelated dummy test', tests: [{ projectName: 'chromium', status: 'expected', results: [{ status: 'passed' }] }] },
    ],
    { expected: 1, unexpected: 0, flaky: 0, skipped: 1 },
  );
}

if (reportPath) {
  fs.writeFileSync(reportPath, JSON.stringify(report), 'utf8');
}
process.exit(exitCode);
`;
    await fs.writeFile(binPath, script, 'utf8');
    await fs.chmod(binPath, 0o755);
    return binPath;
  }

  it('validates PNG/WebM/MP4 structural containers, repo-relative paths, and regex escaping at unit level', () => {
    expect(() => validatePngBuffer(Buffer.from('corrupt-bytes'), 'bad.png')).toThrow(/Corrupt or undecodable PNG/);
    expect(() => validateVideoBuffer(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0]), '.webm', 'fake12.webm'))
      .toThrow(/Invalid empty or truncated video|Invalid WebM/);
    expect(() => validateVideoBuffer(Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(40)]), '.webm', 'no-seg.webm'))
      .toThrow(/missing Segment/);
    // 0-length Cluster followed by a stray 0xA3 outside the Cluster MUST fail
    const zeroLenClusterWithStrayBlock = Buffer.concat([
      Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01]),
      Buffer.from([0x18, 0x53, 0x80, 0x67, 0x01, 0x00, 0x00, 0x00]),
      Buffer.from([0x16, 0x54, 0xae, 0x6b, 0x84, 0xae, 0x82, 0xd7, 0x81, 0x01]),
      Buffer.from([0x1f, 0x43, 0xb6, 0x75, 0x80]), // 0-byte Cluster VINT
      Buffer.from([0xa3, 0x88, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08]),
    ]);
    expect(() => validateVideoBuffer(zeroLenClusterWithStrayBlock, '.webm', 'zero-cluster.webm'))
      .toThrow(/Invalid WebM Cluster size/);

    // Empty-shell WebM with valid Cluster size >= 6 but no SimpleBlock/BlockGroup inside Cluster MUST fail
    const emptyShellWebm = Buffer.concat([
      Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01]),
      Buffer.from([0x18, 0x53, 0x80, 0x67, 0x01, 0x00, 0x00, 0x00]),
      Buffer.from([0x16, 0x54, 0xae, 0x6b, 0x84, 0xae, 0x82, 0xd7, 0x81, 0x01]),
      Buffer.from([0x1f, 0x43, 0xb6, 0x75, 0x88, 0xe7, 0x81, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
    ]);
    expect(() => validateVideoBuffer(emptyShellWebm, '.webm', 'empty-shell.webm'))
      .toThrow(/missing non-empty SimpleBlock\/BlockGroup/);
    expect(() => validateVideoBuffer(makeValidWebm('valid-stream'), '.webm', 'ok.webm')).not.toThrow();

    // Empty MP4 mdat or moov without trak MUST fail
    const box = (type: string, body: Buffer) => {
      const header = Buffer.alloc(8);
      header.writeUInt32BE(8 + body.byteLength, 0);
      header.write(type, 4, 4, 'ascii');
      return Buffer.concat([header, body]);
    };
    const emptyMdatMp4 = Buffer.concat([
      box('ftyp', Buffer.from('isom\0\0\0\0isom')),
      box('moov', box('trak', Buffer.from('tkhd-stub'))),
      box('mdat', Buffer.alloc(0)),
    ]);
    expect(() => validateVideoBuffer(emptyMdatMp4, '.mp4', 'empty-mdat.mp4'))
      .toThrow(/zero media payload bytes/);
    const noTrakMp4 = Buffer.concat([
      box('ftyp', Buffer.from('isom\0\0\0\0isom')),
      box('moov', box('mvhd', Buffer.from('mvhd-only'))),
      box('mdat', Buffer.from('frame-bytes')),
    ]);
    expect(() => validateVideoBuffer(noTrakMp4, '.mp4', 'no-trak.mp4'))
      .toThrow(/missing non-empty trak/);
    expect(() => validateVideoBuffer(makeValidMp4(), '.mp4', 'ok.mp4')).not.toThrow();

    expect(() => assertSafeRepoRelativePath('/repo', '../escape.spec.ts', '--spec')).toThrow(/escapes repository root/);
    expect(() => assertSafeRepoRelativePath('/repo', '/abs/path.spec.ts', '--spec')).toThrow(/repository-relative/);
    expect(assertSafeRepoRelativePath('/repo', 'tests/e2e/a.spec.ts', '--spec')).toBe('tests/e2e/a.spec.ts');

    const escaped = escapePlaywrightSpecFilter('tests/e2e/widget+fix[1].spec.ts');
    expect(new RegExp(escaped).test('/tmp/wt/tests/e2e/widget+fix[1].spec.ts')).toBe(true);
    expect(new RegExp(escaped).test('/tmp/wt/tests/e2e/widgetXfix1.spec.ts')).toBe(false);

    const clickWithSnippet = parsePlaywrightJsonReport({
      errors: [],
      stats: { expected: 0, unexpected: 1, flaky: 0, skipped: 0 },
      suites: [{
        title: 'x.spec.ts',
        specs: [{
          title: 'click error with expect in snippet',
          tests: [{
            projectName: 'chromium',
            status: 'unexpected',
            results: [{
              status: 'failed',
              error: {
                message: 'Error: locator.click: detached\n  10 | await btn.click();\n> 11 | expect(a).toBe(b);',
              },
            }],
          }],
        }],
      }],
    });
    expect(clickWithSnippet.tests[0].isAssertionFailure).toBe(false);

    expect(() => evaluateRedGreenContract({
      baseSha: 'aaa',
      headSha: 'bbb',
      spec: 'tests/e2e/x.spec.ts',
      config: 'tests/e2e/playwright.e2e.config.ts',
      baseExitCode: 1,
      headExitCode: 0,
      baseTestStats: { topLevelErrors: 1, expected: 0, unexpected: 0, flaky: 0, skipped: 0, tests: [] },
      headTestStats: { topLevelErrors: 0, expected: 1, unexpected: 0, flaky: 0, skipped: 0, tests: [] },
      before: { screenshots: [{ file: 'a.png', sha256: 'x', bytes: 10 }], videos: [{ file: 'a.webm', sha256: 'y', bytes: 20 }] },
      after: { screenshots: [{ file: 'b.png', sha256: 'x', bytes: 10 }], videos: [{ file: 'b.webm', sha256: 'y', bytes: 20 }] },
    })).toThrow(/infrastructure\/config crashes cannot masquerade as RED/);
  });

  it('issues receipt with valid PNG+WebM+wrapper config+binary fixture copy on base FAIL -> head PASS', async () => {
    const dir = await makeTempDir('red-green-ok-');
    const binaryFixture = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0x00, 0xfe, 0x01, 0x02]);
    const { repoDir, baseSha, headSha, specRel } = await createMiniGitRepo(dir, { binaryFixture });
    const fakePw = await createFakePlaywrightBinary(dir, 'red-then-green', sha256Hex(binaryFixture));
    const outDir = path.join(dir, 'evidence');

    const res = await runCli(triptychScript, [
      '--mode', 'red-green',
      '--base', baseSha,
      '--head', headSha,
      '--spec', specRel,
      '--extra-spec-file', 'tests/e2e/fixture.bin',
      '--out-dir', outDir,
      '--playwright-bin', fakePw,
    ], { cwd: repoDir });

    expect(res.code).toBe(0);
    const receipt = JSON.parse(await fs.readFile(path.join(outDir, 'red-green-receipt.json'), 'utf8'));
    expect(receipt).toMatchObject({
      schemaVersion: 2,
      mode: 'red-green',
      contractPassed: true,
      baseExitCode: 1,
      headExitCode: 0,
      baseTestStats: { unexpected: 1, topLevelErrors: 0 },
      headTestStats: { expected: 1, unexpected: 0, topLevelErrors: 0 },
      formal: process.platform === 'linux',
    });
    expect(receipt.before.screenshots[0]).toMatchObject({ width: 4, height: 4 });
    expect(receipt.after.videos[0].sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(receipt.diffs[0]).toMatchObject({ status: 'generated', changedPixels: 16 });

    // Multi-test spec: pairs red-to-green test attachments (test-failed-1.png vs test-finished-2.png), NOT always-green test
    const multiPw = await createFakePlaywrightBinary(dir, 'multi-test-attachment-pairing');
    const multiOut = path.join(dir, 'evidence-multi');
    const multiRes = await runCli(triptychScript, [
      '--mode', 'red-green',
      '--base', baseSha,
      '--head', headSha,
      '--spec', specRel,
      '--out-dir', multiOut,
      '--playwright-bin', multiPw,
    ], { cwd: repoDir });
    expect(multiRes.code).toBe(0);
    const multiReceipt = JSON.parse(await fs.readFile(path.join(multiOut, 'red-green-receipt.json'), 'utf8'));
    expect(multiReceipt.diffs).toHaveLength(1);
    expect(multiReceipt.diffs[0]).toMatchObject({
      status: 'generated',
      before: 'before/test-failed-1.png',
      after: 'after/test-finished-2.png',
      changedPixels: 16,
    });
    expect(multiReceipt.diffs[0].testId).toContain('fixes widget regression');

    // No raw absolute attachment paths or temp directory prefixes may leak into red-green-receipt.json
    const rawReceiptText = JSON.stringify(receipt);
    expect(rawReceiptText).not.toContain(os.tmpdir());
    expect(rawReceiptText).not.toContain('trace.zip');
    const baseRecordedAttachments = receipt.baseTestStats.tests[0].attachments;
    expect(baseRecordedAttachments).toEqual([
      { name: 'screenshot', contentType: 'image/png', path: 'before/state.png', archived: true },
      { name: 'trace', contentType: 'application/zip', archived: false },
    ]);

    // Same-test mixed PNGs: snapshot assertion failure (-expected/-actual/-diff 2x2) + auto screenshot (4x4)
    const mixedPw = await createFakePlaywrightBinary(dir, 'snapshot-assertion-mixed-pngs');
    const mixedOut = path.join(dir, 'evidence-mixed-pngs');
    const mixedRes = await runCli(triptychScript, [
      '--mode', 'red-green',
      '--base', baseSha,
      '--head', headSha,
      '--spec', specRel,
      '--out-dir', mixedOut,
      '--playwright-bin', mixedPw,
    ], { cwd: repoDir });
    expect(mixedRes.code).toBe(0);
    const mixedReceipt = JSON.parse(await fs.readFile(path.join(mixedOut, 'red-green-receipt.json'), 'utf8'));
    expect(mixedReceipt.diffs).toHaveLength(1);
    expect(mixedReceipt.diffs[0]).toMatchObject({
      status: 'generated',
      before: 'before/test-failed-1.png',
      after: 'after/test-finished-1.png',
      width: 4,
      height: 4,
      changedPixels: 16,
    });

    // Project name vs actual browser separation:
    // 1) Spoofed project named "chromium" using browserName="webkit" records browser="webkit", formal=false, and fails formal gate
    const spoofDir = path.join(dir, 'spoof-webkit');
    const plainPw = await createFakePlaywrightBinary(dir, 'red-then-green');
    const spoofRepo = await createMiniGitRepo(spoofDir, {
      configSource: 'export default { projects: [{ name: "chromium", use: { browserName: "webkit" } }] };\n',
    });
    const spoofOut = path.join(dir, 'evidence-spoof-webkit');
    const spoofRes = await runCli(triptychScript, [
      '--mode', 'red-green',
      '--base', spoofRepo.baseSha,
      '--head', spoofRepo.headSha,
      '--spec', spoofRepo.specRel,
      '--out-dir', spoofOut,
      '--playwright-bin', plainPw,
    ], { cwd: spoofRepo.repoDir });
    expect(spoofRes.code).toBe(0);
    const spoofReceipt = JSON.parse(await fs.readFile(path.join(spoofOut, 'red-green-receipt.json'), 'utf8'));
    expect(spoofReceipt).toMatchObject({
      project: 'chromium',
      browser: 'webkit',
      formal: false,
      evidenceTier: 'local-preview',
    });
    expect(() => evaluateRedGreenContract({
      baseSha: spoofReceipt.baseSha,
      headSha: spoofReceipt.headSha,
      spec: spoofReceipt.spec,
      config: spoofReceipt.config,
      project: 'chromium',
      baseExitCode: 1,
      headExitCode: 0,
      baseTestStats: spoofReceipt.baseTestStats,
      headTestStats: spoofReceipt.headTestStats,
      before: spoofReceipt.before,
      after: spoofReceipt.after,
      platform: 'linux',
      formal: true,
    })).toThrow(/requires verified runtime browser="chromium".*webkit/);

    // 2) Mixed-case custom project name using Chromium records project="Desktop-Chrome" and browser="chromium"
    const customProjDir = path.join(dir, 'custom-chromium');
    const customProjRepo = await createMiniGitRepo(customProjDir, {
      configSource: 'export default { projects: [{ name: "Desktop-Chrome", use: { browserName: "chromium" } }] };\n',
    });
    const customProjOut = path.join(dir, 'evidence-custom-chromium');
    const customProjRes = await runCli(triptychScript, [
      '--mode', 'red-green',
      '--project', 'Desktop-Chrome',
      '--base', customProjRepo.baseSha,
      '--head', customProjRepo.headSha,
      '--spec', customProjRepo.specRel,
      '--out-dir', customProjOut,
      '--playwright-bin', plainPw,
    ], { cwd: customProjRepo.repoDir });
    expect(customProjRes.code).toBe(0);
    const customProjReceipt = JSON.parse(await fs.readFile(path.join(customProjOut, 'red-green-receipt.json'), 'utf8'));
    expect(customProjReceipt).toMatchObject({
      project: 'Desktop-Chrome',
      browser: 'chromium',
      formal: process.platform === 'linux',
    });

    // 3) Top-level config.name without projects array preserves top-level name (e.g. --project desktop)
    const topNameDir = path.join(dir, 'top-level-name');
    const topNameRepo = await createMiniGitRepo(topNameDir, {
      configSource: 'export default { name: "desktop", use: { browserName: "chromium", video: "retain-on-failure" } };\n',
    });
    const topNameOut = path.join(dir, 'evidence-top-level-name');
    const topNameRes = await runCli(triptychScript, [
      '--mode', 'red-green',
      '--project', 'desktop',
      '--base', topNameRepo.baseSha,
      '--head', topNameRepo.headSha,
      '--spec', topNameRepo.specRel,
      '--out-dir', topNameOut,
      '--playwright-bin', plainPw,
    ], { cwd: topNameRepo.repoDir });
    expect(topNameRes.code).toBe(0);
    const topNameReceipt = JSON.parse(await fs.readFile(path.join(topNameOut, 'red-green-receipt.json'), 'utf8'));
    expect(topNameReceipt).toMatchObject({
      project: 'desktop',
      browser: 'chromium',
      formal: process.platform === 'linux',
    });

    // 4) Runtime file-level test.use({ browserName: 'webkit' }) inside a Chromium project is detected at runtime (never granted formal Chromium identity)
    const runtimeOverrideDir = path.join(dir, 'runtime-test-use-webkit');
    const runtimeOverrideRepo = await createMiniGitRepo(runtimeOverrideDir, {
      configSource: 'export default { projects: [{ name: "chromium", use: { browserName: "chromium" } }] };\n',
      specSource: 'test.use({ browserName: "webkit" });\n',
    });
    const runtimeOverrideOut = path.join(dir, 'evidence-runtime-override');
    const runtimeOverrideRes = await runCli(triptychScript, [
      '--mode', 'red-green',
      '--base', runtimeOverrideRepo.baseSha,
      '--head', runtimeOverrideRepo.headSha,
      '--spec', runtimeOverrideRepo.specRel,
      '--out-dir', runtimeOverrideOut,
      '--playwright-bin', plainPw,
    ], { cwd: runtimeOverrideRepo.repoDir });
    expect(runtimeOverrideRes.code).toBe(0);
    const runtimeOverrideReceipt = JSON.parse(await fs.readFile(path.join(runtimeOverrideOut, 'red-green-receipt.json'), 'utf8'));
    expect(runtimeOverrideReceipt).toMatchObject({
      project: 'chromium',
      browser: 'webkit',
      formal: false,
      evidenceTier: 'local-preview',
    });

    // 5) Duplicate-named projects with conflicting browsers (chromium->webkit + chromium->chromium) are rejected fail-closed
    const dupProjDir = path.join(dir, 'dup-project-conflict');
    const dupProjRepo = await createMiniGitRepo(dupProjDir, {
      configSource: 'export default { projects: [{ name: "chromium", use: { browserName: "webkit" } }, { name: "chromium", use: { browserName: "chromium" } }] };\n',
    });
    const dupProjOut = path.join(dir, 'evidence-dup-project');
    const dupProjRes = await runCli(triptychScript, [
      '--mode', 'red-green',
      '--base', dupProjRepo.baseSha,
      '--head', dupProjRepo.headSha,
      '--spec', dupProjRepo.specRel,
      '--out-dir', dupProjOut,
      '--playwright-bin', plainPw,
    ], { cwd: dupProjRepo.repoDir });
    expect(dupProjRes.code).toBe(1);
    expect(dupProjRes.stderr).toMatch(/ambiguous or conflicting browser engines/);

    // 6) Unmapped relative attachment paths are never falsely marked archived:true
    const sanitizedUnmapped = sanitizeTestStatsForReceipt(
      {
        topLevelErrors: 0,
        expected: 1,
        unexpected: 0,
        flaky: 0,
        skipped: 0,
        tests: [{
          id: 't1',
          status: 'expected',
          resultStatuses: ['passed'],
          attachments: [{ name: 'unarchived-rel', contentType: 'image/png', path: 'not-archived/ghost.png' }],
          isAssertionFailure: false,
          isTimeout: false,
          isInfraError: false,
          isPassed: true,
          isSkipped: false,
        }],
      },
      new Map(),
    );
    expect(sanitizedUnmapped.tests[0].attachments).toEqual([
      { name: 'unarchived-rel', contentType: 'image/png', archived: false },
    ]);

    // 7) test.extend({ browserName: "webkit" }) (non-option fixture) overrides project.use.browserName="chromium" via real generated reporter
    const extendWebkitDir = path.join(dir, 'extend-non-option-webkit');
    const extendWebkitRepo = await createMiniGitRepo(extendWebkitDir, {
      configSource: 'export default { projects: [{ name: "chromium", use: { browserName: "chromium" } }] };\n',
      specSource: 'const test = base.extend({ browserName: "webkit" });\n',
    });
    const extendWebkitOut = path.join(dir, 'evidence-extend-webkit');
    const extendWebkitRes = await runCli(triptychScript, [
      '--mode', 'red-green',
      '--base', extendWebkitRepo.baseSha,
      '--head', extendWebkitRepo.headSha,
      '--spec', extendWebkitRepo.specRel,
      '--out-dir', extendWebkitOut,
      '--playwright-bin', plainPw,
    ], { cwd: extendWebkitRepo.repoDir });
    expect(extendWebkitRes.code).toBe(0);
    const extendWebkitReceipt = JSON.parse(await fs.readFile(path.join(extendWebkitOut, 'red-green-receipt.json'), 'utf8'));
    expect(extendWebkitReceipt).toMatchObject({
      project: 'chromium',
      browser: 'webkit',
      formal: false,
      evidenceTier: 'local-preview',
    });

    // 8) Custom browser fixture override base.extend({ browser: async ... }) marks browser unverified (formal=false)
    const customBrowserFnDir = path.join(dir, 'extend-custom-browser-fn');
    const customBrowserFnRepo = await createMiniGitRepo(customBrowserFnDir, {
      configSource: 'export default { projects: [{ name: "chromium", use: { browserName: "chromium" } }] };\n',
      specSource: 'const test = base.extend({ browser: async ({}, use) => use({}) });\n',
    });
    const customBrowserFnOut = path.join(dir, 'evidence-custom-browser-fn');
    const customBrowserFnRes = await runCli(triptychScript, [
      '--mode', 'red-green',
      '--base', customBrowserFnRepo.baseSha,
      '--head', customBrowserFnRepo.headSha,
      '--spec', customBrowserFnRepo.specRel,
      '--out-dir', customBrowserFnOut,
      '--playwright-bin', plainPw,
    ], { cwd: customBrowserFnRepo.repoDir });
    expect(customBrowserFnRes.code).toBe(0);
    const customBrowserFnReceipt = JSON.parse(await fs.readFile(path.join(customBrowserFnOut, 'red-green-receipt.json'), 'utf8'));
    expect(customBrowserFnReceipt.formal).toBe(false);
    expect(() => evaluateRedGreenContract({
      baseSha: customBrowserFnReceipt.baseSha,
      headSha: customBrowserFnReceipt.headSha,
      spec: customBrowserFnReceipt.spec,
      config: customBrowserFnReceipt.config,
      project: 'chromium',
      baseExitCode: 1,
      headExitCode: 0,
      baseTestStats: customBrowserFnReceipt.baseTestStats,
      headTestStats: customBrowserFnReceipt.headTestStats,
      before: customBrowserFnReceipt.before,
      after: customBrowserFnReceipt.after,
      platform: 'linux',
      formal: true,
    })).toThrow(/requires verified runtime browser="chromium"/);

    // 9) Legal Playwright project named "constructor" does not collide with Object.prototype
    const protoProjDir = path.join(dir, 'proto-constructor-proj');
    const protoProjRepo = await createMiniGitRepo(protoProjDir, {
      configSource: 'export default { projects: [{ name: "constructor", use: { browserName: "webkit" } }, { name: "chromium", use: { browserName: "chromium" } }] };\n',
    });
    const protoProjOut = path.join(dir, 'evidence-proto-constructor');
    const protoProjRes = await runCli(triptychScript, [
      '--mode', 'red-green',
      '--project', 'chromium',
      '--base', protoProjRepo.baseSha,
      '--head', protoProjRepo.headSha,
      '--spec', protoProjRepo.specRel,
      '--out-dir', protoProjOut,
      '--playwright-bin', plainPw,
    ], { cwd: protoProjRepo.repoDir });
    expect(protoProjRes.code).toBe(0);
    const protoProjReceipt = JSON.parse(await fs.readFile(path.join(protoProjOut, 'red-green-receipt.json'), 'utf8'));
    expect(protoProjReceipt).toMatchObject({
      project: 'chromium',
      browser: 'chromium',
    });

    // 10) Missing/empty _testType.fixtures (e.g. rootTestType) returns unverified via real generated reporter and is rejected by formal gate
    const emptyFxDir = path.join(dir, 'empty-type-fixtures');
    const emptyFxRepo = await createMiniGitRepo(emptyFxDir, {
      configSource: 'export default { projects: [{ name: "chromium", use: { browserName: "chromium" } }] };\n',
      specSource: '// rootTestType-empty-fixtures\n',
    });
    const emptyFxOut = path.join(dir, 'evidence-empty-fixtures');
    const emptyFxRes = await runCli(triptychScript, [
      '--mode', 'red-green',
      '--base', emptyFxRepo.baseSha,
      '--head', emptyFxRepo.headSha,
      '--spec', emptyFxRepo.specRel,
      '--out-dir', emptyFxOut,
      '--playwright-bin', plainPw,
    ], { cwd: emptyFxRepo.repoDir });
    expect(emptyFxRes.code).toBe(0);
    const emptyFxReceipt = JSON.parse(await fs.readFile(path.join(emptyFxOut, 'red-green-receipt.json'), 'utf8'));
    expect(emptyFxReceipt.formal).toBe(false);
    expect(() => evaluateRedGreenContract({
      baseSha: emptyFxReceipt.baseSha,
      headSha: emptyFxReceipt.headSha,
      spec: emptyFxReceipt.spec,
      config: emptyFxReceipt.config,
      project: 'chromium',
      baseExitCode: 1,
      headExitCode: 0,
      baseTestStats: emptyFxReceipt.baseTestStats,
      headTestStats: emptyFxReceipt.headTestStats,
      before: emptyFxReceipt.before,
      after: emptyFxReceipt.after,
      platform: 'linux',
      formal: true,
    })).toThrow(/requires verified runtime browser="chromium"/);
  });

  it('refuses receipt on missing PNG/video, corrupt PNG, infra crash, base PASS, head FAIL, and path traversal', async () => {
    const dir = await makeTempDir('red-green-mutations-');
    const { repoDir, baseSha, headSha, specRel } = await createMiniGitRepo(dir);

    // Path traversal rejected
    const traversal = await runCli(triptychScript, [
      '--mode', 'red-green',
      '--base', baseSha,
      '--head', headSha,
      '--spec', '../outside.spec.ts',
      '--out-dir', path.join(dir, 'out-traversal'),
    ], { cwd: repoDir });
    expect(traversal.code).toBe(1);
    expect(traversal.stderr).toContain('escapes repository root');

    const scenarios: Array<{
      mode:
        | 'base-unexpected-pass'
        | 'head-unexpected-fail'
        | 'missing-head-video'
        | 'fake-12byte-webm'
        | 'missing-head-png'
        | 'corrupt-png'
        | 'base-infra-crash'
        | 'base-page-crash'
        | 'base-click-with-expect-snippet'
        | 'base-webkit-project-mismatch'
        | 'base-timeout'
        | 'head-skip-escape'
        | 'head-empty-results';
      pattern: RegExp;
    }> = [
      { mode: 'base-unexpected-pass', pattern: /base revision .* unexpectedly PASSED/ },
      { mode: 'head-unexpected-fail', pattern: /head revision .* unexpectedly FAILED/ },
      { mode: 'missing-head-video', pattern: /head revision produced no valid non-empty video/ },
      { mode: 'fake-12byte-webm', pattern: /Invalid empty or truncated video|Invalid WebM/ },
      { mode: 'missing-head-png', pattern: /head revision produced no valid non-empty PNG/ },
      { mode: 'corrupt-png', pattern: /Corrupt or undecodable PNG/ },
      { mode: 'base-infra-crash', pattern: /topLevelErrors=1.*infrastructure\/config crashes cannot masquerade as RED/ },
      { mode: 'base-page-crash', pattern: /failed due to timeout, worker\/infra crash/ },
      { mode: 'base-click-with-expect-snippet', pattern: /failed due to timeout, worker\/infra crash/ },
      { mode: 'base-webkit-project-mismatch', pattern: /ran under project "webkit" instead of required "chromium"/ },
      { mode: 'base-timeout', pattern: /failed due to timeout, worker\/infra crash/ },
      { mode: 'head-skip-escape', pattern: /was skipped or did not pass on head revision/ },
      { mode: 'head-empty-results', pattern: /executed 0 passing test cases|was skipped or did not pass on head revision/ },
    ];

    for (const scenario of scenarios) {
      const fakePw = await createFakePlaywrightBinary(dir, scenario.mode);
      const out = path.join(dir, `out-${scenario.mode}`);
      const res = await runCli(triptychScript, [
        '--mode', 'red-green',
        '--base', baseSha,
        '--head', headSha,
        '--spec', specRel,
        '--out-dir', out,
        '--playwright-bin', fakePw,
      ], { cwd: repoDir });
      expect(res.code).toBe(1);
      expect(res.stderr).toMatch(scenario.pattern);
      await expect(fs.access(path.join(out, 'red-green-receipt.json'))).rejects.toThrow();
    }

    // Verify zero leaked worktrees remain registered in repo
    const wtList = await execFileAsync('git', ['worktree', 'list', '--porcelain'], { cwd: repoDir });
    expect(wtList.stdout.match(/^worktree /gm)).toHaveLength(1);
  });
});

describe('run-calibration-suite.mjs mustRed accuracy, blind opaque paths & positive-control guards', () => {
  it('enforces opaque blind paths, mustRed/VR-14/VR-15 accuracy, and mandatory positive-control zero FP', async () => {
    const dir = await makeTempDir('vlm-calib-hardened-');
    const img02 = makeSolidPng(2, 2, [2, 2, 2, 255]);
    const img05 = makeSolidPng(2, 2, [5, 5, 5, 255]);
    const img07 = makeSolidPng(2, 2, [7, 7, 7, 255]);
    const img08 = makeSolidPng(2, 2, [8, 8, 8, 255]);
    const img11 = makeSolidPng(2, 2, [250, 250, 250, 255]);

    await Promise.all([
      fs.writeFile(path.join(dir, '02-photos-fallback-raw-shell-card.png'), img02),
      fs.writeFile(path.join(dir, '05-pdf-cross-session-bar-leak.png'), img05),
      fs.writeFile(path.join(dir, '07-thinking-collapsed-no-affordance.png'), img07),
      fs.writeFile(path.join(dir, '08-notify-merged-banner-premature-vanish.png'), img08),
      fs.writeFile(path.join(dir, '11-control-clean-heic-svg-pass.png'), img11),
    ]);

    const manifest: CalibrationManifest = {
      version: '2026-12-29',
      examples: [
        {
          id: '02-photos-fallback-raw-shell-card',
          file: '02-photos-fallback-raw-shell-card.png',
          mode: 'single',
          kind: 'anti-example',
          expectedVerdict: 'FAIL',
          mustRedRubricIds: ['VR-01', 'VR-06'],
          mustRedMode: 'any',
          suggestedExtensionRubricIds: [],
        },
        {
          id: '05-pdf-cross-session-bar-leak',
          file: '05-pdf-cross-session-bar-leak.png',
          mode: 'single',
          kind: 'anti-example',
          expectedVerdict: 'FAIL',
          mustRedRubricIds: [],
          mustRedMode: 'extension-required',
          suggestedExtensionRubricIds: ['VR-14'],
        },
        {
          id: '07-thinking-collapsed-no-affordance',
          file: '07-thinking-collapsed-no-affordance.png',
          mode: 'single',
          kind: 'boundary-anti-example',
          expectedVerdict: 'FAIL',
          mustRedRubricIds: [],
          mustRedMode: 'deterministic-primary',
          suggestedExtensionRubricIds: [],
        },
        {
          id: '08-notify-merged-banner-premature-vanish',
          file: '08-notify-merged-banner-premature-vanish.png',
          mode: 'single',
          kind: 'anti-example',
          expectedVerdict: 'FAIL',
          mustRedRubricIds: [],
          mustRedMode: 'extension-required',
          suggestedExtensionRubricIds: ['VR-15'],
        },
        {
          id: '11-control-clean-heic-svg-pass',
          file: '11-control-clean-heic-svg-pass.png',
          mode: 'single',
          kind: 'positive-control',
          expectedVerdict: 'PASS',
          mustRedRubricIds: [],
          mustRedMode: 'none',
          suggestedExtensionRubricIds: [],
        },
      ],
    };
    const manifestPath = path.join(dir, 'calibration-manifest.json');
    await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

    // 1. Accurate VLM run: captures all Codex args to verify ZERO filename leakage
    const captureDir = path.join(dir, 'blind-capture');
    const accurateBin = await createFakeCodexBinary(dir, {
      responseByImageSha256: {
        [sha256Hex(img02)]: build15ItemPayload({ draftOnly: true, redIds: ['VR-01'] }),
        [sha256Hex(img05)]: build15ItemPayload({ draftOnly: true, redIds: ['VR-14'] }),
        [sha256Hex(img07)]: build15ItemPayload({ draftOnly: true, redIds: [] }),
        [sha256Hex(img08)]: build15ItemPayload({ draftOnly: true, redIds: ['VR-15'] }),
        [sha256Hex(img11)]: build15ItemPayload({ draftOnly: true, redIds: [] }),
      },
      jsonlEvents: [{ type: 'session_meta', model: 'gpt-5.4' }],
      captureDir,
    });
    const okOut = path.join(dir, 'ok-run');
    const okRun = await runCli(calibrationScript, [
      '--manifest', manifestPath,
      '--out-dir', okOut,
      '--model', 'gpt-5.4',
      '--author-family', 'google',
      '--min-recall', '1',
      '--binary', accurateBin,
    ]);
    expect(okRun.code).toBe(0);

    // Assert NO ground-truth ID or filename leaked into ANY arg passed to Codex CLI
    const capturedFiles = await fs.readdir(captureDir);
    expect(capturedFiles).toHaveLength(5);
    for (const file of capturedFiles) {
      const call = JSON.parse(await fs.readFile(path.join(captureDir, file), 'utf8')) as { args: string[] };
      const joinedArgs = call.args.join(' ');
      for (const secret of ['photos-fallback', 'cross-session', 'collapsed-no-affordance', 'notify-merged', 'control-clean']) {
        expect(joinedArgs).not.toContain(secret);
      }
    }

    const okSummary = JSON.parse(await fs.readFile(path.join(okOut, 'calibration-summary.json'), 'utf8'));
    expect(okSummary.manifestPath).toBe('calibration-manifest.json');
    expect(okSummary.manifestPath).not.toContain(os.tmpdir());
    expect(okSummary).toMatchObject({
      passed: true,
      zeroFalsePositivePassed: true,
      requiredExtensionPassed: true,
      antiExamples: { total: 3, detected: 3, recall: 1 },
      allAntiExamples: { total: 4, detected: 3, recall: 0.75 },
      boundaryAntiExamples: { total: 1, detected: 0, ownership: 'deterministic-sensor-primary' },
      positiveControls: { total: 1, falsePositives: 0, present: true },
      extensionRubricCoverage: {
        targeted: 2,
        hit: 2,
        requiredTotal: 2,
        requiredHit: 2,
        requiredPassed: true,
        byRubricId: {
          'VR-14': { targeted: 1, hit: 1 },
          'VR-15': { targeted: 1, hit: 1 },
        },
      },
    });

    // 2. Bogus VR-02-only hits MUST NOT count as valid recall (0/3 target defect hits -> exit 1)
    const bogusDir = path.join(dir, 'bogus');
    await fs.mkdir(bogusDir, { recursive: true });
    const bogusBin = await createFakeCodexBinary(bogusDir, {
      responseByImageSha256: {
        [sha256Hex(img02)]: build15ItemPayload({ draftOnly: true, redIds: ['VR-02'] }),
        [sha256Hex(img05)]: build15ItemPayload({ draftOnly: true, redIds: ['VR-02'] }),
        [sha256Hex(img07)]: build15ItemPayload({ draftOnly: true, redIds: [] }),
        [sha256Hex(img08)]: build15ItemPayload({ draftOnly: true, redIds: ['VR-02'] }),
        [sha256Hex(img11)]: build15ItemPayload({ draftOnly: true, redIds: [] }),
      },
      jsonlEvents: [{ type: 'session_meta', model: 'gpt-5.4' }],
    });
    const bogusOut = path.join(dir, 'bogus-run');
    const bogusRun = await runCli(calibrationScript, [
      '--manifest', manifestPath,
      '--out-dir', bogusOut,
      '--model', 'gpt-5.4',
      '--author-family', 'google',
      '--min-recall', '1',
      '--binary', bogusBin,
    ]);
    expect(bogusRun.code).toBe(1);
    const bogusSummary = JSON.parse(await fs.readFile(path.join(bogusOut, 'calibration-summary.json'), 'utf8'));
    expect(bogusSummary.antiExamples).toMatchObject({ total: 3, detected: 0, recall: 0 });
    expect(bogusSummary.extensionRubricCoverage).toMatchObject({ requiredTotal: 2, requiredHit: 0, requiredPassed: false });
    expect(bogusSummary.passed).toBe(false);

    // 3. Manifest with 0 positive-control examples MUST fail
    const noControlManifest = path.join(dir, 'no-control.json');
    await fs.writeFile(
      noControlManifest,
      JSON.stringify({
        version: '2026-12-29',
        examples: manifest.examples.filter((e) => e.kind !== 'positive-control'),
      }),
      'utf8',
    );
    const noControlRes = await runCli(calibrationScript, ['--dry-run', '--manifest', noControlManifest]);
    expect(noControlRes.code).toBe(1);
    expect(noControlRes.stderr).toContain('at least 1 positive-control');

    // 4. Calibration manifest path boundary: bad example.id, escaping example.file, and symlink escape MUST fail
    const badIdManifest = path.join(dir, 'bad-id.json');
    await fs.writeFile(
      badIdManifest,
      JSON.stringify({
        version: '2026-12-29',
        examples: [
          { id: '../escape', file: '11-control-clean-heic-svg-pass.png', kind: 'positive-control', expectedVerdict: 'PASS' },
        ],
      }),
      'utf8',
    );
    const badIdRes = await runCli(calibrationScript, ['--dry-run', '--manifest', badIdManifest]);
    expect(badIdRes.code).toBe(1);
    expect(badIdRes.stderr).toContain('Invalid calibration example id');

    const badFileManifest = path.join(dir, 'bad-file.json');
    await fs.writeFile(
      badFileManifest,
      JSON.stringify({
        version: '2026-12-29',
        examples: [
          { id: 'control-1', file: '../outside.png', kind: 'positive-control', expectedVerdict: 'PASS' },
        ],
      }),
      'utf8',
    );
    const badFileRes = await runCli(calibrationScript, ['--dry-run', '--manifest', badFileManifest]);
    expect(badFileRes.code).toBe(1);
    expect(badFileRes.stderr).toContain('escapes manifest directory');

    const outsideSecretDir = await makeTempDir('vlm-calib-outside-secret-');
    const outsideSecretPng = path.join(outsideSecretDir, 'secret.png');
    await fs.writeFile(outsideSecretPng, img11);
    const symlinkInsideManifestDir = path.join(dir, 'symlink-escape.png');
    await fs.symlink(outsideSecretPng, symlinkInsideManifestDir);
    const symlinkManifest = path.join(dir, 'symlink-escape.json');
    await fs.writeFile(
      symlinkManifest,
      JSON.stringify({
        version: '2026-12-29',
        examples: [
          { id: 'control-symlink', file: 'symlink-escape.png', kind: 'positive-control', expectedVerdict: 'PASS' },
        ],
      }),
      'utf8',
    );
    const symlinkRes = await runCli(calibrationScript, ['--dry-run', '--manifest', symlinkManifest]);
    expect(symlinkRes.code).toBe(1);
    expect(symlinkRes.stderr).toContain('must not be a symbolic link');

    const symlinkDirInsideManifest = path.join(dir, 'linked-subdir');
    await fs.symlink(outsideSecretDir, symlinkDirInsideManifest);
    const dirSymlinkManifest = path.join(dir, 'dir-symlink-escape.json');
    await fs.writeFile(
      dirSymlinkManifest,
      JSON.stringify({
        version: '2026-12-29',
        examples: [
          { id: 'control-dir-symlink', file: 'linked-subdir/secret.png', kind: 'positive-control', expectedVerdict: 'PASS' },
        ],
      }),
      'utf8',
    );
    const dirSymlinkRes = await runCli(calibrationScript, ['--dry-run', '--manifest', dirSymlinkManifest]);
    expect(dirSymlinkRes.code).toBe(1);
    expect(dirSymlinkRes.stderr).toContain('resolves outside manifest directory');

    // Missing review result must report actualVerdict='ERROR' and MUST NOT count positive control as passed
    const missingResultSummary = summarizeCalibrationResults(manifest, new Map());
    expect(missingResultSummary.positiveControls).toMatchObject({ total: 1, passed: 0, missing: 1 });
    expect(missingResultSummary.zeroFalsePositivePassed).toBe(false);
    expect(missingResultSummary.entries.every((e) => e.actualVerdict === 'ERROR' && e.missingResult)).toBe(true);

    // Direct unit check on Sample 10 `any` mode: unrelated VR-14 alone MUST NOT satisfy mustRed=[VR-06,VR-07,VR-13]
    const sample10Manifest: CalibrationManifest = {
      version: '2026-12-29',
      examples: [
        {
          id: '10-toast-center-config-key-leak',
          file: '10.png',
          kind: 'anti-example',
          expectedVerdict: 'FAIL',
          mustRedRubricIds: ['VR-06', 'VR-07', 'VR-13'],
          mustRedMode: 'any',
          suggestedExtensionRubricIds: ['VR-14'],
        },
        {
          id: '11-control-clean-heic-svg-pass',
          file: '11.png',
          kind: 'positive-control',
          expectedVerdict: 'PASS',
        },
      ],
    };
    const sample10Vr14Only = summarizeCalibrationResults(
      sample10Manifest,
      new Map([
        ['10-toast-center-config-key-leak', build15ItemPayload({ redIds: ['VR-14'] })],
        ['11-control-clean-heic-svg-pass', build15ItemPayload({ redIds: [] })],
      ]),
    );
    expect(sample10Vr14Only.antiExamples).toMatchObject({ total: 1, detected: 0, recall: 0 });
    expect(sample10Vr14Only.entries[0]).toMatchObject({ mustRedPassed: false, matchedExpectation: false });

    const sample10MustRedHit = summarizeCalibrationResults(
      sample10Manifest,
      new Map([
        ['10-toast-center-config-key-leak', build15ItemPayload({ redIds: ['VR-07', 'VR-14'] })],
        ['11-control-clean-heic-svg-pass', build15ItemPayload({ redIds: [] })],
      ]),
    );
    expect(sample10MustRedHit.antiExamples).toMatchObject({ total: 1, detected: 1, recall: 1 });
    expect(sample10MustRedHit.entries[0]).toMatchObject({ mustRedPassed: true, matchedExpectation: true });

    // Direct unit check on unanchored extension-required (#01/#03): bogus VR-02 MUST NOT count as hit
    const unanchoredManifest: CalibrationManifest = {
      version: '2026-12-29',
      examples: [
        {
          id: '01-photos-tcc-missing-auth-card',
          file: '01.png',
          kind: 'anti-example',
          expectedVerdict: 'FAIL',
          mustRedRubricIds: [],
          mustRedMode: 'extension-required',
          suggestedExtensionRubricIds: [],
        },
        {
          id: '11-control-clean-heic-svg-pass',
          file: '11.png',
          kind: 'positive-control',
          expectedVerdict: 'PASS',
        },
      ],
    };
    const unanchoredVr02 = summarizeCalibrationResults(
      unanchoredManifest,
      new Map([
        ['01-photos-tcc-missing-auth-card', build15ItemPayload({ redIds: ['VR-02'] })],
        ['11-control-clean-heic-svg-pass', build15ItemPayload({ redIds: [] })],
      ]),
    );
    expect(unanchoredVr02.antiExamples).toMatchObject({ total: 1, detected: 0, recall: 0 });
    expect(unanchoredVr02.unanchoredExtensionExamples).toMatchObject({ total: 1, detected: 0 });

    const unanchoredVr11 = summarizeCalibrationResults(
      unanchoredManifest,
      new Map([
        ['01-photos-tcc-missing-auth-card', build15ItemPayload({ redIds: ['VR-11'] })],
        ['11-control-clean-heic-svg-pass', build15ItemPayload({ redIds: [] })],
      ]),
    );
    expect(unanchoredVr11.antiExamples).toMatchObject({ total: 1, detected: 1, recall: 1 });
    expect(unanchoredVr11.unanchoredExtensionExamples).toMatchObject({ total: 1, detected: 1 });

    // Direct unit check on summarizeCalibrationResults with 0 positive controls
    const zeroControlSummary = summarizeCalibrationResults(
      { examples: manifest.examples.filter((e) => e.kind !== 'positive-control') },
      new Map(),
    );
    expect(zeroControlSummary.zeroFalsePositivePassed).toBe(false);
    expect(zeroControlSummary.positiveControls.present).toBe(false);
  });
});
