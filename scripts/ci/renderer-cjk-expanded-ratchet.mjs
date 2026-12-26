#!/usr/bin/env node
// Scope 4 compares source literals by file and nearest declaration. Only removals
// can be automated (--update-baseline). Exceptions require a reviewed reason.
// --init-baseline is reserved for the first scan or a scope migration.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import ts from 'typescript';
import { fileURLToPath } from 'node:url';

const scriptPath = fileURLToPath(import.meta.url);
const defaultRepoRoot = path.resolve(path.dirname(scriptPath), '../..');

const SCOPE_VERSION = 4;
const RENDERER_ROOT = 'src/renderer';
const LITERAL_ROOTS = [
  'src/shared/contract',
  'src/shared/constants',
  'src/shared/externalEngineManifest.ts',
  'src/host/diagnostics',
];
const DEFAULT_BASELINE_REL = 'scripts/ci/renderer-cjk-expanded-baseline.json';
const BASE_REF_ENV = 'RENDERER_CJK_RATCHET_BASE_REF';
const DEFAULT_BASE_REFS = ['origin/main', 'main'];

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);
// 汉字 + 中文标点（CJK 符号与标点区 \u3000-\u303f：、。「」等；全角形式区 \uff00-\uffef：：，（）；！？等）。
// 只有标点没有汉字的字面量同样算数：`：${label}` 这种拼接就是这么漏到英文界面的（FB-1497）。
const HAN_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef“”‘’]/u;

function toPosix(value) {
  return value.split(path.sep).join('/');
}

function isExcludedFile(relPosix, excludeI18n) {
  const parts = relPosix.split('/');
  const name = parts[parts.length - 1];
  if (parts.includes('__tests__') || parts.includes('node_modules')) return true;
  if (excludeI18n && parts.includes('i18n')) return true;
  if (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(name)) return true;
  if (/\.d\.[cm]?ts$/.test(name)) return true;
  return false;
}

function collectFiles(rootDir, subRoot, { excludeI18n }) {
  const absRoot = path.resolve(rootDir, subRoot);
  if (!fs.existsSync(absRoot)) {
    throw new Error(`扫描根不存在：${subRoot} (${absRoot})`);
  }
  const stat = fs.statSync(absRoot);
  if (stat.isFile()) {
    return [{ absPath: absRoot, relPosix: toPosix(path.relative(rootDir, absRoot)) }];
  }
  if (!stat.isDirectory()) {
    throw new Error(`扫描根既不是目录也不是文件：${subRoot} (${absRoot})`);
  }

  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
        if (excludeI18n && entry.name === 'i18n') continue;
        walk(fullPath);
      } else if (entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry.name))) {
        const relPosix = toPosix(path.relative(rootDir, fullPath));
        if (!isExcludedFile(relPosix, excludeI18n)) {
          out.push({ absPath: fullPath, relPosix });
        }
      }
    }
  };
  walk(absRoot);
  return out.sort((a, b) => a.relPosix.localeCompare(b.relPosix));
}

function formatParseDiagnostic(diagnostic, sourceFile) {
  const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n');
  if (typeof diagnostic.start !== 'number') return message;
  const { line, character } = sourceFile.getLineAndCharacterOfPosition(diagnostic.start);
  return `${line + 1}:${character + 1} ${message}`;
}

function parseSourceFile(absPath, relPosix) {
  const source = fs.readFileSync(absPath, 'utf8');
  const sourceFile = ts.createSourceFile(
    absPath,
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  const parseDiagnostics = sourceFile.parseDiagnostics ?? [];
  if (parseDiagnostics.length > 0 && !isExcludedFile(relPosix, true)) {
    const details = parseDiagnostics
      .slice(0, 5)
      .map((diagnostic) => formatParseDiagnostic(diagnostic, sourceFile))
      .join('\n  ');
    throw new Error(`TypeScript 解析失败：${relPosix}\n  ${details}`);
  }
  return sourceFile;
}

function isHanPlainString(node) {
  return (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && HAN_RE.test(node.text);
}

function isHanTemplate(node) {
  return ts.isTemplateExpression(node) &&
    (HAN_RE.test(node.head.text) || node.templateSpans.some((span) => HAN_RE.test(span.literal.text)));
}


function symbolOf(node) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (ts.isDeclaration(parent) && parent.name && !ts.isJsxAttribute(parent)) {
      return parent.name.getText();
    }
  }
  return '<module>';
}

