#!/usr/bin/env node

import { Buffer } from 'node:buffer';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { clearTimeout, setTimeout } from 'node:timers';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_REASONING_EFFORT,
  VALID_REVIEW_MODES,
  appendRubricToPrompt,
  asStringList,
  assertAllowedArgs,
  assertCompliantEnvironment,
  assertCompliantReviewerModel,
  assertCompliantRuntimeTranscript,
  assertStandardRubricAlignment,
  getBooleanFlag,
  getSingleStringArg,
  loadSensorContext,
  parseRepeatedArgs,
  readRubric,
  redactCredentialsInText,
  sha256File,
  validateReviewAgainstSchema,
  validateReviewDraft,
} from './visual-review-core.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const ALLOWED_DRAFT_REASONING_EFFORTS = new Set(['high', 'xhigh']);

function usage() {
  console.log(`Cross-family VLM visual review evaluator & gate (Codex subscription seat)

Usage:
  node scripts/visual-review/review-images-with-codex.mjs \\
    --mode single --image shot.png --out review.json

  node scripts/visual-review/review-images-with-codex.mjs \\
    --mode triptych --image before.png --image after.png --image diff.png \\
    --model gpt-5.4 --author-family google --gate --out review.json

  node scripts/visual-review/review-images-with-codex.mjs \\
    --mode sequence --image frame1.png --image frame2.png --image frame3.png \\
    --sensor-json sensor-summary.json --model gpt-5.4 --author-family google --gate --out review.json

Options:
  --mode <single|triptych|sequence>       Required.
  --image <path>                          Repeat 1x (single), 3x (triptych), or 2-6x (sequence).
  --frame-label <text>                    Optional repeated labels for sequence frames (count must match images).
  --sensor-json <path>                    Optional deterministic DOM/geometry/console sensor JSON.
  --out <path>                            Structured review & audit receipt JSON. Required.
  --raw-out <path>                        Codex JSONL transcript. Default: <out>.raw.jsonl.
  --rubric <path>                         Default: scripts/visual-review/rubric.json.
  --prompt <path>                         Default: scripts/visual-review/vlm-review-prompt.md.
  --schema <path>                         Default: scripts/visual-review/vlm-review-output.schema.json.
  --model <name>                          Reviewer model (required under --gate or --author-family; GLM forbidden).
  --author-family <google|openai|anthropic>
                                          Author model family for cross-family exclusion check.
  --reasoning-effort <high|xhigh>         Default: high (pinned strictly to high under --gate).
  --gate                                  Enforce blocking gate: exit non-zero on RED / REJECT.
  --binary <path>                         Default: codex.
  --timeout-ms <number>                   Default: 180000; timeout is a hard failure.
  --help                                  Show help.`);
}

function runCodex(binary, args, prompt, rawOut, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      cwd: process.cwd(),
      env: { ...process.env, NO_COLOR: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stdout = [];
    const stderr = [];
    let timedOut = false;
    const timeoutHandle = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 5_000).unref();
    }, timeoutMs);
    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    child.once('error', (error) => {
      clearTimeout(timeoutHandle);
      reject(error);
    });
    child.once('close', async (code) => {
      clearTimeout(timeoutHandle);
      const stdoutText = Buffer.concat(stdout).toString('utf8');
      const stderrText = Buffer.concat(stderr).toString('utf8');
      await fs.writeFile(rawOut, redactCredentialsInText(stdoutText), 'utf8');
      if (timedOut) {
        reject(new Error(`codex exec timed out after ${timeoutMs}ms; raw transcript: ${rawOut}`));
        return;
      }
      if (code !== 0) {
        reject(new Error(`codex exec failed (${code}): ${redactCredentialsInText(stderrText || stdoutText)}`));
        return;
      }
      resolve({ stdout: stdoutText, stderr: stderrText });
    });
    child.stdin.end(prompt);
  });
}

function resolveImageRoles(mode, count, customLabels) {
  if (mode === 'single') {
    if (customLabels.length > 0) {
      throw new Error('--frame-label is only supported in sequence mode');
    }
    return ['single'];
  }
  if (mode === 'triptych') {
    if (customLabels.length > 0) {
      throw new Error('--frame-label is only supported in sequence mode');
    }
    return ['before', 'after', 'diff'];
  }
  if (customLabels.length > 0 && customLabels.length !== count) {
    throw new Error(
      `--frame-label count (${customLabels.length}) must match --image count (${count}) in sequence mode`,
    );
  }
  if (customLabels.length === count) return customLabels;
  return Array.from({ length: count }, (_, idx) => `frame-${idx + 1}`);
}

