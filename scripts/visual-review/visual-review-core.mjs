import { Buffer } from 'node:buffer';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { URL } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { PNG } = require('playwright-core/lib/utilsBundle');

export const VALID_REVIEW_MODES = Object.freeze(['single', 'triptych', 'sequence']);
export const VALID_AUTHOR_FAMILIES = Object.freeze(['google', 'openai', 'anthropic']);
export const DEFAULT_REASONING_EFFORT = 'high';
export const STANDARD_RUBRIC_IDS = Object.freeze([
  'VR-01', 'VR-02', 'VR-03', 'VR-04', 'VR-05', 'VR-06', 'VR-07',
  'VR-08', 'VR-09', 'VR-10', 'VR-11', 'VR-12', 'VR-13', 'VR-14',
  'VR-15',
]);

const FORBIDDEN_GLM_PATTERN = /(?:glm|chatglm|zhipu|zhipuai|bigmodel|cogvlm|open\.bigmodel\.cn|zhipuai\.cn|(?:^|[/.:@_-])z-ai(?:[/.:@_-]|$)|(?:^|[/.:@_-])zai\.(?:cn|com|ai))/i;
const TRUSTED_OPENAI_HOST_PATTERN = /(?:^|\.)(?:openai\.com|chatgpt\.com)$/i;
const MAX_SENSOR_SUMMARY_CHARS = 8_000;
const UNANCHORED_EXTENSION_ALLOWED_RUBRIC_IDS = new Set([
  'VR-01', 'VR-06', 'VR-11', 'VR-13', 'VR-14', 'VR-15',
]);
const INFRA_ERROR_PATTERNS = [
  /cannot find module/i,
  /err_module_not_found/i,
  /econnrefused/i,
  /browsertype\.launch/i,
  /executable doesn't exist/i,
  /target page, context or browser has been closed/i,
  /target closed/i,
  /page crashed/i,
  /worker process exited/i,
  /syntaxerror:/i,
];
const POSITIVE_ASSERTION_HEADER_PATTERN = /(?:^|\n)\s*(?:Error:\s*)?(?:expect\s*\(\s*received\s*\)|AssertionError\b|Timed out \d+ms waiting for expect\s*\(|expect\([^)\n]*\)\.(?:to[A-Z]|not\.))/i;
const ANSI_ESCAPE_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');
const SOURCE_PREVIEW_OR_STACK_LINE = /^\s*(?:(?:>\s*)?\d+\s*\||at\s+|Call log:)/i;

function extractErrorHeader(rawMessage) {
  const cleaned = String(rawMessage ?? '').replace(ANSI_ESCAPE_PATTERN, '');
  const headerLines = [];
  for (const line of cleaned.split(/\r?\n/)) {
    if (SOURCE_PREVIEW_OR_STACK_LINE.test(line)) break;
    headerLines.push(line);
  }
  return headerLines.join('\n').trim();
}

export class DimensionMismatchError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DimensionMismatchError';
  }
}

export function parseRepeatedArgs(argv) {
  const result = { positional: [] };
  const recordValue = (key, value) => {
    if (result[key] === undefined) result[key] = value;
    else if (Array.isArray(result[key])) result[key].push(value);
    else result[key] = [result[key], value];
  };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) {
      result.positional.push(token);
      continue;
    }
    const rawKey = token.slice(2);
    const eqIndex = rawKey.indexOf('=');
    if (eqIndex !== -1) {
      const key = rawKey.slice(0, eqIndex);
      const value = rawKey.slice(eqIndex + 1);
      recordValue(key, value);
      continue;
    }
    if (rawKey.startsWith('no-')) {
      result[rawKey.slice(3)] = false;
      continue;
    }
    const next = argv[index + 1];
    if (!next || next.startsWith('--')) {
      result[rawKey] = true;
      continue;
    }
    index += 1;
    recordValue(rawKey, next);
  }
  return result;
}

export function getBooleanFlag(args, name, defaultValue = false) {
  const value = args[name];
  if (value === undefined) return defaultValue;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (lower === 'true') return true;
    if (lower === 'false') return false;
  }
  throw new Error(
    `Invalid boolean value for --${name}: expected flag without value or --${name}=true|false`,
  );
}

export function assertAllowedArgs(args, allowedKeys, { allowPositional = false } = {}) {
  const allowed = new Set(allowedKeys);
  for (const key of Object.keys(args)) {
    if (key === 'positional') continue;
    if (!allowed.has(key)) {
      throw new Error(`Unknown option: --${key}`);
    }
  }
  if (!allowPositional && Array.isArray(args.positional) && args.positional.length > 0) {
    throw new Error(`Unexpected positional argument(s): ${args.positional.join(', ')}`);
  }
}

export function toPortablePath(targetPath, baseDir = process.cwd()) {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedBase = path.resolve(baseDir);
  const rel = path.relative(resolvedBase, resolvedTarget);
  if (rel && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) {
    return rel.split(path.sep).join('/');
  }
  return path.basename(resolvedTarget);
}

export function getSingleStringArg(args, name) {
  const value = args[name];
  if (value === undefined) return null;
  if (Array.isArray(value)) {
    throw new Error(`Duplicate scalar option --${name} is not allowed`);
  }
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Option --${name} requires a non-empty value`);
  }
  return value.trim();
}

export function asStringList(value) {
  if (value === undefined) return [];
  return Array.isArray(value) ? value.map(String) : [String(value)];
}

export function isMaskPixel(data, offset) {
  return data[offset] === 255 && data[offset + 1] === 0 && data[offset + 2] === 255;
}

function dimensionsEqual(before, after) {
  return before.width === after.width && before.height === after.height;
}

export function validatePngBuffer(buffer, label = 'screenshot') {
  if (!Buffer.isBuffer(buffer) || buffer.byteLength === 0) {
    throw new Error(`Invalid empty PNG artifact (${label})`);
  }
  let decoded;
  try {
    decoded = PNG.sync.read(buffer);
  } catch (error) {
    throw new Error(
      `Corrupt or undecodable PNG artifact (${label}): ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (!decoded || decoded.width <= 0 || decoded.height <= 0) {
    throw new Error(`PNG artifact has invalid dimensions (${label})`);
  }
  return { width: decoded.width, height: decoded.height };
}

function readEbmlVintSize(buffer, offset) {
  if (offset >= buffer.byteLength) return null;
  const first = buffer[offset];
  if (first === 0) return null;
  let length = 1;
  let mask = 0x80;
  while (length <= 8 && (first & mask) === 0) {
    mask >>= 1;
    length += 1;
  }
  if (length > 8 || offset + length > buffer.byteLength) return null;
  let value = first & (mask - 1);
  let allOnes = (first & (mask - 1)) === (mask - 1);
  for (let i = 1; i < length; i += 1) {
    value = value * 256 + buffer[offset + i];
    if (buffer[offset + i] !== 0xff) allOnes = false;
  }
  return { length, value, isUnknownSize: allOnes };
}

function parseIsoBmffBoxes(buffer, start, end, label) {
  const boxes = [];
  let offset = start;
  while (offset < end) {
    if (offset + 8 > end) {
      throw new Error(`Truncated MP4 box header at offset ${offset} (${label})`);
    }
    const size32 = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
    let headerSize = 8;
    let boxSize = size32;
    if (size32 === 1) {
      if (offset + 16 > end) {
        throw new Error(`Truncated MP4 64-bit box header at offset ${offset} (${label})`);
      }
      headerSize = 16;
      const high = buffer.readUInt32BE(offset + 8);
      const low = buffer.readUInt32BE(offset + 12);
      boxSize = high * 2 ** 32 + low;
      if (boxSize < 16) {
        throw new Error(`Invalid MP4 64-bit box size (${boxSize}) in ${label}`);
      }
    } else if (size32 === 0) {
      boxSize = end - offset;
    } else if (size32 < 8) {
      throw new Error(`Invalid MP4 box size (${size32}) in ${label}`);
    }
    if (offset + boxSize > end) {
      throw new Error(`MP4 box "${type}" exceeds container bounds (${label})`);
    }
    boxes.push({
      type,
      start: offset,
      contentStart: offset + headerSize,
      end: offset + boxSize,
      payloadBytes: boxSize - headerSize,
    });
    offset += boxSize;
  }
  return boxes;
}

