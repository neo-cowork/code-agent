// ============================================================================
// binaryNotText — 共享的「二进制不能当文本读」守卫
//
// 图片/PDF/压缩包/音视频/wasm/数据库/原生二进制按 UTF-8 解码会得到数万字符乱码
// 并永久留在上下文里。Read、Blob read_text、ACP readTextFile 共用本模块：
// 只返回短重定向，不解码。
// ============================================================================

import * as fs from 'fs/promises';
import * as path from 'path';
import { binaryNotTextUserMessage } from '../../../../shared/i18n/binaryNotTextRefusal';
import { getHostUiLocale } from '../../../config/hostUiLocale';
import type { ToolResult } from '../../../protocol/tools';
import { filePermissionCode } from '../../file/pathUtils';

const BINARY_REDIRECTS: Record<string, readonly string[]> = {
  '.xlsx': ['ExcelAutomate', 'read_xlsx'],
  '.xls': ['ExcelAutomate', 'read_xlsx'],
  '.docx': ['read_docx', 'ReadDocument'],
  '.pdf': ['read_pdf', 'ReadDocument'],
};

const NO_TEXT_READER = 'This file cannot be read as text in this step.';

/** .pptx 没有对应的文本读取工具，不能再拼成「Use <假工具名> tool instead」。 */
const PPTX_NO_TEXT_READER = 'no text reader for .pptx is available here; tell the user plainly.';

/**
 * 模型可见的收尾规则。界面句在 userMessage，不写进这句。
 * 先做上面点名的替代动作，再回复：不能让「告诉用户读不了」盖过 read_pdf / image_analyze 这类重定向。
 */
const MODEL_REPLY_RULE =
  'If an alternative is named above, call it before you answer; do not stop at this refusal. When you reply, restate in the user\'s language and do not quote this message or name tools.';

function refuseBinary(guidance: string, filePath: string): ToolResult<string> {
  return {
    ok: false,
    error: `${guidance} ${MODEL_REPLY_RULE}\nPath: ${filePath}`,
    userMessage: binaryNotTextUserMessage(getHostUiLocale()),
    code: 'BINARY_FILE_NOT_TEXT',
  };
}

/** 图片按文本读会得到数十万字符乱码并永久留在历史里；改为短重定向。 */
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp']);
const IMAGE_READ_HINT_NO_TOOL =
  'This is an image, not text. If it was attached to the message its content is already in the conversation ' +
  '(as the image itself or a text summary): answer from that. If you cannot see it, tell the user plainly.';

function imageReadHint(requestToolNames?: readonly string[]): string {
  if (requestToolNames?.includes('image_analyze')) {
    if (requestToolNames.includes('browser_action')) {
      return (
        'This is an image, not text. For what is on a web page use browser_action get_content / get_dom_snapshot; ' +
        'to understand a picture use image_analyze.'
      );
    }
    return 'This is an image, not text. To understand a picture use image_analyze.';
  }
  // image_analyze 是延迟工具：本请求没带它但带了 ToolSearch 时仍可加载，保留这条指路；
  // 两者都不在（如识图预处理成功后被移除、ToolSearch 被收窄）就一个工具名都不提。
  if (requestToolNames?.includes('ToolSearch')) {
    return (
      `${IMAGE_READ_HINT_NO_TOOL} If it is not in the conversation and you need to see it, ` +
      'load image_analyze first with ToolSearch select:image_analyze.'
    );
  }
  return IMAGE_READ_HINT_NO_TOOL;
}

const AUDIO_VIDEO_EXTENSIONS: readonly string[] = ['.mp4', '.mov', '.mp3', '.wav', '.m4a', '.avi', '.mkv', '.webm'];

export function isMediaPath(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return IMAGE_EXTENSIONS.has(ext) || AUDIO_VIDEO_EXTENSIONS.includes(ext);
}

/**
 * 其余二进制后缀按类拒绝：每类一句短提示，只指路（真实可用的替代工具），
 * 绝不解码文件。刻意不含文本格式（.svg/.csv/.json/.txt/.md/.ts 等）。
 */
const BINARY_SUFFIX_CLASSES: ReadonlyArray<{ extensions: readonly string[]; tools: string[]; hint: string }> = [
  {
    extensions: ['.zip', '.gz', '.tgz', '.tar', '.7z', '.rar', '.bz2', '.xz'],
    tools: ['Bash'],
    hint: 'List its contents with Bash instead (unzip -l <file> / tar -tf <file>).',
  },
  {
    extensions: AUDIO_VIDEO_EXTENSIONS,
    tools: ['Blob', 'Bash'],
    hint: 'Use Blob stat for size/mime and Bash ffprobe (if installed) for duration/metadata.',
  },
  {
    extensions: ['.wasm'],
    tools: ['Blob'],
    hint: 'WebAssembly binary with no text form; Blob stat gives size/mime, Blob read_base64 a small byte slice.',
  },
  {
    extensions: ['.sqlite', '.sqlite3', '.db'],
    tools: ['Bash'],
    hint: 'Query it with Bash instead, e.g. sqlite3 <file> ".tables" then a SELECT.',
  },
  {
    extensions: ['.exe', '.dll', '.dylib', '.so', '.o'],
    tools: ['Blob'],
    hint: 'Use Blob stat for size/mime.',
  },
];

