import path from 'path';
import { WEB_SERVER_DEFAULTS } from '../../../../shared/constants/webServer';

export interface WebServerAccess {
  baseUrl: string;
  token: string;
  artifactUrl: string;
  redactedArtifactUrl: string;
  syntheticResourceBasePath: string;
}

export function isPathWithinBase(targetPath: string, basePath: string): boolean {
  const relativePath = path.relative(basePath, targetPath);
  return relativePath === '' || (!relativePath.startsWith('..') && !path.isAbsolute(relativePath));
}

export function normalizeBaseUrl(value: string): string {
  return value.replace(/\/+$/, '');
}

export function buildWorkspaceFileUrl(baseUrl: string, filePath: string, token: string): string {
  const url = new URL(WEB_SERVER_DEFAULTS.WORKSPACE_FILE_PATH, normalizeBaseUrl(baseUrl));
  url.searchParams.set('path', filePath);
  url.searchParams.set('token', token);
  return url.href;
}

export function createWorkspaceResourceResolver(args: {
  artifactPath: string;
  access: WebServerAccess;
}): (url: string) => string | null {
  const artifactDir = path.dirname(path.resolve(args.artifactPath));
  const base = new URL(args.access.baseUrl);
  const syntheticBasePath = args.access.syntheticResourceBasePath;

  return (url: string): string | null => {
    let requestUrl: URL;
    try {
      requestUrl = new URL(url);
    } catch {
      return null;
    }

    if (requestUrl.origin !== base.origin) return null;
    if (requestUrl.pathname === WEB_SERVER_DEFAULTS.WORKSPACE_FILE_PATH) return null;
    const requestPath = decodeURIComponent(requestUrl.pathname);
    if (requestPath !== syntheticBasePath && !requestPath.startsWith(`${syntheticBasePath}/`)) {
      return null;
    }

    const relativeUrlPath = path.posix.relative(syntheticBasePath, requestPath);
    const resourcePath = path.resolve(artifactDir, relativeUrlPath);
    if (!isPathWithinBase(resourcePath, artifactDir)) return null;
    return buildWorkspaceFileUrl(args.access.baseUrl, resourcePath, args.access.token);
  };
}
