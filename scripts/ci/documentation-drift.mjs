// Keep this gate usable in the shallow, dependency-free repository-structure job.
import fs from 'node:fs';
import path from 'node:path';

const sourceMap = 'docs/architecture/source-map.md';
const architecturePage = /^docs\/architecture\/[^/]+\.md$/;
const sourcePath = /`((?:src|src-tauri|packages|scripts|tests|vercel-api)\/[\w./-]+)(?::\d+(?:-\d+)?)?`/g;
const localLink = /\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+"[^"]*")?\s*\)/g;
const linkedConstant = /\[`([a-zA-Z][a-zA-Z0-9_]+)(?:: | = )([\d_]+)`\]\(([^)]+\.ts)\)/g;

// Documentation convention: a linked numeric constant is a quotation of a
// TypeScript property. Match a complete literal, never a prefix or expression.
function constantMatches(source, name, value) {
  const declaration = new RegExp('^\\s*(?:export\\s+const\\s+)?' + name + '\\s*[:=]\\s*([0-9_]+)\\s*[,;]?\\s*(?://.*)?$', 'gm');
  const matches = [...source.matchAll(declaration)];
  return matches.length === 1 && matches[0][1].replaceAll('_', '') === value.replaceAll('_', '');
}

export function documentationDrift(root, files) {
  const errors = [];
  const domains = new Set();
  const documented = new Set();
  const known = new Set(files);
  // A macOS existsSync check alone accepts paths that fail on Linux.
  const directories = new Set(['.']);
  const present = target => (known.has(target) || directories.has(target.replace(/\/$/, '')))
    && fs.existsSync(path.join(root, target));
  const pages = new Set(['README.md', 'docs/ARCHITECTURE.md', sourceMap, 'packages/mobile/README.md']);
  for (const file of files) {
    for (let dir = path.posix.dirname(file); !directories.has(dir); dir = path.posix.dirname(dir)) {
      directories.add(dir);
    }
    if (architecturePage.test(file) || file === 'packages/internal/evaluation-center/README.md') pages.add(file);
    const domain = /^src\/host\/([^/]+)\//.exec(file);
    if (domain && !domains.has(domain[1]) && fs.existsSync(path.join(root, file))) domains.add(domain[1]);
  }

  for (const page of pages) {
    const filename = path.join(root, page);
    if (!fs.lstatSync(filename, { throwIfNoEntry: false })?.isFile()) {
      errors.push(`${page}: missing documentation page`);
      continue;
    }
    let fence;
    for (const [index, line] of fs.readFileSync(filename, 'utf8').split(/\r?\n/).entries()) {
      const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (fence) {
        if (marker?.startsWith(fence) && line.trim() === marker) fence = undefined;
        continue;
      }
      if (marker) {
        fence = marker;
        continue;
      }
      const report = message => errors.push(`${page}:${index + 1}: ${message}`);
      if (page === sourceMap) {
        const entry = /^\|\s*`([\w-]+)\/`\s*\|/.exec(line);
        if (entry) {
          documented.add(entry[1]);
          if (!domains.has(entry[1])) report(`obsolete src/host domain: ${entry[1]}`);
        }
      }
      for (const [, target] of line.matchAll(sourcePath)) {
        if (!target.endsWith('/') && !path.extname(target)) continue; // generated sidecars
        if (!present(target)) report(`stale source path: ${target}`);
      }
      // Exclude examples such as `nodes[](type)`, preserving code-formatted link labels.
      const prose = line.replace(/`[^`]*`/g, 'code');
      for (const [, angled, plain] of prose.matchAll(localLink)) {
        const raw = (angled ?? plain).split(/[?#]/, 1)[0];
        if (!raw || /^(?:[a-z][\w+.-]*:|\/\/)/i.test(raw)) continue;
        let target;
        try {
          target = decodeURIComponent(raw);
        } catch {
          report(`invalid link encoding: ${raw}`);
          continue;
        }
        const resolved = path.posix.join(path.posix.dirname(page), target);
        if (target.startsWith('/') || resolved === '..' || resolved.startsWith('../')) {
          report(`link escapes repository: ${raw}`);
        } else if (!present(resolved)) {
          report(`missing link target: ${raw}`);
        }
      }
      for (const [, name, value, target] of line.matchAll(linkedConstant)) {
        const file = path.posix.join(path.posix.dirname(page), target);
        if (!known.has(file) || !fs.lstatSync(path.join(root, file), { throwIfNoEntry: false })?.isFile()
          || !constantMatches(fs.readFileSync(path.join(root, file), 'utf8'), name, value)) {
          report(`verify documented constant ${name}: ${value} against ${file}`);
        }
      }
    }
  }
  for (const domain of domains) {
    if (!documented.has(domain)) errors.push(`${sourceMap}: document new src/host domain: ${domain}/`);
  }
  return errors;
}