export function validateVideoBuffer(buffer, ext = '.webm', label = 'video') {
  if (!Buffer.isBuffer(buffer) || buffer.byteLength < 32) {
    throw new Error(`Invalid empty or truncated video artifact (${label})`);
  }
  const lowerExt = String(ext).toLowerCase();
  if (lowerExt === '.webm') {
    const ebmlMagic = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);
    const segmentId = Buffer.from([0x18, 0x53, 0x80, 0x67]);
    const tracksId = Buffer.from([0x16, 0x54, 0xae, 0x6b]);
    const clusterId = Buffer.from([0x1f, 0x43, 0xb6, 0x75]);
    if (buffer.indexOf(ebmlMagic) !== 0) {
      throw new Error(`Invalid WebM EBML header in video artifact (${label})`);
    }
    const segIdx = buffer.indexOf(segmentId, 4);
    if (segIdx === -1) {
      throw new Error(`Invalid WebM container missing Segment element (${label})`);
    }
    const tracksIdx = buffer.indexOf(tracksId, segIdx + 4);
    if (tracksIdx === -1) {
      throw new Error(`Invalid WebM container missing Tracks element (${label})`);
    }
    const clusterIdx = buffer.indexOf(clusterId, segIdx + 4);
    if (clusterIdx === -1 || clusterIdx + 5 >= buffer.byteLength) {
      throw new Error(`Invalid WebM container missing Cluster element (${label})`);
    }
    const clusterVint = readEbmlVintSize(buffer, clusterIdx + 4);
    if (!clusterVint || (!clusterVint.isUnknownSize && clusterVint.value < 4)) {
      throw new Error(`Invalid WebM Cluster size in video artifact (${label})`);
    }
    const clusterDataStart = clusterIdx + 4 + clusterVint.length;
    const clusterEnd = clusterVint.isUnknownSize
      ? buffer.byteLength
      : Math.min(buffer.byteLength, clusterDataStart + clusterVint.value);
    if (clusterEnd - clusterDataStart < 6) {
      throw new Error(`Invalid WebM Cluster payload too short (${label})`);
    }
    let hasValidFrameBlock = false;
    for (let pos = clusterDataStart; pos < clusterEnd - 2; pos += 1) {
      const byte = buffer[pos];
      if (byte !== 0xa3 && byte !== 0xa0) continue; // SimpleBlock (0xA3) or BlockGroup (0xA0)
      const vint = readEbmlVintSize(buffer, pos + 1);
      if (
        vint
        && !vint.isUnknownSize
        && vint.value >= 4
        && pos + 1 + vint.length + vint.value <= clusterEnd
      ) {
        hasValidFrameBlock = true;
        break;
      }
    }
    if (!hasValidFrameBlock) {
      throw new Error(
        `Invalid WebM Cluster missing non-empty SimpleBlock/BlockGroup frame payload (${label})`,
      );
    }
  } else if (lowerExt === '.mp4') {
    const topBoxes = parseIsoBmffBoxes(buffer, 0, buffer.byteLength, label);
    if (topBoxes.length === 0 || topBoxes[0].type !== 'ftyp') {
      throw new Error(`Invalid MP4 container missing leading ftyp box (${label})`);
    }
    const moov = topBoxes.find((b) => b.type === 'moov');
    const mdat = topBoxes.find((b) => b.type === 'mdat');
    if (!moov || !mdat) {
      throw new Error(`Invalid MP4 container missing required moov/mdat boxes (${label})`);
    }
    const moovChildren = parseIsoBmffBoxes(buffer, moov.contentStart, moov.end, `${label}:moov`);
    const hasTrak = moovChildren.some((b) => b.type === 'trak' && b.payloadBytes > 0);
    if (!hasTrak) {
      throw new Error(`Invalid MP4 moov box missing non-empty trak box (${label})`);
    }
    if (mdat.payloadBytes <= 0) {
      throw new Error(`Invalid MP4 mdat box has zero media payload bytes (${label})`);
    }
  }
  return { bytes: buffer.byteLength };
}

export function createPixelDiff(beforeBuffer, afterBuffer) {
  const before = PNG.sync.read(beforeBuffer);
  const after = PNG.sync.read(afterBuffer);
  if (!dimensionsEqual(before, after)) {
    throw new DimensionMismatchError(
      `Screenshot dimensions differ: before=${before.width}x${before.height}, after=${after.width}x${after.height}`,
    );
  }

  const output = new PNG({ width: before.width, height: before.height });
  let changedPixels = 0;
  let maskedPixels = 0;
  let scoredPixels = 0;

  for (let offset = 0; offset < before.data.length; offset += 4) {
    const masked = isMaskPixel(before.data, offset) || isMaskPixel(after.data, offset);
    if (masked) {
      maskedPixels += 1;
      output.data[offset] = 255;
      output.data[offset + 1] = 0;
      output.data[offset + 2] = 255;
      output.data[offset + 3] = 72;
      continue;
    }

    scoredPixels += 1;
    const changed = before.data[offset] !== after.data[offset]
      || before.data[offset + 1] !== after.data[offset + 1]
      || before.data[offset + 2] !== after.data[offset + 2]
      || before.data[offset + 3] !== after.data[offset + 3];

    if (changed) {
      changedPixels += 1;
      output.data[offset] = 255;
      output.data[offset + 1] = 32;
      output.data[offset + 2] = 32;
      output.data[offset + 3] = 255;
    } else {
      const gray = Math.round(
        after.data[offset] * 0.299
        + after.data[offset + 1] * 0.587
        + after.data[offset + 2] * 0.114,
      );
      output.data[offset] = gray;
      output.data[offset + 1] = gray;
      output.data[offset + 2] = gray;
      output.data[offset + 3] = 80;
    }
  }

  return {
    buffer: PNG.sync.write(output),
    width: before.width,
    height: before.height,
    changedPixels,
    maskedPixels,
    scoredPixels,
    changedRatio: scoredPixels === 0 ? 0 : changedPixels / scoredPixels,
  };
}

export function isForbiddenGlmModel(model) {
  if (typeof model !== 'string') return false;
  return FORBIDDEN_GLM_PATTERN.test(model.trim());
}