const ALLOWED_ARGS = Object.freeze([
  'help',
  'mode',
  'image',
  'frame-label',
  'sensor-json',
  'out',
  'raw-out',
  'rubric',
  'prompt',
  'schema',
  'model',
  'author-family',
  'reasoning-effort',
  'gate',
  'binary',
  'timeout-ms',
]);

async function main() {
  const args = parseRepeatedArgs(process.argv.slice(2));
  assertAllowedArgs(args, ALLOWED_ARGS);
  if (getBooleanFlag(args, 'help', false)) {
    usage();
    return;
  }

  const mode = getSingleStringArg(args, 'mode');
  if (!mode || !VALID_REVIEW_MODES.includes(mode)) {
    throw new Error(`--mode must be one of: ${VALID_REVIEW_MODES.join(', ')}`);
  }

  const images = asStringList(args.image).map((file) => path.resolve(file));
  if (mode === 'single' && images.length !== 1) {
    throw new Error('single mode requires exactly 1 --image argument(s)');
  }
  if (mode === 'triptych' && images.length !== 3) {
    throw new Error('triptych mode requires exactly 3 --image argument(s)');
  }
  if (mode === 'sequence' && (images.length < 2 || images.length > 6)) {
    throw new Error('sequence mode requires between 2 and 6 --image arguments');
  }

  const outArg = getSingleStringArg(args, 'out');
  if (!outArg) throw new Error('--out is required');

  const gate = getBooleanFlag(args, 'gate', false);
  const reasoningArg = getSingleStringArg(args, 'reasoning-effort');
  const reasoningEffort = reasoningArg ? reasoningArg.toLowerCase() : DEFAULT_REASONING_EFFORT;
  if (gate && reasoningEffort !== DEFAULT_REASONING_EFFORT) {
    throw new Error(
      `--gate pins model_reasoning_effort="${DEFAULT_REASONING_EFFORT}"; overriding to "${reasoningEffort}" is forbidden`,
    );
  }
  if (!gate && !ALLOWED_DRAFT_REASONING_EFFORTS.has(reasoningEffort)) {
    throw new Error(
      `--reasoning-effort must be one of: ${[...ALLOWED_DRAFT_REASONING_EFFORTS].join(', ')} (got "${reasoningEffort}")`,
    );
  }

  const authorFamilyArg = getSingleStringArg(args, 'author-family');
  if (gate && !authorFamilyArg) {
    throw new Error(
      '--author-family <google|openai|anthropic> is required in --gate mode to enforce cross-family independence',
    );
  }
  const modelArg = getSingleStringArg(args, 'model');
  const strictIdentity = gate || authorFamilyArg !== null;

  assertCompliantEnvironment(process.env, {
    strictEndpoint: strictIdentity,
  });

  // Under --gate or --author-family, CLI --model must be explicitly passed (env vars cannot substitute).
  if (strictIdentity && !modelArg) {
    throw new Error(
      'Explicit CLI --model is required in --gate or --author-family mode (environment variables cannot substitute for --model)',
    );
  }
  const requestedModel = modelArg ?? (process.env.VLM_REVIEW_MODEL || process.env.CODEX_MODEL || null);

  const compliance = assertCompliantReviewerModel({
    model: requestedModel,
    authorFamily: authorFamilyArg,
    gate,
    engine: 'codex',
    requireExplicitModel: strictIdentity,
  });

  const out = path.resolve(outArg);
  const rawOutArg = getSingleStringArg(args, 'raw-out');
  const rawOut = path.resolve(rawOutArg ?? `${out}.raw.jsonl`);
  const rubricPath = path.resolve(
    getSingleStringArg(args, 'rubric') ?? path.join(scriptDir, 'rubric.json'),
  );
  const promptPath = path.resolve(
    getSingleStringArg(args, 'prompt') ?? path.join(scriptDir, 'vlm-review-prompt.md'),
  );
  const schemaPath = path.resolve(
    getSingleStringArg(args, 'schema') ?? path.join(scriptDir, 'vlm-review-output.schema.json'),
  );
  const binary = getSingleStringArg(args, 'binary') ?? 'codex';
  const timeoutArg = getSingleStringArg(args, 'timeout-ms');
  const timeoutMs = timeoutArg === null ? 180_000 : Number(timeoutArg);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error('--timeout-ms must be a positive number');
  }

  const sensorJsonArg = getSingleStringArg(args, 'sensor-json');
  const frameLabels = asStringList(args['frame-label']);
  const imageRoles = resolveImageRoles(mode, images.length, frameLabels);

  const imageDigests = await Promise.all(images.map((image) => sha256File(image)));
  const sensorContext = sensorJsonArg ? await loadSensorContext(sensorJsonArg) : null;

  await fs.mkdir(path.dirname(out), { recursive: true });
  await fs.mkdir(path.dirname(rawOut), { recursive: true });

  const [rubric, promptTemplate, schemaRaw] = await Promise.all([
    readRubric(rubricPath),
    fs.readFile(promptPath, 'utf8'),
    fs.readFile(schemaPath, 'utf8'),
  ]);
  const schema = JSON.parse(schemaRaw);
  if (gate) {
    assertStandardRubricAlignment(rubric, schema);
  }

  const prompt = appendRubricToPrompt(promptTemplate, rubric, mode, {
    gate,
    sensorSummary: sensorContext?.summaryText,
    frameLabels: mode === 'sequence' ? imageRoles : undefined,
  });

  const lastMessagePath = `${out}.codex-last.json`;
  const codexArgs = [
    'exec',
    '--json',
    '--ephemeral',
    '--ignore-rules',
    '--sandbox',
    'read-only',
    '--skip-git-repo-check',
    '-c',
    `model_reasoning_effort="${reasoningEffort}"`,
    '--output-schema',
    schemaPath,
    '--output-last-message',
    lastMessagePath,
    ...(compliance.explicitModel ? ['--model', compliance.explicitModel] : []),
    ...images.flatMap((image) => ['--image', image]),
    '-',
  ];

  const execResult = await runCodex(binary, codexArgs, prompt, rawOut, timeoutMs);

  let rawLastMessage;
  try {
    rawLastMessage = JSON.parse(await fs.readFile(lastMessagePath, 'utf8'));
  } finally {
    await fs.rm(lastMessagePath, { force: true });
  }

  // Full runtime transcript inspection (fail-closed on GLM, untrusted endpoints, conflicts, or missing model in strict mode).
  const runtimeAudit = assertCompliantRuntimeTranscript({
    stdoutText: execResult.stdout,
    stderrText: execResult.stderr,
    requestedCompliance: compliance,
    gate,
  });

  // Full local JSON Schema validation + strict semantic & expectedDraftOnly enforcement.
  validateReviewAgainstSchema(rawLastMessage, schema, {
    allowMissingVerdict: !gate,
  });
  const validated = validateReviewDraft(rawLastMessage, rubric, mode, {
    expectedDraftOnly: !gate,
    requireVerdict: gate,
  });

  const redRubricIds = validated.items
    .filter((item) => item.status === 'RED')
    .map((item) => item.rubricId);
  const verdict = validated.verdict ?? (redRubricIds.length > 0 ? 'REJECT' : 'PASS');

  const outputPayload = {
    ...validated,
    verdict,
    audit: {
      schemaVersion: 2,
      generatedAt: new Date().toISOString(),
      gateMode: gate,
      model: runtimeAudit.resolvedModel,
      requestedModel: compliance.model,
      modelVerificationSource: runtimeAudit.verificationSource,
      observedModels: runtimeAudit.models,
      observedEndpoints: runtimeAudit.endpoints,
      reviewerFamily: runtimeAudit.resolvedFamily,
      authorFamily: compliance.authorFamily,
      reasoningEffort,
      rubricVersion: rubric.version ?? null,
      rubricItemCount: rubric.items.length,
      images: imageDigests.map((digest, index) => ({
        index,
        role: imageRoles[index],
        ...digest,
      })),
      sensorContext: sensorContext ? sensorContext.receipt : null,
    },
  };

  await fs.writeFile(out, `${JSON.stringify(outputPayload, null, 2)}\n`, 'utf8');

  console.log(`VLM review output: ${out}`);
  console.log(`Raw Codex transcript: ${rawOut}`);
  console.log(
    `Reviewer: model=${outputPayload.audit.model} family=${outputPayload.audit.reviewerFamily}`
    + `${outputPayload.audit.authorFamily ? ` authorFamily=${outputPayload.audit.authorFamily}` : ''}`
    + ` reasoningEffort=${reasoningEffort} verdict=${verdict}`,
  );

  if (gate) {
    if (verdict === 'REJECT' || redRubricIds.length > 0) {
      console.error(
        `[VLM-GATE] REJECT: detected ${redRubricIds.length} RED item(s): ${redRubricIds.join(', ')}`,
      );
      process.exitCode = 1;
      return;
    }
    console.log('[VLM-GATE] PASS: 0 RED items.');
    return;
  }

  console.log('Draft only: human review is required for RED items; pass --gate to block on RED.');
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