function exempt(node) {
  const parent = node.parent;
  // Language dictionaries intentionally store Chinese copy in their zh branch.
  if (ts.isPropertyAssignment(parent) && parent.initializer === node && parent.name.text === 'zh') return true;
  // Regex syntax and the pattern argument parse input, not display strings.
  if (ts.isRegularExpressionLiteral(node)) return true;
  if (!ts.isCallExpression(parent) && !ts.isNewExpression(parent)) return false;
  const callee = parent.expression;
  if (ts.isIdentifier(callee) && callee.text === 'RegExp' && parent.arguments?.[0] === node) return true;
  // Diagnostic arguments go to developer logs, not the UI.
  if (!ts.isCallExpression(parent) || !parent.arguments.includes(node)) return false;
  if (!ts.isPropertyAccessExpression(callee) && !ts.isElementAccessExpression(callee)) return false;
  const receiver = callee.expression;
  return (ts.isIdentifier(receiver) || ts.isPropertyAccessExpression(receiver)) &&
    ['console', 'logger'].includes(ts.isIdentifier(receiver) ? receiver.text : receiver.name.text);
}

function keyOf({ file, symbol, literal }) {
  return JSON.stringify([file, symbol, literal]);
}

function scanFile(source, file, findings) {
  function visit(node) {
    if (node !== source && exempt(node)) return;
    if (isHanPlainString(node) || isHanTemplate(node) || (ts.isJsxText(node) && HAN_RE.test(node.text))) {
      const entry = { file, symbol: symbolOf(node), literal: node.getText(source) };
      const key = keyOf(entry);
      const previous = findings.get(key);
      if (previous) {
        previous.count++;
      } else {
        const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
        findings.set(key, { ...entry, count: 1, location: file + ':' + (line + 1) + ':' + (character + 1) });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}

// Follow value imports, re-exports and lazy imports. Renderer language modules
// can call shared formatters even though their own literals are excluded.
function importsOf(source) {
  const imports = new Set();
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const clause = node.importClause ?? node.exportClause;
      if (node.isTypeOnly || clause?.isTypeOnly) return;
      const bindings = clause?.namedBindings ?? clause;
      if (!clause?.name && bindings?.elements?.length && bindings.elements.every(e => e.isTypeOnly)) return;
      if (node.moduleSpecifier) imports.add(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.text === 'require') &&
      node.arguments.length && ts.isStringLiteralLike(node.arguments[0])) {
      imports.add(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return imports;
}

function scanAll(rootDir) {
  const findings = new Map();
  const roots = [];
  const files = new Set();
  const queue = new Set();
  const options = {
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    baseUrl: rootDir,
    paths: { '@/*': ['src/*'], '@shared/*': ['src/shared/*'] },
  };
  const cache = ts.createModuleResolutionCache(rootDir, name => name, options);
  for (const root of [RENDERER_ROOT, ...LITERAL_ROOTS]) {
    const sources = collectFiles(rootDir, root, { excludeI18n: root !== RENDERER_ROOT });
    const before = files.size;
    for (const { relPosix } of sources) {
      if (root === RENDERER_ROOT) queue.add(relPosix);
      if (!isExcludedFile(relPosix, true)) files.add(relPosix);
    }
    if (before === files.size) throw new Error(`扫描 0 个源文件：${root}`);
    roots.push(`${root}=${files.size - before}`);
  }

  const shared = [];
  // Set iteration includes newly discovered dependencies, once even in cycles.
  for (const file of queue) {
    const abs = path.join(rootDir, file);
    const source = parseSourceFile(abs, file);
    if (file.startsWith('src/shared/')) {
      if (!files.has(file)) shared.push(file);
      files.add(file);
    }
    if (files.has(file)) scanFile(source, file, findings);
    for (const spec of importsOf(source)) {
      if (!/^(?:\.|@shared\/|@\/shared\/)/.test(spec)) continue;
      const resolved = ts.resolveModuleName(spec, abs, options, ts.sys, cache).resolvedModule;
      if (!resolved) continue;
      const dep = toPosix(path.relative(rootDir, resolved.resolvedFileName));
      if (dep.startsWith('src/shared/') && SOURCE_EXTENSIONS.has(path.extname(dep)) &&
          !isExcludedFile(dep, true)) queue.add(dep);
    }
  }
  for (const file of files) {
    if (!queue.has(file)) scanFile(parseSourceFile(path.join(rootDir, file), file), file, findings);
  }
  console.log(`[renderer-cjk-expanded-ratchet] 口径 ${SCOPE_VERSION}，扫描 ${files.size} 个源文件（${roots.join(', ')}, derived=${shared.length}）`);
  console.log('Derived shared files beyond fixed roots: ' + shared.sort().join(', '));
  if (!findings.size) throw new Error('命中 0 个 CJK 字面量；扫描器或口径可能已失效');
  return findings;
}

function parseBaseline(jsonText, baselinePath) {
  const parsed = JSON.parse(jsonText);
  const scopeVersion = parsed.scopeVersion ?? 1;
  if (parsed.schemaVersion === 1 && Number.isInteger(scopeVersion) && scopeVersion > 0 && scopeVersion < SCOPE_VERSION) {
    return { scopeVersion };
  }
  if (parsed.schemaVersion !== 2 || scopeVersion !== SCOPE_VERSION || !Array.isArray(parsed.entries)) {
    throw new Error(`基线格式无效：${baselinePath}`);
  }
  const entries = new Map();
  for (const entry of parsed.entries) {
    const { file, symbol, literal, status, count = 1, reason, ...rest } = entry;
    const key = keyOf(entry);
    if (![file, symbol, literal].every(x => typeof x === 'string' && x.trim()) ||
        !['todo', 'exempt'].includes(status) || !Number.isSafeInteger(count) || count < 1 ||
        Object.keys(rest).length || entries.has(key)) {
      throw new Error('基线条目无效或重复：' + key);
    }
    if (status === 'exempt' && (typeof reason !== 'string' || !reason.trim())) {
      throw new Error('例外必须提供非空 reason：' + key);
    }
    if (status === 'todo' && reason !== undefined) throw new Error('todo 不允许 reason：' + key);
    entries.set(key, { ...entry, count });
  }
  return { scopeVersion, entries };
}

function readBaseline(baselinePath) {
  if (!fs.existsSync(baselinePath)) {
    throw new Error(`基线文件不存在：${baselinePath}`);
  }
  return parseBaseline(fs.readFileSync(baselinePath, 'utf8'), baselinePath);
}

function runGit(repoRoot, args) {
  return spawnSync('git', ['-C', repoRoot, ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}

// 已提交的基线：与 origin/main 的 merge-base 上那一份；那里还没有基线文件（本门首次引入的分支）
// 或扫描口径不同的时候退到 HEAD。两处都没有可比基线 = 首次初始化/扩围。跳过原因不静默。
function readCommittedBaseline(repoRoot, baselinePath) {
  const topLevel = runGit(repoRoot, ['rev-parse', '--show-toplevel']);
  if (topLevel.error || topLevel.status !== 0) {
    if (topLevel.error || fs.existsSync(path.join(repoRoot, '.git'))) throw new Error('无法确定 git 工作树');
    return { skipped: '不在 git 工作树内' };
  }
  const relPath = toPosix(path.relative(fs.realpathSync(topLevel.stdout.trim()), fs.realpathSync(baselinePath)));
  if (relPath.startsWith('../') || path.isAbsolute(relPath)) {
    throw new Error('基线文件不在仓库内');
  }

  const configured = process.env[BASE_REF_ENV];
  const candidates = configured ? [configured] : DEFAULT_BASE_REFS;
  let mergeBase = '';
  for (const candidate of candidates) {
    const result = runGit(repoRoot, ['merge-base', 'HEAD', candidate]);
    if (result.status === 0 && result.stdout.trim()) {
      mergeBase = result.stdout.trim();
      break;
    }
  }
  if (!mergeBase) {
    throw new Error(
      `无法解析比较基点（试过 ${candidates.join(' / ')}）；` +
      `设置 ${BASE_REF_ENV} 或确保 origin/main / main 可用（浅克隆先 git fetch --unshallow）`,
    );
  }

  const skippedScopes = [];
  for (const ref of [mergeBase, 'HEAD']) {
    const shown = runGit(repoRoot, ['show', `${ref}:${relPath}`]);
    if (shown.status !== 0) {
      const tracked = runGit(repoRoot, ['ls-tree', ref, '--', relPath]);
      if (tracked.status !== 0 || tracked.stdout.trim()) throw new Error('无法读取已提交的基线：' + ref);
      continue;
    }
    const label = ref === 'HEAD' ? 'HEAD' : ref.slice(0, 9);
    const committed = parseBaseline(shown.stdout, `${label}:${relPath}`);
    if (committed.scopeVersion !== SCOPE_VERSION) {
      skippedScopes.push(`已提交的基线（${label}）按口径 ${committed.scopeVersion} 录制，当前口径 ${SCOPE_VERSION}`);
      continue;
    }
    return { label, entries: committed.entries };
  }
  return {
    skipped: skippedScopes.length > 0
      ? `${skippedScopes.join('；')}；口径升级后的重录不与旧基线逐条比对`
      : `比较基点 ${mergeBase.slice(0, 9)} 与 HEAD 都还没有已提交的基线（首次引入）`,
  };
}

function parseCliArgs(argv) {
  let repoRoot = defaultRepoRoot;
  let baselineArg = DEFAULT_BASELINE_REL;
  let updateBaseline = false;
  let initBaseline = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--update-baseline') {
      updateBaseline = true;
    } else if (arg === '--init-baseline') {
      initBaseline = true;
    } else if (arg === '--repo-root') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('--repo-root 需要目录参数');
      repoRoot = path.resolve(next);
      i += 1;
    } else if (arg === '--baseline') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('--baseline 需要文件路径参数');
      baselineArg = next;
      i += 1;
    } else {
      throw new Error(`不支持的参数：${arg}`);
    }
  }

  const baselinePath = path.isAbsolute(baselineArg)
    ? baselineArg
    : path.resolve(repoRoot, baselineArg);

  return { repoRoot, baselinePath, updateBaseline, initBaseline };
}


function writeBaseline(baselinePath, findings, previous) {
  const entries = [...findings.keys()].sort().map(key => {
    const { file, symbol, literal, count } = findings.get(key);
    const { status = 'todo', reason } = previous?.get(key) ?? {};
    return { file, symbol, literal, status, reason, count: count > 1 ? count : undefined };
  });
  fs.mkdirSync(path.dirname(baselinePath), { recursive: true });
  fs.writeFileSync(baselinePath, JSON.stringify({ schemaVersion: 2, scopeVersion: SCOPE_VERSION, entries }, null, 2) + '\n');
}

function checkCommitted(entries, committed, errors) {
  if (committed.skipped) {
    console.log('未做手工上调比对：' + committed.skipped);
    return;
  }
  for (const [key, entry] of entries) {
    const old = committed.entries.get(key);
    if (old?.status === entry.status && entry.count <= old.count) continue;
    if (entry.status === 'exempt' && old?.status !== 'todo') {
      console.log(`例外上调：${key} reason=${entry.reason}`);
    } else {
      errors.push(`基线被手工上调（对比 ${committed.label}）或更改状态：${key}；todo 只允许删除，请使用 src/renderer/i18n/`);
    }
  }
}

function runCli() {
  try {
    const { repoRoot, baselinePath, updateBaseline, initBaseline } = parseCliArgs(process.argv.slice(2));
    const findings = scanAll(repoRoot);
    if (initBaseline) {
      if (fs.existsSync(baselinePath) && readBaseline(baselinePath).scopeVersion === SCOPE_VERSION) {
        throw new Error('禁止 --init-baseline 覆盖，清理后请用 --update-baseline');
      }
      writeBaseline(baselinePath, findings);
      console.log(`已初始化基线：${findings.size} 条`);
      return;
    }
    const { scopeVersion, entries } = readBaseline(baselinePath);
    if (scopeVersion !== SCOPE_VERSION) {
      throw new Error(`基线按口径 ${scopeVersion} 录制，脚本当前口径 ${SCOPE_VERSION}，请用 --init-baseline 重录`);
    }
    const errors = [];
    checkCommitted(entries, readCommittedBaseline(repoRoot, baselinePath), errors);
    for (const [key, hit] of findings) {
      const allowed = entries.get(key)?.count ?? 0;
      if (hit.count > allowed) {
        errors.push(`${hit.location} [${hit.symbol}] ${hit.literal.replace(/\r?\n/g, '\\n')} current=${hit.count} > baseline=${allowed} 请移入 src/renderer/i18n/`);
      }
    }
    const removed = { todo: 0, exempt: 0 };
    for (const [key, entry] of entries) {
      const current = findings.get(key)?.count ?? 0;
      if (current >= entry.count) continue;
      removed[entry.status] += entry.count - current;
      if (!updateBaseline) {
        errors.push(`基线过期：${key} status=${entry.status} current=${current} < baseline=${entry.count} 请用 --update-baseline`);
      }
    }
    if (errors.length) {
      if (updateBaseline) errors.unshift('--update-baseline 拒绝上调基线或新增命中文件');
      throw new Error(errors.join('\n'));
    }
    if (updateBaseline) {
      writeBaseline(baselinePath, findings, entries);
      console.log(`Removed baseline occurrences: todo=${removed.todo}, exempt=${removed.exempt}`);
    }
    console.log(`[renderer-cjk-expanded-ratchet] ✓ ${findings.size} 条与基线一致`);
  } catch (error) {
    console.error(`[renderer-cjk-expanded-ratchet] ✗ ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  runCli();
}