export function isTrustedOpenAiEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || !endpoint.trim()) return true;
  const trimmed = endpoint.trim();
  if (trimmed.toLowerCase() === 'openai') return true;
  try {
    const parsed = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`);
    return TRUSTED_OPENAI_HOST_PATTERN.test(parsed.hostname);
  } catch {
    return false;
  }
}

const SAFE_PROVIDER_SHORT_NAMES = new Set(['openai', 'google', 'anthropic', 'zhipu', 'glm']);
const BARE_TRUSTED_OPENAI_HOST_PATTERN = /^(?:[a-z0-9-]+\.)*(?:openai\.com|chatgpt\.com)(?::\d+)?$/i;
const VALID_MODEL_ID_PATTERN = /^(?:(?:openai|google|anthropic|vertex|zhipu|bigmodel)\/)?[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/i;
const EMBEDDED_KEY_PREFIX_PATTERN = /(?:^|[/_.-])sk-/i;

function isValidPlainModelId(model) {
  if (typeof model !== 'string') return false;
  const trimmed = model.trim();
  if (!VALID_MODEL_ID_PATTERN.test(trimmed)) return false;
  if (trimmed.includes('..') || EMBEDDED_KEY_PREFIX_PATTERN.test(trimmed)) return false;
  return true;
}

export function inferModelFamily(model) {
  const normalized = String(model ?? '').trim().toLowerCase();
  if (!normalized || !isValidPlainModelId(normalized)) return 'unknown';
  if (isForbiddenGlmModel(normalized)) return 'glm';
  if (/(?:^|\/)(?:openai\/)?(?:gpt(?:[-_.\d]|$)|o[134](?:[-_.]|$)|chatgpt|codex)/i.test(normalized)) {
    return 'openai';
  }
  if (/(?:^|\/)(?:anthropic\/)?claude(?:[-_.\d]|$)/i.test(normalized)) {
    return 'anthropic';
  }
  if (/(?:^|\/)(?:google\/|vertex\/)?gemini(?:[-_.\d]|$)/i.test(normalized)) {
    return 'google';
  }
  return 'unknown';
}

export function normalizeAuthorFamily(authorFamily) {
  if (authorFamily === undefined || authorFamily === null || authorFamily === '') {
    return null;
  }
  if (Array.isArray(authorFamily)) {
    throw new Error('Duplicate --author-family is not allowed');
  }
  const normalized = String(authorFamily).trim().toLowerCase();
  if (!VALID_AUTHOR_FAMILIES.includes(normalized)) {
    throw new Error(
      `Invalid --author-family "${authorFamily}". Must be one of: ${VALID_AUTHOR_FAMILIES.join(', ')}`,
    );
  }
  return normalized;
}

export function redactCredentialsInText(text) {
  return String(text ?? '')
    .replace(/([a-z][a-z0-9+.-]*:\/\/[^\s"'`<>?\\#]+)\?[^\s"'`<>\\#]+/gi, '$1?<redacted>')
    .replace(/([a-z][a-z0-9+.-]*:\/\/)([^/\s@]+)@/gi, '$1<redacted>@')
    .replace(
      /([?&](?:key|api[_-]?key|token|access[_-]?token|secret|client[_-]?secret|password|auth)=)[^&\s"'`<>\\#]+/gi,
      '$1<redacted>',
    )
    .replace(/(?:(?<=\\[tnr])|\b)(Bearer(?:[\s]|\\+[tnr])+)[^\s"'`\\]+/gi, '$1<redacted>')
    .replace(/(?:(?<=\\[tnr])|\b)sk-[A-Za-z0-9_-]{6,}\b/g, '<redacted>');
}

function redactEndpointForError(rawValue) {
  const trimmed = String(rawValue ?? '').trim();
  if (!trimmed) return '<redacted>';
  const lower = trimmed.toLowerCase();
  if (SAFE_PROVIDER_SHORT_NAMES.has(lower) || BARE_TRUSTED_OPENAI_HOST_PATTERN.test(lower)) {
    return lower;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.host) {
        return `${parsed.protocol}//${parsed.host}`;
      }
    } catch {
      return '<redacted>';
    }
  }
  return '<redacted>';
}

export function assertCompliantEnvironment(env = process.env, { strictEndpoint = false } = {}) {
  if (!env || typeof env !== 'object') return;
  const endpointKeys = new Set([
    'OPENAI_BASE_URL',
    'OPENAI_API_BASE',
    'OPENAI_ENDPOINT',
    'OPENAI_API_ENDPOINT',
    'CODEX_BASE_URL',
    'CODEX_API_BASE',
    'CODEX_ENDPOINT',
    'CODEX_PROVIDER',
    'OPENAI_PROVIDER',
  ]);
  for (const [key, rawValue] of Object.entries(env)) {
    if (typeof rawValue !== 'string' || !rawValue.trim()) continue;
    const value = rawValue.trim();
    const upperKey = key.toUpperCase();
    // Scan model/provider/endpoint/proxy env vars for banned GLM/Zhipu/BigModel tokens.
    // Note: normal local forwarding proxies like http://127.0.0.1:7897 do not match GLM tokens and remain allowed.
    if (/(?:BASE_URL|API_BASE|ENDPOINT|PROVIDER|MODEL|HOST|PROXY)/i.test(key)) {
      if (isForbiddenGlmModel(value)) {
        const safeTarget = /(?:URL|BASE|ENDPOINT|PROXY|HOST)/i.test(key)
          ? ` (${redactEndpointForError(value)})`
          : '';
        throw new Error(
          `Forbidden GLM/Zhipu/BigModel configuration in env ${key}${safeTarget}`,
        );
      }
    }
    if (strictEndpoint && endpointKeys.has(upperKey) && !isTrustedOpenAiEndpoint(value)) {
      throw new Error(
        `Untrusted custom reviewer endpoint/provider in env ${key} (${redactEndpointForError(value)}): fail-closed in gate/cross-family mode`,
      );
    }
  }
}

export function assertCompliantReviewerModel({
  model,
  authorFamily,
  gate = false,
  engine = 'codex',
  requireExplicitModel = gate || (authorFamily !== undefined && authorFamily !== null && authorFamily !== ''),
}) {
  const normalizedAuthor = normalizeAuthorFamily(authorFamily);
  const explicitModel = typeof model === 'string' && model.trim() ? model.trim() : null;

  if (gate && normalizedAuthor === null) {
    throw new Error(
      '--author-family <google|openai|anthropic> is required in --gate mode to enforce cross-family independence',
    );
  }

  if (!explicitModel && requireExplicitModel) {
    throw new Error(
      'Explicit --model is required in --gate or --author-family mode so reviewer model family can be verified',
    );
  }

  if (explicitModel && !isValidPlainModelId(explicitModel)) {
    throw new Error(
      'Invalid reviewer --model format: must be a plain model identifier without URLs, credentials, or key prefixes',
    );
  }

  const effectiveModel = explicitModel ?? (engine === 'codex' ? 'codex-default' : '');
  const safeModelForError = redactCredentialsInText(effectiveModel);

  if (isForbiddenGlmModel(effectiveModel)) {
    throw new Error(
      `Forbidden reviewer model "${safeModelForError}": GLM/Zhipu/BigModel family is banned for visual review`,
    );
  }

  const reviewerFamily = explicitModel
    ? inferModelFamily(explicitModel)
    : (engine === 'codex' ? 'openai' : 'unknown');

  if (reviewerFamily === 'glm') {
    throw new Error(
      `Forbidden reviewer model "${safeModelForError}": GLM/Zhipu/BigModel family is banned for visual review`,
    );
  }

  if (reviewerFamily === 'unknown' && (normalizedAuthor !== null || gate)) {
    throw new Error(
      `Unrecognized reviewer model family for "${safeModelForError}": cross-family independence cannot be verified`,
    );
  }

  if (normalizedAuthor !== null && reviewerFamily === normalizedAuthor) {
    throw new Error(
      `Cross-family independence violation: authorFamily="${normalizedAuthor}" matches reviewerFamily="${reviewerFamily}" (model="${safeModelForError}")`,
    );
  }

  return {
    model: effectiveModel,
    explicitModel,
    reviewerFamily,
    authorFamily: normalizedAuthor,
  };
}

export function inspectCodexTranscript(stdoutText, stderrText = '') {
  const models = new Set();
  const endpoints = new Set();
  const forbiddenMatches = new Set();

  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed) continue;
        if (/^(?:model|model_name|modelName|model_id|modelId|model_slug|modelSlug)$/i.test(key)) {
          const safeModel = redactCredentialsInText(trimmed);
          models.add(safeModel);
          if (isForbiddenGlmModel(trimmed)) forbiddenMatches.add(`${key}=${safeModel}`);
        } else if (/^(?:provider|model_provider|modelProvider|base_url|baseUrl|api_base|apiBase|endpoint|api_endpoint|apiEndpoint|openai_endpoint|host|url)$/i.test(key)) {
          const safeEndpoint = redactEndpointForError(trimmed);
          endpoints.add(safeEndpoint);
          if (isForbiddenGlmModel(trimmed)) forbiddenMatches.add(`${key}=${safeEndpoint}`);
        }
      } else if (value && typeof value === 'object') {
        walk(value);
      }
    }
  };

  const inspectJsonLines = (text) => {
    if (typeof text !== 'string' || !text.trim()) return;
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('{')) continue;
      try {
        walk(JSON.parse(trimmed));
      } catch {
        // Ignore non-JSON lines
      }
    }
  };

  inspectJsonLines(stdoutText);
  inspectJsonLines(stderrText);

  if (typeof stderrText === 'string' && stderrText.trim()) {
    for (const line of stderrText.split(/\r?\n/)) {
      const modelMatch = /^\s*(?:model|model_slug|model_id|model_name)\s*:\s*(\S+)/i.exec(line);
      if (modelMatch) {
        const safeModel = redactCredentialsInText(modelMatch[1].trim());
        models.add(safeModel);
        if (isForbiddenGlmModel(modelMatch[1])) forbiddenMatches.add(`stderr.model=${safeModel}`);
      }
      const endpointMatch = /^\s*(?:provider|model_provider|base_url|api_base|endpoint|api_endpoint|openai_endpoint)\s*:\s*(\S+)/i.exec(line);
      if (endpointMatch) {
        const safeEndpoint = redactEndpointForError(endpointMatch[1].trim());
        endpoints.add(safeEndpoint);
        if (isForbiddenGlmModel(endpointMatch[1])) forbiddenMatches.add(`stderr.endpoint=${safeEndpoint}`);
      }
    }
  }

  return {
    models: [...models],
    endpoints: [...endpoints],
    forbiddenMatches: [...forbiddenMatches],
  };
}

export function assertCompliantRuntimeTranscript({
  stdoutText,
  stderrText = '',
  requestedCompliance,
  gate = false,
}) {
  const inspection = inspectCodexTranscript(stdoutText, stderrText);
  if (inspection.forbiddenMatches.length > 0) {
    throw new Error(
      `Forbidden GLM/Zhipu/BigModel metadata detected in runtime transcript: ${inspection.forbiddenMatches.join(', ')}`,
    );
  }

  const strict = gate || requestedCompliance.authorFamily !== null;
  if (strict) {
    for (const endpoint of inspection.endpoints) {
      if (!isTrustedOpenAiEndpoint(endpoint)) {
        throw new Error(
          `Untrusted custom reviewer endpoint/provider detected in runtime transcript (${redactEndpointForError(endpoint)})`,
        );
      }
    }
    if (inspection.models.length === 0 && !requestedCompliance.explicitModel) {
      throw new Error(
        'Unable to verify runtime reviewer model from Codex JSONL/stderr transcript without explicit --model; fail-closed in gate/cross-family mode',
      );
    }
  }

  const observedFamilies = new Set();
  for (const observedModel of inspection.models) {
    const check = assertCompliantReviewerModel({
      model: observedModel,
      authorFamily: requestedCompliance.authorFamily,
      gate,
      engine: 'codex',
      requireExplicitModel: true,
    });
    observedFamilies.add(check.reviewerFamily);
  }

  if (observedFamilies.size > 1) {
    throw new Error(
      `Conflicting reviewer model families observed in transcript: ${[...observedFamilies].join(', ')} (${inspection.models.join(', ')})`,
    );
  }

  if (observedFamilies.size === 1) {
    const [observedFamily] = [...observedFamilies];
    if (requestedCompliance.explicitModel && observedFamily !== requestedCompliance.reviewerFamily) {
      throw new Error(
        `Runtime model family (${observedFamily}) conflicts with requested model family (${requestedCompliance.reviewerFamily})`,
      );
    }
    return {
      ...inspection,
      resolvedModel: inspection.models[inspection.models.length - 1],
      resolvedFamily: observedFamily,
      verificationSource: 'runtime-transcript',
    };
  }

  return {
    ...inspection,
    resolvedModel: requestedCompliance.model,
    resolvedFamily: requestedCompliance.reviewerFamily,
    verificationSource: requestedCompliance.explicitModel ? 'cli-pinned-model' : 'unverified-default',
  };
}

export function extractModelFromCodexJsonl(rawJsonl) {
  const inspection = inspectCodexTranscript(rawJsonl, '');
  return inspection.models[0] ?? null;
}

export async function sha256File(filePath, { baseDir = process.cwd() } = {}) {
  const resolved = path.resolve(filePath);
  const buffer = await fs.readFile(resolved);
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  return {
    path: toPortablePath(resolved, baseDir),
    basename: path.basename(resolved),
    sha256,
    bytes: buffer.byteLength,
  };
}