const SUFFIX_CLASS_HINTS = new Map(
  BINARY_SUFFIX_CLASSES.flatMap(entry => entry.extensions.map(ext => [ext, entry] as const)),
);

const SNIFF_BYTES = 16;

/** 无后缀/改名文件的魔数兜底：前 16 字节。返回等价后缀。 */
function sniffExtension(head: Buffer): string | null {
  if (head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return '.png';
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return '.jpg';
  if (head.length >= 6 && /^GIF8[79]a$/.test(head.subarray(0, 6).toString('latin1'))) return '.gif';
  if (head.length >= 12 && head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP') return '.webp';
  if (head.length >= 5 && head.subarray(0, 5).toString('latin1') === '%PDF-') return '.pdf';
  // zip（PK\x03\x04；无后缀/改名的 docx/xlsx 也会落到这里，按 zip 提示列出内容即可）
  if (head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) return '.zip';
  // gzip
  if (head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b) return '.gz';
  // mp4/mov：ftyp box。要求头两字节是 box 长度的高位零，避免命中「第 4 字节起恰好是 ftyp」的纯文本
  if (head.length >= 8 && head[0] === 0x00 && head[1] === 0x00 && head.subarray(4, 8).toString('latin1') === 'ftyp') return '.mp4';
  // wasm（\0asm）
  if (head.length >= 4 && head[0] === 0x00 && head[1] === 0x61 && head[2] === 0x73 && head[3] === 0x6d) return '.wasm';
  // sqlite（"SQLite format 3\0" 恰好 16 字节）
  if (head.length >= 16 && head.subarray(0, 16).toString('latin1') === 'SQLite format 3\0') return '.sqlite';
  return null;
}

/**
 * 仅按后缀判定；命中返回短拒绝结果，否则 null。
 * userMessage 是界面语言的一句人话（无工具名）；error 是给模型的指路，并要求用用户的语言复述、不要引用。
 * imageExtraHint 只拼进图片分支的 error：调用方（Blob）传的补充提示是图片语境，
 * 不能贴到压缩包/音视频等其它拒绝上，也不能进 userMessage。
 */
export function binaryRefusalForExtension(
  filePath: string,
  ext: string = path.extname(filePath).toLowerCase(),
  imageExtraHint = '',
  requestToolNames?: readonly string[],
): ToolResult<string> | null {
  if (IMAGE_EXTENSIONS.has(ext)) {
    // imageExtraHint 只进 error（模型指引），不进 userMessage。
    return refuseBinary(`${imageReadHint(requestToolNames)}${imageExtraHint}`, filePath);
  }
  if (ext === '.pptx') {
    return refuseBinary(PPTX_NO_TEXT_READER, filePath);
  }
  const readers = BINARY_REDIRECTS[ext];
  if (readers) {
    const redirect = readers.find(name => requestToolNames?.includes(name));
    if (ext === '.pdf' && redirect) {
      return refuseBinary(`Use ${redirect} tool instead. Pass the same path below as file_path. Do not use shell commands or show internal paths.`, filePath);
    }
    if (redirect) return refuseBinary(`Use ${redirect} tool instead.`, filePath);
    // 可搜索时继续找读取器，不能假定某个延迟工具一定可加载。
    const guidance = requestToolNames?.includes('ToolSearch')
      ? `${NO_TEXT_READER} Search for a compatible file reader before answering.`
      : NO_TEXT_READER;
    return refuseBinary(guidance, filePath);
  }
  const classHint = SUFFIX_CLASS_HINTS.get(ext);
  if (classHint) {
    // 仅对这些后缀类别，ACP 没有请求工具列表时保留格式说明。
    if (requestToolNames && !classHint.tools.every(name => requestToolNames.includes(name))) {
      return refuseBinary(NO_TEXT_READER, filePath);
    }
    return refuseBinary(classHint.hint, filePath);
  }
  return null;
}

/** Probe only the signature. Callers that must stop on a denial must not fall through to a second open. */
export async function guardBinaryNotText(
  filePath: string,
  imageExtraHint = '',
  requestToolNames?: readonly string[],
  stopOnPermissionFailure = false,
): Promise<ToolResult<string> | null> {
  const byExt = binaryRefusalForExtension(filePath, undefined, imageExtraHint, requestToolNames);
  if (byExt) return byExt;
  let head: Buffer;
  try {
    const handle = await fs.open(filePath, 'r');
    try {
      const buf = Buffer.alloc(SNIFF_BYTES);
      const { bytesRead } = await handle.read(buf, 0, SNIFF_BYTES, 0);
      head = buf.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  } catch (error) {
    const code = stopOnPermissionFailure ? filePermissionCode(error) : undefined;
    return code ? { ok: false, code, error: code } : null;
  }
  const sniffed = sniffExtension(head);
  return sniffed ? binaryRefusalForExtension(filePath, sniffed, imageExtraHint, requestToolNames) : null;
}
