import { hasNativeBridge } from '../api/transport';
import { CONFIG_DIR_NEW } from '../../shared/constants/configDir';
import { devSlotFromDataDirName } from '../../shared/devSlot';
import { CHAT_UPLOAD_SUBDIR_NAME } from '../../shared/constants/chatUploads';

// Match the image formats accepted by handleScreenshot in web/helpers/upload.ts.
const SCREENSHOT_IMAGE_EXTENSION = /\.(jpg|jpeg|png|webp|gif)$/i;

function getBrowserAuthToken(): string | null {
  if (typeof window === 'undefined') return null;
  const token = (window as unknown as Record<string, unknown>).__CODE_AGENT_TOKEN__;
  return typeof token === 'string' && token.trim().length > 0 ? token.trim() : null;
}

function getInjectedDataDir(): string | null {
  if (typeof window === 'undefined') return null;
  const dataDir = (window as unknown as Record<string, unknown>).__CODE_AGENT_DATA_DIR__;
  return typeof dataDir === 'string' && dataDir.trim().length > 0 ? dataDir.trim() : null;
}

function normalizePathSeparators(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

function stripTrailingSlashes(filePath: string): string {
  return filePath.length > 1 ? filePath.replace(/\/+$/, '') : filePath;
}

function isSameOrInsideDir(normalizedPath: string, normalizedDir: string): boolean {
  const dir = stripTrailingSlashes(normalizedDir);
  return normalizedPath === dir || normalizedPath.startsWith(`${dir}/`);
}

function isNeoDataDirName(segment: string): boolean {
  return segment === CONFIG_DIR_NEW || devSlotFromDataDirName(segment) !== null;
}

export function neoDataDirRelativePath(normalizedPath: string): string | null {
  const injectedDataDir = getInjectedDataDir();
  if (injectedDataDir) {
    const normalizedDataDir = normalizePathSeparators(injectedDataDir);
    if (isSameOrInsideDir(normalizedPath, normalizedDataDir)) {
      return normalizedPath.slice(stripTrailingSlashes(normalizedDataDir).length).replace(/^\/+/, '');
    }
  }

  const segments = normalizedPath.split('/').filter(Boolean);
  const dataDirSegmentIndex = segments.findIndex(isNeoDataDirName);
  if (dataDirSegmentIndex < 0) return null;
  return segments.slice(dataDirSegmentIndex + 1).join('/');
}

/** /api/screenshot 已收进鉴权（回的是用户屏幕真实画面），URL 必须带 query token（同 SSE 路径）。 */
export function resolveScreenshotUrl(filePath: string): string {
  const params = new URLSearchParams({ path: filePath });
  const token = getBrowserAuthToken();
  if (token) params.set('token', token);
  return `/api/screenshot?${params.toString()}`;
}

export function resolveFileUrl(filePath: string): string {
  if (!filePath) return '';

  if (
    filePath.startsWith('data:') ||
    filePath.startsWith('http://') ||
    filePath.startsWith('https://') ||
    filePath.startsWith('file://')
  ) {
    return filePath;
  }

  const isWebMode = typeof window !== 'undefined'
    && (!hasNativeBridge() || window.location.protocol === 'http:' || window.location.protocol === 'https:');

  if (isWebMode) {
    // app 私有配置目录下的图片走专用截图路由，由后端按运行时真实目录做白名单校验。
    // 运行时数据目录（CODE_AGENT_DATA_DIR）生产是 .code-agent、dev 通道是 .code-agent-dev，
    // 两个都要识别；漏掉 dev 目录会错路由到 /api/workspace/file 被 403，pptx 预览整页裂图。
    // normalize 分隔符以兼容 Windows 反斜杠路径。
    const normalized = normalizePathSeparators(filePath);
    const dataDirRelativePath = neoDataDirRelativePath(normalized);
    // 聊天上传副本（<数据目录>/uploads）含视频/音频等非图片，必须走通用 workspace 文件路由，截图路由只认图片。
    const isChatUploadCopy = dataDirRelativePath?.split('/')[0] === CHAT_UPLOAD_SUBDIR_NAME;
    if (!isChatUploadCopy && dataDirRelativePath !== null && SCREENSHOT_IMAGE_EXTENSION.test(normalized)) {
      return resolveScreenshotUrl(filePath);
    }

    const params = new URLSearchParams({ path: filePath });
    const token = getBrowserAuthToken();
    if (token) params.set('token', token);
    return `/api/workspace/file?${params.toString()}`;
  }

  return `file://${filePath}`;
}

/**
 * PDF 预览优先用带文件名的同源地址：Chrome 的 PDF 查看器标题栏显示地址最后一段，
 * data: 地址会显示成「pdf;base64,JVBERi…」。文件不在 /api/workspace/file 的放行范围内
 * （或不在网页模式）时返回 null，调用方退回 data: 地址。
 */
export async function namedPdfPreviewUrl(filePath: string): Promise<string | null> {
  const url = resolveFileUrl(filePath);
  const prefix = '/api/workspace/file?';
  if (!url.startsWith(prefix)) return null;
  const name = normalizePathSeparators(filePath).split('/').pop() || 'document.pdf';
  const named = `/api/workspace/file/${encodeURIComponent(name)}?${url.slice(prefix.length)}`;
  try {
    return (await fetch(named, { method: 'HEAD' })).ok ? named : null;
  } catch {
    return null;
  }
}