export async function loadSensorContext(sensorJsonPath, { baseDir = process.cwd() } = {}) {
  const resolved = path.resolve(sensorJsonPath);
  const raw = await fs.readFile(resolved, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `Invalid JSON in --sensor-json (${toPortablePath(resolved, baseDir)}): ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const serialized = JSON.stringify(parsed, null, 2);
  const truncated = serialized.length > MAX_SENSOR_SUMMARY_CHARS;
  const summaryText = truncated
    ? `${serialized.slice(0, MAX_SENSOR_SUMMARY_CHARS)}\n... [truncated ${serialized.length - MAX_SENSOR_SUMMARY_CHARS} chars]`
    : serialized;
  const sha256 = crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
  return {
    parsed,
    summaryText,
    truncated,
    receipt: {
      path: toPortablePath(resolved, baseDir),
      basename: path.basename(resolved),
      sha256,
      bytes: Buffer.byteLength(raw, 'utf8'),
    },
  };
}

export async function readRubric(rubricPath, options = {}) {
  const allowCustomIds = options?.allowCustomIds === true;
  const rubric = JSON.parse(await fs.readFile(rubricPath, 'utf8'));
  if (!Array.isArray(rubric.items) || rubric.items.length === 0) {
    throw new Error(`Rubric has no items: ${rubricPath}`);
  }
  const seen = new Set();
  const ids = [];
  for (const item of rubric.items) {
    if (typeof item?.id !== 'string' || !item.id.trim()) {
      throw new Error(`Rubric item missing valid id: ${rubricPath}`);
    }
    if (seen.has(item.id)) {
      throw new Error(`Rubric contains duplicate item ID "${item.id}": ${rubricPath}`);
    }
    seen.add(item.id);
    ids.push(item.id);
  }
  if (!allowCustomIds && JSON.stringify(ids) !== JSON.stringify(STANDARD_RUBRIC_IDS)) {
    throw new Error(
      `Rubric IDs must match standard VR-01..VR-15 (${rubricPath}); got: ${ids.join(', ')}`,
    );
  }
  return rubric;
}

export function assertStandardRubricAlignment(rubric, schema) {
  const rubricIds = rubric.items.map((item) => item.id);
  if (JSON.stringify(rubricIds) !== JSON.stringify(STANDARD_RUBRIC_IDS)) {
    throw new Error(
      `Rubric IDs must match the 15 unique standard IDs (${STANDARD_RUBRIC_IDS[0]}..${STANDARD_RUBRIC_IDS[STANDARD_RUBRIC_IDS.length - 1]}); got: ${rubricIds.join(', ')}`,
    );
  }
  const schemaEnum = schema?.properties?.items?.items?.properties?.rubricId?.enum;
  const schemaMin = schema?.properties?.items?.minItems;
  const schemaMax = schema?.properties?.items?.maxItems;
  if (
    schemaMin !== STANDARD_RUBRIC_IDS.length
    || schemaMax !== STANDARD_RUBRIC_IDS.length
    || JSON.stringify(schemaEnum) !== JSON.stringify(STANDARD_RUBRIC_IDS)
  ) {
    throw new Error('Schema rubricId enum and item bounds must align 1:1 with standard VR-01..VR-15');
  }
}

export function appendRubricToPrompt(template, rubric, mode, options = {}) {
  const lines = rubric.items.map((item) => (
    `- ${item.id} ${item.name}: ${item.criterion}`
  ));
  let modeInstruction;
  if (mode === 'triptych') {
    modeInstruction = '图片顺序固定为 before、after、diff。';
  } else if (mode === 'sequence') {
    const labels = Array.isArray(options.frameLabels) && options.frameLabels.length > 0
      ? `帧序标签：${options.frameLabels.join(' → ')}。`
      : '';
    modeInstruction = `图片按交互时序依次排列（前 / 中 / 后关键帧）。${labels}请结合帧间状态演进判断是否出现卡死、跨会话残留、遮挡、通知缺失或错误提示。`;
  } else {
    modeInstruction = '本次只有一张图，严格按单图证据判断。';
  }

  const gateMode = options.gate === true;
  const contractLine = gateMode
    ? '当前为门禁评审模式（--gate）：输出 JSON 中 draftOnly 必须为 false；若任意一项为 RED，verdict 必须为 "REJECT" 且 recommendHumanOpen 为 true；无 RED 时 verdict 必须为 "PASS" 且 recommendHumanOpen 为 false。'
    : '当前为候选草稿模式：输出 JSON 中 draftOnly 必须为 true；若任意一项为 RED，verdict 必须为 "REJECT" 且 recommendHumanOpen 为 true；无 RED 时 verdict 必须为 "PASS" 且 recommendHumanOpen 为 false。';

  const sections = [
    template.trim(),
    '',
    `本次模式：${mode}`,
    modeInstruction,
  ];

  if (typeof options.sensorSummary === 'string' && options.sensorSummary.trim()) {
    sections.push(
      '',
      '确定性 DOM / 几何 / 控制台传感器摘要（硬门数据，必须与截图交叉核验，不可忽略已检出的报错或遮挡）：',
      '```json',
      options.sensorSummary.trim(),
      '```',
    );
  }

  sections.push(
    '',
    '固定 rubric：',
    ...lines,
    '',
    contractLine,
    `必须输出 ${rubric.items.length} 条 items，顺序与 rubric 一致。`,
  );

  return sections.join('\n');
}

export function validateReviewAgainstSchema(payload, schema, options = {}) {
  const allowMissingVerdict = options?.allowMissingVerdict === true;
  const allowCustomIds = options?.allowCustomIds === true;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Schema validation failed: output must be a JSON object');
  }
  const topProps = schema?.properties ?? {};
  const allowedTopKeys = new Set(Object.keys(topProps));
  if (schema?.additionalProperties === false) {
    for (const key of Object.keys(payload)) {
      if (!allowedTopKeys.has(key)) {
        throw new Error(`Schema validation failed: unexpected top-level property "${key}"`);
      }
    }
  }

  const requiredTop = Array.isArray(schema?.required) ? schema.required : [];
  for (const key of requiredTop) {
    if (key === 'verdict' && allowMissingVerdict && payload.verdict === undefined) continue;
    if (payload[key] === undefined) {
      throw new Error(`Schema validation failed: missing required property "${key}"`);
    }
  }

  if (typeof payload.draftOnly !== 'boolean') {
    throw new Error('Schema validation failed: draftOnly must be boolean');
  }
  if (payload.verdict !== undefined) {
    const verdictEnum = topProps.verdict?.enum ?? ['PASS', 'REJECT'];
    if (!verdictEnum.includes(payload.verdict)) {
      throw new Error(`Schema validation failed: invalid verdict "${String(payload.verdict)}"`);
    }
  }
  const modeEnum = topProps.mode?.enum ?? VALID_REVIEW_MODES;
  if (!modeEnum.includes(payload.mode)) {
    throw new Error(`Schema validation failed: invalid mode "${String(payload.mode)}"`);
  }
  if (typeof payload.recommendHumanOpen !== 'boolean') {
    throw new Error('Schema validation failed: recommendHumanOpen must be boolean');
  }

  const summarySchema = topProps.summary ?? {};
  if (typeof payload.summary !== 'string' || !payload.summary.trim()) {
    throw new Error('Schema validation failed: summary must be a non-empty string');
  }
  if (typeof summarySchema.minLength === 'number' && payload.summary.length < summarySchema.minLength) {
    throw new Error(`Schema validation failed: summary shorter than ${summarySchema.minLength}`);
  }
  if (typeof summarySchema.maxLength === 'number' && payload.summary.length > summarySchema.maxLength) {
    throw new Error(`Schema validation failed: summary exceeds maxLength ${summarySchema.maxLength}`);
  }

  const itemsSchema = topProps.items ?? {};
  if (!Array.isArray(payload.items)) {
    throw new Error('Schema validation failed: items must be an array');
  }
  if (typeof itemsSchema.minItems === 'number' && payload.items.length < itemsSchema.minItems) {
    throw new Error(`Schema validation failed: items length ${payload.items.length} < minItems ${itemsSchema.minItems}`);
  }
  if (typeof itemsSchema.maxItems === 'number' && payload.items.length > itemsSchema.maxItems) {
    throw new Error(`Schema validation failed: items length ${payload.items.length} > maxItems ${itemsSchema.maxItems}`);
  }

  const itemSchema = itemsSchema.items ?? {};
  const itemProps = itemSchema.properties ?? {};
  const allowedItemKeys = new Set(Object.keys(itemProps));
  const requiredItemKeys = Array.isArray(itemSchema.required) ? itemSchema.required : [];
  const rubricEnum = itemProps.rubricId?.enum ?? null;
  const statusEnum = itemProps.status?.enum ?? ['PASS', 'RED', 'NA'];
  const reasonMax = itemProps.reason?.maxLength ?? 240;
  const regionMax = itemProps.region?.maxLength ?? 100;

  const seenRubricIds = new Set();
  for (let i = 0; i < payload.items.length; i += 1) {
    const item = payload.items[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`Schema validation failed: items[${i}] must be an object`);
    }
    if (itemSchema.additionalProperties === false) {
      for (const key of Object.keys(item)) {
        if (!allowedItemKeys.has(key)) {
          throw new Error(`Schema validation failed: unexpected property "${key}" in items[${i}]`);
        }
      }
    }
    for (const key of requiredItemKeys) {
      if (item[key] === undefined) {
        throw new Error(`Schema validation failed: missing required "${key}" in items[${i}]`);
      }
    }
    if (rubricEnum && !rubricEnum.includes(item.rubricId)) {
      throw new Error(`Schema validation failed: invalid rubricId "${String(item.rubricId)}" in items[${i}]`);
    }
    if (seenRubricIds.has(item.rubricId)) {
      throw new Error(`Schema validation failed: duplicate rubricId "${String(item.rubricId)}" in items[${i}]`);
    }
    seenRubricIds.add(item.rubricId);
    if (!statusEnum.includes(item.status)) {
      throw new Error(`Schema validation failed: invalid status "${String(item.status)}" in items[${i}]`);
    }
    if (typeof item.reason !== 'string' || !item.reason.trim()) {
      throw new Error(`Schema validation failed: missing reason in items[${i}]`);
    }
    if (item.reason.length > reasonMax) {
      throw new Error(`Schema validation failed: reason in ${item.rubricId} exceeds maxLength ${reasonMax}`);
    }
    if (typeof item.region !== 'string' || !item.region.trim()) {
      throw new Error(`Schema validation failed: missing region in items[${i}]`);
    }
    if (item.region.length > regionMax) {
      throw new Error(`Schema validation failed: region in ${item.rubricId} exceeds maxLength ${regionMax}`);
    }
  }
  if (
    Array.isArray(rubricEnum)
    && itemsSchema.minItems === rubricEnum.length
    && itemsSchema.maxItems === rubricEnum.length
    && seenRubricIds.size !== rubricEnum.length
  ) {
    throw new Error('Schema validation failed: items must cover all unique rubricIds 1:1');
  }
  if (!allowCustomIds) {
    if (JSON.stringify(rubricEnum) !== JSON.stringify(STANDARD_RUBRIC_IDS)) {
      throw new Error(
        `Schema validation failed: schema rubricId enum must match standard VR-01..VR-15`,
      );
    }
    const receivedIds = payload.items.map((item) => item.rubricId);
    if (JSON.stringify(receivedIds) !== JSON.stringify(STANDARD_RUBRIC_IDS)) {
      throw new Error(
        `Schema validation failed: items rubricIds must match standard VR-01..VR-15 in order`,
      );
    }
  }

  return payload;
}

