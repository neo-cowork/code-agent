import path from 'node:path';

export function sanitizeAttachmentName(raw: string): string {
  const normalized = raw.replace(/\\/g, '/').replace(/\0/g, '');
  const base = path.posix.basename(normalized);
  if (!base || base === '.' || base === '..' || base.includes('/') || base.includes('\\')) {
    return 'attachment';
  }
  return base;
}

function attachmentPath(dir: string, name: string): string {
  const safe = sanitizeAttachmentName(name);
  const resolvedDir = path.resolve(dir);
  const resolved = path.resolve(resolvedDir, safe);
  if (!resolved.startsWith(resolvedDir + path.sep)) {
    return path.join(resolvedDir, 'attachment');
  }
  return resolved;
}

export function uniqueAttachmentPath(dir: string, name: string, used: Set<string>): string {
  const first = attachmentPath(dir, name);
  if (!used.has(first)) {
    used.add(first);
    return first;
  }
  const parsed = path.parse(first);
  let index = 2;
  let candidate = path.join(parsed.dir, `${parsed.name}-${index}${parsed.ext}`);
  while (used.has(candidate)) {
    index += 1;
    candidate = path.join(parsed.dir, `${parsed.name}-${index}${parsed.ext}`);
  }
  used.add(candidate);
  return candidate;
}