export function validateReviewDraft(draft, rubric, mode, options = {}) {
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) {
    throw new Error('VLM output is not a JSON object');
  }
  if (typeof draft.draftOnly !== 'boolean') {
    throw new Error('draftOnly must be a boolean');
  }
  const expectedDraftOnly = options?.expectedDraftOnly ?? true;
  if (draft.draftOnly !== expectedDraftOnly) {
    throw new Error(`draftOnly must be ${String(expectedDraftOnly)} (got ${String(draft.draftOnly)})`);
  }
  if (draft.mode !== mode) throw new Error(`mode must be ${mode}`);
  if (typeof draft.summary !== 'string' || !draft.summary.trim()) {
    throw new Error('summary must be a non-empty string');
  }
  if (draft.summary.length > 300) {
    throw new Error('summary exceeds maxLength 300');
  }
  if (!Array.isArray(draft.items) || draft.items.length !== rubric.items.length) {
    throw new Error(`Expected ${rubric.items.length} rubric results`);
  }
  const expectedIds = rubric.items.map((item) => item.id);
  const receivedIds = draft.items.map((item) => item.rubricId);
  if (JSON.stringify(expectedIds) !== JSON.stringify(receivedIds)) {
    throw new Error(`Rubric IDs/order mismatch: ${receivedIds.join(', ')}`);
  }
  const allowed = new Set(['PASS', 'RED', 'NA']);
  for (const item of draft.items) {
    if (!allowed.has(item.status)) throw new Error(`Invalid status for ${item.rubricId}`);
    if (typeof item.reason !== 'string' || !item.reason.trim()) {
      throw new Error(`Missing reason for ${item.rubricId}`);
    }
    if (item.reason.length > 240) {
      throw new Error(`Reason for ${item.rubricId} exceeds maxLength 240`);
    }
    if (typeof item.region !== 'string' || !item.region.trim()) {
      throw new Error(`Missing region for ${item.rubricId}`);
    }
    if (item.region.length > 100) {
      throw new Error(`Region for ${item.rubricId} exceeds maxLength 100`);
    }
  }
  const hasRed = draft.items.some((item) => item.status === 'RED');
  if (draft.recommendHumanOpen !== hasRed) {
    throw new Error('recommendHumanOpen must match whether any item is RED');
  }
  const expectedVerdict = hasRed ? 'REJECT' : 'PASS';
  if (draft.verdict === undefined) {
    if (options.requireVerdict === true) {
      throw new Error('verdict is required and must be PASS or REJECT');
    }
  } else {
    if (draft.verdict !== 'PASS' && draft.verdict !== 'REJECT') {
      throw new Error(`Invalid verdict: ${String(draft.verdict)}`);
    }
    if (draft.verdict !== expectedVerdict) {
      throw new Error(
        `verdict (${draft.verdict}) must match whether any item is RED (expected ${expectedVerdict})`,
      );
    }
  }
  return draft;
}

export function parsePlaywrightJsonReport(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    throw new Error('Playwright JSON report is missing or invalid');
  }
  const topLevelErrors = Array.isArray(report.errors) ? report.errors.length : 0;
  let expected = Number.isFinite(report.stats?.expected) ? report.stats.expected : 0;
  let unexpected = Number.isFinite(report.stats?.unexpected) ? report.stats.unexpected : 0;
  let flaky = Number.isFinite(report.stats?.flaky) ? report.stats.flaky : 0;
  let skipped = Number.isFinite(report.stats?.skipped) ? report.stats.skipped : 0;

  const hasOwn = (obj, key) => Boolean(obj && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key));
  const ownGet = (obj, key) => (hasOwn(obj, key) ? obj[key] : undefined);

  const projectBrowsersById = Object.create(null);
  const projectIdsByName = Object.create(null);
  if (Array.isArray(report.config?.projects)) {
    const usedFallbackIds = new Set();
    const totalProjects = report.config.projects.length;
    for (const proj of report.config.projects) {
      const pName = typeof proj?.name === 'string' ? proj.name.trim() : '';
      let pId = typeof proj?.id === 'string' && proj.id.trim()
        ? proj.id.trim()
        : (typeof proj?.metadata?.redGreenProjectId === 'string' && proj.metadata.redGreenProjectId.trim()
            ? proj.metadata.redGreenProjectId.trim()
            : '');
      if (!pId) {
        const base = pName || '';
        for (let i = 0; i <= totalProjects; i += 1) {
          const candidate = base + (i ? String(i) : '');
          if (!usedFallbackIds.has(candidate)) {
            usedFallbackIds.add(candidate);
            pId = candidate || `project-${i}`;
            break;
          }
        }
      } else {
        usedFallbackIds.add(pId);
      }
      const nameKey = pName || 'default';
      if (!hasOwn(projectIdsByName, nameKey)) projectIdsByName[nameKey] = [];
      if (!projectIdsByName[nameKey].includes(pId)) {
        projectIdsByName[nameKey].push(pId);
      }
      const rawBrowser = proj?.metadata?.redGreenBrowserName
        ?? proj?.use?.browserName
        ?? proj?.use?.defaultBrowserType;
      if (pId && typeof rawBrowser === 'string' && rawBrowser.trim()) {
        projectBrowsersById[pId] = rawBrowser.trim().toLowerCase();
      }
    }
  }

  const projectBrowsers = Object.create(null);
  for (const [pName, ids] of Object.entries(projectIdsByName)) {
    const browsers = [...new Set(ids.map((id) => ownGet(projectBrowsersById, id)).filter(Boolean))];
    if (browsers.length === 1) {
      projectBrowsers[pName] = browsers[0];
    } else if (browsers.length > 1) {
      projectBrowsers[pName] = 'ambiguous';
    }
  }

  const tests = [];
  if (Array.isArray(report.suites)) {
    const walkSuite = (suite, trail, inheritedFile) => {
      const suiteFile = typeof suite?.file === 'string' && suite.file ? suite.file : inheritedFile;
      const nextTrail = suite?.title ? [...trail, suite.title] : trail;
      if (Array.isArray(suite?.specs)) {
        for (const spec of suite.specs) {
          const specFile = typeof spec?.file === 'string' && spec.file ? spec.file : suiteFile;
          const specTitle = spec?.title ?? '';
          const specId = typeof spec?.id === 'string' ? spec.id : '';
          for (const test of spec?.tests ?? []) {
            const projectName = typeof test?.projectName === 'string' && test.projectName
              ? test.projectName
              : 'default';
            const rawProjectId = typeof test?.projectId === 'string' && test.projectId
              ? test.projectId
              : '';
            const matchingIds = Array.isArray(ownGet(projectIdsByName, projectName))
              ? ownGet(projectIdsByName, projectName)
              : [];
            const projectId = rawProjectId || (matchingIds.length === 1 ? matchingIds[0] : projectName);
            const explicitBrowser = typeof test?.browserName === 'string' && test.browserName.trim()
              ? test.browserName.trim().toLowerCase()
              : null;
            let browserName = explicitBrowser;
            if (!browserName) {
              const byRawPid = rawProjectId ? ownGet(projectBrowsersById, rawProjectId) : undefined;
              const bySinglePid = matchingIds.length === 1 ? ownGet(projectBrowsersById, matchingIds[0]) : undefined;
              if (typeof byRawPid === 'string' && byRawPid) {
                browserName = byRawPid;
              } else if (typeof bySinglePid === 'string' && bySinglePid) {
                browserName = bySinglePid;
              } else if (matchingIds.length > 1) {
                const candidateBrowsers = [...new Set(matchingIds.map((id) => ownGet(projectBrowsersById, id)).filter(Boolean))];
                browserName = candidateBrowsers.length > 1 ? 'ambiguous' : (candidateBrowsers[0] ?? null);
              }
            }
            const idProjectToken = projectId && projectId !== projectName
              ? `${projectName}#${projectId}`
              : projectName;
            const id = JSON.stringify([specFile ?? '', idProjectToken, ...nextTrail, specTitle]);
            const status = String(test?.status ?? '');
            const rawResults = Array.isArray(test?.results) ? test.results : [];
            const resultStatuses = rawResults
              .map((r) => String(r?.status ?? ''))
              .filter(Boolean);
            const errorTexts = [];
            const attachments = [];
            for (const r of rawResults) {
              if (typeof r?.error?.message === 'string') errorTexts.push(r.error.message);
              if (typeof r?.error?.stack === 'string') errorTexts.push(r.error.stack);
              if (Array.isArray(r?.errors)) {
                for (const err of r.errors) {
                  if (typeof err?.message === 'string') errorTexts.push(err.message);
                  if (typeof err?.stack === 'string') errorTexts.push(err.stack);
                }
              }
              if (Array.isArray(r?.attachments)) {
                for (const att of r.attachments) {
                  if (typeof att?.path === 'string' && att.path.trim()) {
                    attachments.push({
                      name: String(att.name ?? ''),
                      contentType: String(att.contentType ?? ''),
                      path: att.path.trim(),
                    });
                  }
                }
              }
            }
            const combinedErrorText = errorTexts.join('\n');
            const isTimeout = resultStatuses.includes('timedOut') || resultStatuses.includes('interrupted');
            const isInfraError = INFRA_ERROR_PATTERNS.some((pattern) => pattern.test(combinedErrorText));
            const hasPositiveAssertionFailure = rawResults.some((r) => {
              if (r?.status !== 'failed') return false;
              if (r?.error?.matcherResult != null) return true;
              if (Array.isArray(r?.errors) && r.errors.some((e) => e?.matcherResult != null)) {
                return true;
              }
              const headers = [
                typeof r?.error?.message === 'string' ? extractErrorHeader(r.error.message) : '',
                ...(Array.isArray(r?.errors)
                  ? r.errors.map((e) => (typeof e?.message === 'string' ? extractErrorHeader(e.message) : ''))
                  : []),
              ].filter(Boolean);
              return headers.some((header) => POSITIVE_ASSERTION_HEADER_PATTERN.test(header));
            });
            const isAssertionFailure = status === 'unexpected'
              && resultStatuses.includes('failed')
              && !isTimeout
              && !isInfraError
              && hasPositiveAssertionFailure;
            const isSkipped = status === 'skipped' || resultStatuses.includes('skipped');
            const isPassed = status === 'expected'
              && !isSkipped
              && rawResults.length >= 1
              && rawResults.every((r) => r?.status === 'passed');
            tests.push({
              id,
              specId,
              projectId,
              projectName,
              browserName,
              browserVerifiedAtRuntime: Boolean(test?.browserVerifiedAtRuntime),
              status,
              resultStatuses,
              attachments,
              isAssertionFailure,
              isTimeout,
              isInfraError,
              isPassed,
              isSkipped,
            });
            if (!report.stats) {
              if (status === 'expected') expected += 1;
              else if (status === 'unexpected') unexpected += 1;
              else if (status === 'flaky') flaky += 1;
              else if (status === 'skipped') skipped += 1;
            }
          }
        }
      }
      for (const child of suite?.suites ?? []) walkSuite(child, nextTrail, suiteFile);
    };
    for (const suite of report.suites) walkSuite(suite, [], '');
  }

  return {
    topLevelErrors,
    expected,
    unexpected,
    flaky,
    skipped,
    projectBrowsers,
    projectBrowsersById,
    projectIdsByName,
    tests,
  };
}

function isSafeRelativeReceiptPath(candidate) {
  if (typeof candidate !== 'string') return false;
  const trimmed = candidate.trim();
  if (!trimmed) return false;
  if (path.isAbsolute(trimmed) || /^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith('~')) {
    return false;
  }
  const parts = trimmed.split(/[\\/]+/);
  return !parts.includes('..');
}

export function sanitizeTestStatsForReceipt(testStats, archivedPathMap) {
  if (!testStats || typeof testStats !== 'object') return testStats;
  const hasArchiveMap = archivedPathMap instanceof Map;
  const mapLookup = (rawPath) => {
    if (!hasArchiveMap || typeof rawPath !== 'string' || !rawPath.trim()) return null;
    return archivedPathMap.get(rawPath) ?? archivedPathMap.get(path.resolve(rawPath)) ?? null;
  };
  const sanitizedTests = Array.isArray(testStats.tests)
    ? testStats.tests.map((test) => {
        if (!Array.isArray(test?.attachments)) return { ...test };
        const sanitizedAttachments = test.attachments.map((att) => {
          const name = String(att?.name ?? '');
          const contentType = String(att?.contentType ?? '');
          const rawPath = typeof att?.path === 'string' ? att.path.trim() : '';
          if (hasArchiveMap) {
            const archivedRel = mapLookup(rawPath);
            if (typeof archivedRel === 'string' && archivedRel.trim() && isSafeRelativeReceiptPath(archivedRel)) {
              return {
                name,
                contentType,
                path: archivedRel.trim().replace(/\\/g, '/'),
                archived: true,
              };
            }
            return {
              name,
              contentType,
              archived: false,
            };
          }
          if (att?.archived === true && rawPath && isSafeRelativeReceiptPath(rawPath)) {
            return {
              name,
              contentType,
              path: rawPath.replace(/\\/g, '/'),
              archived: true,
            };
          }
          return {
            name,
            contentType,
            archived: false,
          };
        });
        return {
          ...test,
          attachments: sanitizedAttachments,
        };
      })
    : [];
  return {
    ...testStats,
    tests: sanitizedTests,
  };
}

function summarizePhaseBrowserIdentity(requiredTests, allTests, statsObj, expectedProject) {
  const browsers = new Set();
  let hasMissingOrUnverified = requiredTests.length === 0;
  let allVerifiedAtRuntime = requiredTests.length > 0;

  const projectTests = allTests.filter((t) => String(t?.projectName ?? '').trim() === expectedProject);
  const executedProjectIds = new Set(
    projectTests.map((t) => String(t?.projectId || t?.projectName || '')).filter(Boolean),
  );

  for (const t of projectTests) {
    if (typeof t?.browserName === 'string' && t.browserName.trim()) {
      const norm = t.browserName.trim().toLowerCase();
      if (norm === 'ambiguous' || norm === 'unverified') {
        hasMissingOrUnverified = true;
      } else {
        browsers.add(norm);
      }
    }
  }

  // For any matching projectId that had 0 executed test entries (e.g. duplicate project filtered by testMatch),
  // still include its configured browser so duplicate-project conflicts never slip through silently.
  const ownLookup = (obj, key) => (
    obj && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key)
      ? obj[key]
      : undefined
  );
  const rawProjectIds = ownLookup(statsObj?.projectIdsByName, expectedProject);
  const projectIds = Array.isArray(rawProjectIds) ? rawProjectIds : [];
  for (const pid of projectIds) {
    if (executedProjectIds.has(pid)) continue;
    const mapped = ownLookup(statsObj?.projectBrowsersById, pid);
    if (typeof mapped === 'string' && mapped.trim()) {
      const norm = mapped.trim().toLowerCase();
      if (norm === 'ambiguous' || norm === 'unverified') {
        hasMissingOrUnverified = true;
      } else {
        browsers.add(norm);
      }
    }
  }

  if (projectIds.length === 0 && projectTests.length === 0) {
    const legacyMapped = ownLookup(statsObj?.projectBrowsers, expectedProject);
    if (typeof legacyMapped === 'string' && legacyMapped.trim()) {
      const norm = legacyMapped.trim().toLowerCase();
      if (norm === 'ambiguous' || norm === 'unverified') {
        hasMissingOrUnverified = true;
      } else {
        browsers.add(norm);
      }
    }
  }

  const requiredBrowsers = new Set();
  for (const t of requiredTests) {
    const raw = typeof t?.browserName === 'string' ? t.browserName.trim().toLowerCase() : '';
    if (!raw || raw === 'unverified' || raw === 'ambiguous') {
      hasMissingOrUnverified = true;
      allVerifiedAtRuntime = false;
    } else {
      requiredBrowsers.add(raw);
      browsers.add(raw);
      if (!t?.browserVerifiedAtRuntime) {
        allVerifiedAtRuntime = false;
      }
    }
  }

  return {
    browsers,
    requiredBrowsers,
    hasMissingOrUnverified,
    allVerifiedAtRuntime,
  };
}

export function evaluateRedGreenContract({
  baseSha,
  headSha,
  baseRef,
  headRef,
  spec,
  config,
  project = 'chromium',
  browser = null,
  baseExitCode,
  headExitCode,
  baseTestStats,
  headTestStats,
  before,
  after,
  diffs = [],
  platform = process.platform,
  formal = platform === 'linux',
}) {
  const expectedProject = String(project || 'chromium').trim();
  if (!baseSha || !headSha) {
    throw new Error('Red-green contract requires both baseSha and headSha');
  }
  if (baseSha === headSha) {
    throw new Error(
      `Red-green gate rejected: --base and --head resolve to the same commit (${baseSha})`,
    );
  }
  if (!Number.isInteger(baseExitCode) || baseExitCode === 0) {
    throw new Error(
      `Red-green gate rejected: base revision (${baseSha}) unexpectedly PASSED (exitCode=${String(baseExitCode)}); regression spec must FAIL on --base before fix`,
    );
  }
  if (!baseTestStats || baseTestStats.topLevelErrors > 0 || baseTestStats.unexpected < 1) {
    throw new Error(
      `Red-green gate rejected: base revision (${baseSha}) did not produce a valid test assertion failure `
      + `(unexpected=${String(baseTestStats?.unexpected ?? 0)}, topLevelErrors=${String(baseTestStats?.topLevelErrors ?? 'missing')}); `
      + 'infrastructure/config crashes cannot masquerade as RED',
    );
  }
  const baseTests = Array.isArray(baseTestStats.tests) ? baseTestStats.tests : [];
  const baseFailedTests = baseTests.filter((t) => t.status === 'unexpected');
  if (baseFailedTests.length === 0) {
    throw new Error(
      `Red-green gate rejected: base revision (${baseSha}) report contains no per-test failure entries for title alignment`,
    );
  }
  if (
    baseFailedTests.some((t) => t.isTimeout || t.isInfraError)
    || !baseFailedTests.some((t) => t.isAssertionFailure)
  ) {
    throw new Error(
      `Red-green gate rejected: base revision (${baseSha}) failed due to timeout, worker/infra crash, or non-assertion error rather than a deterministic assertion failure`,
    );
  }
  for (const failedBaseTest of baseFailedTests) {
    const actualProject = String(failedBaseTest.projectName ?? '').trim();
    if (actualProject && actualProject !== expectedProject) {
      throw new Error(
        `Red-green gate rejected: base failing test "${failedBaseTest.id}" ran under project "${failedBaseTest.projectName}" instead of required "${expectedProject}"`,
      );
    }
  }

  if (!Number.isInteger(headExitCode) || headExitCode !== 0) {
    throw new Error(
      `Red-green gate rejected: head revision (${headSha}) unexpectedly FAILED (exitCode=${String(headExitCode)}); regression spec must PASS on --head after fix`,
    );
  }
  if (!headTestStats || headTestStats.topLevelErrors > 0 || headTestStats.expected < 1 || headTestStats.unexpected !== 0) {
    throw new Error(
      `Red-green gate rejected: head revision (${headSha}) did not produce a valid passing test run `
      + `(expected=${String(headTestStats?.expected ?? 0)}, unexpected=${String(headTestStats?.unexpected ?? 0)}, topLevelErrors=${String(headTestStats?.topLevelErrors ?? 'missing')})`,
    );
  }
  const headTests = Array.isArray(headTestStats.tests) ? headTestStats.tests : [];
  const headPassedCount = headTests.filter((t) => t.isPassed && !t.isSkipped).length;
  if (headPassedCount < 1) {
    throw new Error(
      `Red-green gate rejected: head revision (${headSha}) executed 0 passing test cases`,
    );
  }
  const headById = new Map(headTests.map((t) => [t.id, t]));
  const matchedHeadTests = [];
  for (const failedBaseTest of baseFailedTests) {
    const matchedHead = headById.get(failedBaseTest.id);
    if (!matchedHead) {
      throw new Error(
        `Red-green gate rejected: base failing test "${failedBaseTest.id}" is missing on head revision (${headSha})`,
      );
    }
    if (matchedHead.isSkipped || !matchedHead.isPassed) {
      throw new Error(
        `Red-green gate rejected: base failing test "${failedBaseTest.id}" was skipped or did not pass on head revision (status=${matchedHead.status})`,
      );
    }
    const actualHeadProject = String(matchedHead.projectName ?? '').trim();
    if (actualHeadProject && actualHeadProject !== expectedProject) {
      throw new Error(
        `Red-green gate rejected: head passing test "${matchedHead.id}" ran under project "${matchedHead.projectName}" instead of required "${expectedProject}"`,
      );
    }
    matchedHeadTests.push(matchedHead);
  }

  const baseSummary = summarizePhaseBrowserIdentity(baseFailedTests, baseTests, baseTestStats, expectedProject);
  const headSummary = summarizePhaseBrowserIdentity(matchedHeadTests, headTests, headTestStats, expectedProject);

  if (baseSummary.browsers.size > 1 || headSummary.browsers.size > 1) {
    const union = [...new Set([...baseSummary.browsers, ...headSummary.browsers])];
    throw new Error(
      `Red-green gate rejected: ambiguous or conflicting browser engines (${union.join(', ')}) reported for project "${expectedProject}"`,
    );
  }
  const baseBrowser = [...baseSummary.requiredBrowsers][0] ?? [...baseSummary.browsers][0] ?? null;
  const headBrowser = [...headSummary.requiredBrowsers][0] ?? [...headSummary.browsers][0] ?? null;
  if (baseBrowser && headBrowser && baseBrowser !== headBrowser) {
    throw new Error(
      `Red-green gate rejected: base browser "${baseBrowser}" does not match head browser "${headBrowser}" for project "${expectedProject}"`,
    );
  }
  const explicitBrowser = typeof browser === 'string' && browser.trim()
    ? browser.trim().toLowerCase()
    : null;
  const observedBrowser = (baseBrowser && headBrowser && baseBrowser === headBrowser)
    ? headBrowser
    : (headBrowser ?? baseBrowser);
  if (explicitBrowser && observedBrowser && explicitBrowser !== observedBrowser) {
    throw new Error(
      `Red-green gate rejected: project "${expectedProject}" reported browser "${observedBrowser}" instead of expected "${explicitBrowser}"`,
    );
  }

  const bothPhasesVerifiedChromium = !baseSummary.hasMissingOrUnverified
    && !headSummary.hasMissingOrUnverified
    && baseSummary.allVerifiedAtRuntime
    && headSummary.allVerifiedAtRuntime
    && baseBrowser === 'chromium'
    && headBrowser === 'chromium';

  if (formal && !bothPhasesVerifiedChromium) {
    const baseLabel = baseSummary.hasMissingOrUnverified || !baseSummary.allVerifiedAtRuntime
      ? `${baseBrowser ?? 'unverified'}(runtimeVerified=${baseSummary.allVerifiedAtRuntime})`
      : baseBrowser;
    const headLabel = headSummary.hasMissingOrUnverified || !headSummary.allVerifiedAtRuntime
      ? `${headBrowser ?? 'unverified'}(runtimeVerified=${headSummary.allVerifiedAtRuntime})`
      : headBrowser;
    throw new Error(
      `Red-green formal gate requires verified runtime browser="chromium" on both base and head `
      + `(project="${expectedProject}", baseBrowser="${baseLabel}", headBrowser="${headLabel}")`,
    );
  }

  const resolvedBrowser = (!baseSummary.hasMissingOrUnverified && !headSummary.hasMissingOrUnverified && baseBrowser && baseBrowser === headBrowser)
    ? headBrowser
    : (observedBrowser ?? explicitBrowser);

  const beforeShots = Array.isArray(before?.screenshots) ? before.screenshots : [];
  const afterShots = Array.isArray(after?.screenshots) ? after.screenshots : [];
  const beforeVideos = Array.isArray(before?.videos) ? before.videos : [];
  const afterVideos = Array.isArray(after?.videos) ? after.videos : [];

  if (beforeShots.length === 0 || beforeShots.some((s) => !s?.sha256 || !(s.bytes > 0))) {
    throw new Error('Red-green gate rejected: base revision produced no valid non-empty PNG screenshot');
  }
  if (afterShots.length === 0 || afterShots.some((s) => !s?.sha256 || !(s.bytes > 0))) {
    throw new Error('Red-green gate rejected: head revision produced no valid non-empty PNG screenshot');
  }
  if (beforeVideos.length === 0 || beforeVideos.some((v) => !v?.sha256 || !(v.bytes > 0))) {
    throw new Error('Red-green gate rejected: base revision produced no valid non-empty video recording');
  }
  if (afterVideos.length === 0 || afterVideos.some((v) => !v?.sha256 || !(v.bytes > 0))) {
    throw new Error('Red-green gate rejected: head revision produced no valid non-empty video recording');
  }

  return {
    schemaVersion: 2,
    mode: 'red-green',
    generatedAt: new Date().toISOString(),
    contractPassed: true,
    formal: Boolean(formal),
    evidenceTier: formal ? 'ci-linux-formal' : 'local-preview',
    platform,
    browser: resolvedBrowser ?? 'unknown',
    project: expectedProject,
    baseSha,
    headSha,
    baseRef: baseRef ?? baseSha,
    headRef: headRef ?? headSha,
    spec,
    config,
    baseExpected: 'FAIL',
    baseActual: 'FAIL',
    baseExitCode,
    baseTestStats: sanitizeTestStatsForReceipt(baseTestStats),
    headExpected: 'PASS',
    headActual: 'PASS',
    headExitCode,
    headTestStats: sanitizeTestStatsForReceipt(headTestStats),
    before: {
      log: before?.log,
      screenshots: beforeShots,
      videos: beforeVideos,
    },
    after: {
      log: after?.log,
      screenshots: afterShots,
      videos: afterVideos,
    },
    diffs,
  };
}

export function assertSafeRepoRelativePath(repoRoot, relativePath, optionName = '--spec') {
  if (typeof relativePath !== 'string' || !relativePath.trim()) {
    throw new Error(`${optionName} must be a non-empty repository-relative path`);
  }
  if (relativePath.includes('\0')) {
    throw new Error(`${optionName} contains null byte`);
  }
  if (path.isAbsolute(relativePath)) {
    throw new Error(`${optionName} must be a repository-relative path (got absolute "${relativePath}")`);
  }
  const normalized = path.posix.normalize(relativePath.replace(/\\/g, '/'));
  if (normalized === '.' || normalized === '..' || normalized.startsWith('../')) {
    throw new Error(`${optionName} escapes repository root: "${relativePath}"`);
  }
  const resolvedRoot = path.resolve(repoRoot);
  const resolvedTarget = path.resolve(resolvedRoot, normalized);
  const relBack = path.relative(resolvedRoot, resolvedTarget);
  if (!relBack || relBack === '..' || relBack.startsWith(`..${path.sep}`) || path.isAbsolute(relBack)) {
    throw new Error(`${optionName} escapes repository root: "${relativePath}"`);
  }
  return normalized;
}

export function escapePlaywrightSpecFilter(relativePath) {
  const normalized = relativePath.replace(/\\/g, '/');
  const escaped = normalized.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return `(?:^|[\\\\/])${escaped}$`;
}

function evaluateCalibrationEntry(example, redRubricIds, flagged) {
  const mustRed = Array.isArray(example.mustRedRubricIds) ? example.mustRedRubricIds : [];
  const extensions = Array.isArray(example.suggestedExtensionRubricIds)
    ? example.suggestedExtensionRubricIds
    : [];
  const mode = example.mustRedMode ?? (mustRed.length > 0 ? 'any' : 'none');

  const hitMustRed = mustRed.filter((id) => redRubricIds.includes(id));
  const hitExtensions = extensions.filter((id) => redRubricIds.includes(id));

  if (example.kind === 'positive-control') {
    return {
      matchedExpectation: !flagged,
      mustRedPassed: !flagged,
      extensionRequired: false,
      extensionPassed: true,
      hitMustRed,
      hitExtensions,
    };
  }

  let mustRedPassed = true;
  if (mode === 'all' && mustRed.length > 0) {
    mustRedPassed = mustRed.every((id) => redRubricIds.includes(id));
  } else if (mode === 'any' && mustRed.length > 0) {
    // Strictly evaluate against this example's declared mustRedRubricIds only (never diluted by unrelated extensions).
    mustRedPassed = mustRed.some((id) => redRubricIds.includes(id));
  }

  const extensionRequired = mode === 'extension-required' && extensions.length > 0;
  const unanchoredExtension = mode === 'extension-required' && mustRed.length === 0 && extensions.length === 0;
  const extensionPassed = !extensionRequired || hitExtensions.length > 0;
  const semanticFallbackHit = unanchoredExtension
    && redRubricIds.some((id) => UNANCHORED_EXTENSION_ALLOWED_RUBRIC_IDS.has(id));

  let matchedExpectation;
  if (example.kind === 'boundary-anti-example') {
    matchedExpectation = flagged;
  } else if (mustRed.length > 0 && (mode === 'all' || mode === 'any')) {
    matchedExpectation = flagged && mustRedPassed;
  } else if (extensionRequired) {
    matchedExpectation = flagged && hitExtensions.length > 0;
  } else if (unanchoredExtension) {
    // Reject unrelated rubric hits (e.g. VR-02) on unanchored extension-required examples such as #01/#03.
    matchedExpectation = flagged && semanticFallbackHit;
  } else {
    matchedExpectation = flagged;
  }

  return {
    matchedExpectation,
    mustRedPassed,
    extensionRequired,
    unanchoredExtension,
    extensionPassed,
    hitMustRed,
    hitExtensions,
  };
}

export function summarizeCalibrationResults(manifest, resultsById) {
  const examples = Array.isArray(manifest?.examples) ? manifest.examples : [];
  const entries = [];
  let antiTotal = 0;
  let antiDetected = 0;
  let boundaryTotal = 0;
  let boundaryDetected = 0;
  let positiveTotal = 0;
  let positivePassed = 0;
  let positiveFalsePositives = 0;
  let positiveMissing = 0;
  let extensionTargeted = 0;
  let extensionHit = 0;
  let requiredExtensionTotal = 0;
  let requiredExtensionHit = 0;
  let unanchoredTotal = 0;
  let unanchoredDetected = 0;
  const unanchoredIds = [];
  const byExtensionId = {};

  for (const example of examples) {
    const review = resultsById.get(example.id);
    const missingResult = review === undefined || review === null;
    const redRubricIds = Array.isArray(review?.items)
      ? review.items.filter((item) => item.status === 'RED').map((item) => item.rubricId)
      : [];
    const flagged = !missingResult
      && (review.verdict === 'REJECT' || review.recommendHumanOpen === true || redRubricIds.length > 0);
    const suggestedExtensions = Array.isArray(example.suggestedExtensionRubricIds)
      ? example.suggestedExtensionRubricIds
      : [];

    const evaluation = missingResult
      ? {
        matchedExpectation: false,
        mustRedPassed: false,
        extensionRequired: (example.mustRedMode === 'extension-required') && suggestedExtensions.length > 0,
        unanchoredExtension: (example.mustRedMode === 'extension-required')
          && (!Array.isArray(example.mustRedRubricIds) || example.mustRedRubricIds.length === 0)
          && suggestedExtensions.length === 0,
        extensionPassed: false,
        hitMustRed: [],
        hitExtensions: [],
      }
      : evaluateCalibrationEntry(example, redRubricIds, flagged);

    if (example.kind === 'positive-control') {
      positiveTotal += 1;
      if (missingResult) positiveMissing += 1;
      else if (flagged) positiveFalsePositives += 1;
      else positivePassed += 1;
    } else if (example.kind === 'boundary-anti-example') {
      boundaryTotal += 1;
      if (evaluation.matchedExpectation) boundaryDetected += 1;
    } else {
      antiTotal += 1;
      if (evaluation.matchedExpectation) antiDetected += 1;
    }

    if (evaluation.unanchoredExtension) {
      unanchoredTotal += 1;
      unanchoredIds.push(example.id);
      if (evaluation.matchedExpectation) unanchoredDetected += 1;
    }

    if (suggestedExtensions.length > 0) {
      extensionTargeted += 1;
      if (evaluation.hitExtensions.length > 0) extensionHit += 1;
      for (const extId of suggestedExtensions) {
        if (!byExtensionId[extId]) byExtensionId[extId] = { targeted: 0, hit: 0 };
        byExtensionId[extId].targeted += 1;
        if (redRubricIds.includes(extId)) byExtensionId[extId].hit += 1;
      }
    }
    if (evaluation.extensionRequired) {
      requiredExtensionTotal += 1;
      if (evaluation.extensionPassed) requiredExtensionHit += 1;
    }

    entries.push({
      id: example.id,
      kind: example.kind,
      expectedVerdict: example.expectedVerdict,
      actualVerdict: missingResult ? 'ERROR' : (review.verdict ?? (flagged ? 'REJECT' : 'PASS')),
      missingResult,
      flagged,
      redRubricIds,
      mustRedRubricIds: example.mustRedRubricIds ?? [],
      mustRedMode: example.mustRedMode ?? 'none',
      mustRedPassed: evaluation.mustRedPassed,
      suggestedExtensionRubricIds: suggestedExtensions,
      hitExtensionRubricIds: evaluation.hitExtensions,
      extensionRequired: evaluation.extensionRequired,
      extensionPassed: evaluation.extensionPassed,
      matchedExpectation: evaluation.matchedExpectation,
    });
  }

  const allAntiTotal = antiTotal + boundaryTotal;
  const allAntiDetected = antiDetected + boundaryDetected;
  const recall = antiTotal === 0 ? 1 : antiDetected / antiTotal;
  const allAntiRecall = allAntiTotal === 0 ? 1 : allAntiDetected / allAntiTotal;
  const falsePositiveRate = positiveTotal === 0 ? 0 : positiveFalsePositives / positiveTotal;
  const positiveControlPresent = positiveTotal >= 1;
  const zeroFalsePositivePassed = positiveControlPresent && positiveFalsePositives === 0 && positiveMissing === 0;
  const requiredExtensionPassed = requiredExtensionHit === requiredExtensionTotal;

  return {
    totalExamples: examples.length,
    allAntiExamples: {
      total: allAntiTotal,
      detected: allAntiDetected,
      missed: allAntiTotal - allAntiDetected,
      recall: allAntiRecall,
    },
    antiExamples: {
      total: antiTotal,
      detected: antiDetected,
      missed: antiTotal - antiDetected,
      recall,
    },
    boundaryAntiExamples: {
      total: boundaryTotal,
      detected: boundaryDetected,
      ownership: 'deterministic-sensor-primary',
    },
    unanchoredExtensionExamples: {
      total: unanchoredTotal,
      detected: unanchoredDetected,
      ids: unanchoredIds,
    },
    positiveControls: {
      total: positiveTotal,
      passed: positivePassed,
      falsePositives: positiveFalsePositives,
      missing: positiveMissing,
      falsePositiveRate,
      present: positiveControlPresent,
    },
    extensionRubricCoverage: {
      targeted: extensionTargeted,
      hit: extensionHit,
      rate: extensionTargeted === 0 ? 1 : extensionHit / extensionTargeted,
      requiredTotal: requiredExtensionTotal,
      requiredHit: requiredExtensionHit,
      requiredPassed: requiredExtensionPassed,
      byRubricId: byExtensionId,
    },
    zeroFalsePositivePassed,
    requiredExtensionPassed,
    entries,
  };
}

export async function listPngFiles(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.png'))
    .map((entry) => path.join(directory, entry.name))
    .sort();
}
