#!/usr/bin/env node
// ============================================================================
// host-user-copy-cjk-ratchet — src/host 用户可见文案 CJK 字面量棘轮
// ============================================================================
//
// N-FIX-EN-HOST-ZH-COPY-SYSTEMIC 扫描口径（与 host-user-copy-cjk-ratchet 同构，基线独立）：
//   - 扫描根：src/host/**/*.{ts,tsx}（排除 __tests__/、*.test.*、*.spec.*、*.d.ts、i18n/、
//     src/host/prompts/** 与 *.schema.ts 工具 schema——二者是模型可见文本，不是用户文案）。注释不是字面量节点，天然不计。
//   - 计数目标（TypeScript AST）：含 CJK 的字符串 / 无替换模板 / 带替换模板，且是
//       · 用户可见属性的初始值：error / message / summary / title / label / body / reason /
//         description / text / hint（属性名为标识符或字符串键；初始值外层的括号、as、! 会剥掉）；
//       · 或 `throw new XxxError(...)` 的实参（构造器名以 Error 结尾，含 Error 本身）；
//       · metadata.agentRecoveryNotice 消息的 content，及按函数名跨文件匹配的转发参数位。
//     三元/|| 兜底的分支、变量、嵌套调用里的字符串不计。
//   - 基线：scripts/ci/host-user-copy-cjk-baseline.json（按文件计数，只降不升；例外写成
//     { count, reason }；不支持行内豁免注释）。迁移方式：zh/en 目录放 src/shared/i18n/，
//     host 侧用 getHostUiLocale()（src/host/config/hostUiLocale.ts）取当前语言。
//   - 其余语义同 renderer 棘轮：基线外文件命中即红；计数低于基线（基线过期）也红，须
//     --update-baseline 收紧；手工上调对比 origin/main merge-base（比较基点可由
//     HOST_USER_COPY_RATCHET_BASE_REF 指定）；0 文件/0 命中/解析失败/基线损坏均非零退出。
// ============================================================================

import {
  baselineArgs, migrateShards, readBaseline, readCommittedBaseline, writeBaseline,
} from './lib/cjk-baseline-shards.mjs';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import ts from 'typescript';
import { fileURLToPath } from 'node:url';

const scriptPath = fileURLToPath(import.meta.url);
const defaultRepoRoot = path.resolve(path.dirname(scriptPath), '..', '..');

const HOST_ROOT = 'src/host';
const PROMPTS_PREFIX = 'src/host/prompts/';
// 工具 schema（*.schema.ts）的 description 是写给模型看的工具说明（含中文示例短语），不是用户文案，
// 与 prompts/ 同属模型可见文本，整体排除；用户可见文案落在工具实现与 IPC 里，仍计数。
const TOOL_SCHEMA_RE = /\.schema\.ts$/;
const USER_COPY_KEYS = new Set([
  'error', 'message', 'summary', 'title', 'label', 'body', 'reason', 'description', 'text', 'hint',
]);
const DEFAULT_BASELINE_REL = 'scripts/ci/host-user-copy-cjk-baseline.json';
const KIND = 'host-user-copy';

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx']);
const HAN_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u;

function toPosix(value) {
  return value.split(path.sep).join('/');
}

function isExcludedFile(relPosix, excludeI18n) {
  const parts = relPosix.split('/');
  const name = parts[parts.length - 1];
  if (parts.includes('__tests__') || parts.includes('node_modules')) return true;
  if (excludeI18n && parts.includes('i18n')) return true;
  if (/\.(?:test|spec)\.(?:ts|tsx)$/.test(name)) return true;
  if (name.endsWith('.d.ts')) return true;
  return false;
}

function collectFiles(rootDir, subRoot, { excludeI18n }) {
  const absRoot = path.resolve(rootDir, subRoot);
  if (!fs.existsSync(absRoot)) {
    throw new Error(`扫描根不存在：${subRoot} (${absRoot})`);
  }
  const stat = fs.statSync(absRoot);
  if (!stat.isDirectory()) {
    throw new Error(`扫描根不是目录：${subRoot} (${absRoot})`);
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
    absPath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const parseDiagnostics = sourceFile.parseDiagnostics ?? [];
  if (parseDiagnostics.length > 0) {
    const details = parseDiagnostics
      .slice(0, 5)
      .map((diagnostic) => formatParseDiagnostic(diagnostic, sourceFile))
      .join('\n  ');
    throw new Error(`TypeScript 解析失败：${relPosix}\n  ${details}`);
  }
  return sourceFile;
}

function makeFinding(sourceFile, relPosix, node, kind) {
  const start = node.getStart(sourceFile);
  const { line, character } = sourceFile.getLineAndCharacterOfPosition(start);
  const preview = node.getText(sourceFile).replace(/\s+/g, ' ').trim().slice(0, 140);
  return {
    file: relPosix,
    line: line + 1,
    column: character + 1,
    kind,
    preview,
  };
}

function isHanPlainString(node) {
  return (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && HAN_RE.test(node.text);
}

function isHanTemplate(node) {
  return ts.isTemplateExpression(node) &&
    (HAN_RE.test(node.head.text) || node.templateSpans.some((span) => HAN_RE.test(span.literal.text)));
}

function unwrap(node) {
  let cur = node;
  while (
    cur &&
    (ts.isParenthesizedExpression(cur) || ts.isAsExpression(cur) || ts.isNonNullExpression(cur) ||
      ts.isSatisfiesExpression(cur))
  ) {
    cur = cur.expression;
  }
  return cur;
}

function propertyKeyName(name) {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) {
    return name.text;
  }
  return undefined;
}

function isHanCopy(node) {
  return node !== undefined && (isHanPlainString(node) || isHanTemplate(node));
}

function objectValue(object, key) {
  const prop = object.properties.find((p) =>
    (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && propertyKeyName(p.name) === key);
  return prop && unwrap(prop.initializer ?? prop.name);
}

function registerForwarder(object, content, forwarders) {
  const fn = ts.findAncestor(object, ts.isFunctionLike);
  if (!fn) return;
  const name = ts.isVariableDeclaration(fn.parent) ? fn.parent.name : fn.name;
  if (!name || !ts.isIdentifier(name)) return;

  // 两种转发：content 简写或显式赋值，以及带文件名前缀的模板插值。
  const parts = ts.isTemplateExpression(content)
    ? content.templateSpans.map((span) => unwrap(span.expression))
    : [content];
  const params = fn.parameters.filter((p) => !ts.isIdentifier(p.name) || p.name.text !== 'this');
  params.forEach((param, index) => {
    if (!ts.isIdentifier(param.name)) return;
    if (!parts.some((part) => ts.isIdentifier(part) && part.text === param.name.text)) return;
    if (!forwarders.has(name.text)) forwarders.set(name.text, new Set());
    forwarders.get(name.text).add(index);
  });
}

function scanHostFile(sourceFile, relPosix, notices) {
  const findings = [];
  const visit = (node) => {
    if (ts.isObjectLiteralExpression(node)) {
      const metadata = objectValue(node, 'metadata');
      if (metadata && ts.isObjectLiteralExpression(metadata) && objectValue(metadata, 'agentRecoveryNotice')) {
        notices.objects++;
        const content = objectValue(node, 'content');
        if (isHanCopy(content)) findings.push(makeFinding(sourceFile, relPosix, content, 'recovery-notice'));
        if (content) registerForwarder(node, content, notices.forwarders);
      }
    } else if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      // 调用文件可能先于声明文件。只缓存字面量的位置和预览，不保留整棵 AST。
      node.arguments.forEach((arg, index) => {
        const value = unwrap(arg);
        if (isHanCopy(value)) {
          notices.calls.push({
            name: node.expression.text, index,
            finding: makeFinding(sourceFile, relPosix, value, 'recovery-notice'),
          });
        }
      });
    } else if (ts.isPropertyAssignment(node)) {
      const key = propertyKeyName(node.name);
      const value = unwrap(node.initializer);
      if (key && USER_COPY_KEYS.has(key) && isHanCopy(value)) {
        findings.push(makeFinding(sourceFile, relPosix, value, `property:${key}`));
      }
    } else if (
      ts.isThrowStatement(node) &&
      node.expression &&
      ts.isNewExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text.endsWith('Error')
    ) {
      for (const arg of node.expression.arguments ?? []) {
        const value = unwrap(arg);
        if (isHanCopy(value)) findings.push(makeFinding(sourceFile, relPosix, value, 'throw'));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return findings;
}

function scanAll(rootDir) {
  const hostFiles = collectFiles(rootDir, HOST_ROOT, { excludeI18n: true })
    .filter((f) => !f.relPosix.startsWith(PROMPTS_PREFIX) && !TOOL_SCHEMA_RE.test(f.relPosix));
  if (hostFiles.length === 0) {
    throw new Error(`扫描 0 个源文件：${HOST_ROOT}`);
  }

  const findingsByFile = new Map();
  const notices = { objects: 0, forwarders: new Map(), calls: [] };
  let totalTargets = 0;
  for (const { absPath, relPosix } of hostFiles) {
    const sourceFile = parseSourceFile(absPath, relPosix);
    const findings = scanHostFile(sourceFile, relPosix, notices);
    if (findings.length > 0) {
      findingsByFile.set(relPosix, findings);
      totalTargets += findings.length;
    }
  }
  for (const { name, index, finding } of notices.calls) {
    if (!notices.forwarders.get(name)?.has(index)) continue;
    if (!findingsByFile.has(finding.file)) findingsByFile.set(finding.file, []);
    findingsByFile.get(finding.file).push(finding);
    totalTargets++;
  }
  console.log(`[host-user-copy-cjk-ratchet] recovery-notice objects=${notices.objects} forwarders=${notices.forwarders.size}`);
  if (totalTargets === 0) {
    throw new Error(`扫描 ${hostFiles.length} 个源文件但命中 0 个 CJK 用户文案字面量；扫描器或口径可能已失效`);
  }
  return {
    totalScannedCount: hostFiles.length,
    totalTargets,
    findingsByFile,
  };
}

function formatFindingLines(findings, limit = 40) {
  const lines = [];
  if (findings.length > limit) {
    const head = Math.floor(limit / 2);
    const tail = limit - head;
    for (const f of findings.slice(0, head)) {
      lines.push(`  ${f.file}:${f.line}:${f.column} [${f.kind}] ${f.preview}`);
    }
    lines.push(`  …省略中间 ${findings.length - limit} 处…`);
    for (const f of findings.slice(-tail)) {
      lines.push(`  ${f.file}:${f.line}:${f.column} [${f.kind}] ${f.preview}`);
    }
    return lines.join('\n');
  }
  for (const f of findings) {
    lines.push(`  ${f.file}:${f.line}:${f.column} [${f.kind}] ${f.preview}`);
  }
  return lines.join('\n');
}

function runCli() {
  try {
    const options = baselineArgs(process.argv.slice(2), defaultRepoRoot, DEFAULT_BASELINE_REL);
    const { repoRoot, baselinePath, updateBaseline, initBaseline, allowStale } = options;
    if (options.migrate) return migrateShards(KIND, baselinePath);
    const report = scanAll(repoRoot);

    if (initBaseline) {
      if (fs.existsSync(baselinePath)) {
        throw new Error(`基线已存在，禁止 --init-baseline 覆盖：${baselinePath}（下调请用 --update-baseline）`);
      }
      const initialEntries = new Map();
      for (const [file, findings] of report.findingsByFile.entries()) {
        initialEntries.set(file, findings.length);
      }
      writeBaseline(KIND, baselinePath, initialEntries, options);
      console.log(`[host-user-copy-cjk-ratchet] 已初始化基线：${initialEntries.size} 个文件，${report.totalTargets} 处命中`);
      return;
    }

    const baseline = readBaseline(KIND, baselinePath);
    const countOf = value => value?.count ?? value ?? 0;
    const baselineTotal = [...baseline.entries.values()].reduce((sum, entry) => sum + countOf(entry), 0);

    console.log(
      `[host-user-copy-cjk-ratchet] 扫描 ${report.totalScannedCount} 个源文件` +
      `（${HOST_ROOT}，不含 prompts/）`,
    );

    const allFiles = [...new Set([...baseline.entries.keys(), ...report.findingsByFile.keys()])]
      .sort((a, b) => a.localeCompare(b));

    for (const file of allFiles) {
      const current = report.findingsByFile.get(file)?.length ?? 0;
      const base = countOf(baseline.entries.get(file));
      console.log(`[host-user-copy-cjk-ratchet]   ${file}: current=${current} baseline=${base}`);
    }

    console.log(
      `[host-user-copy-cjk-ratchet] 汇总：files=${report.findingsByFile.size}/${baseline.entries.size} ` +
      `targets=${report.totalTargets}/${baselineTotal}`,
    );

    const regressions = [];
    const regressionFindings = [];
    const lowered = [];

    for (const file of allFiles) {
      const findings = report.findingsByFile.get(file) ?? [];
      const current = findings.length;
      const baseEntry = baseline.entries.get(file);
      const base = countOf(baseEntry);

      if (current > base) {
        regressions.push({ file, current, base });
        regressionFindings.push(...findings);
      } else if (current < base) {
        lowered.push({ file, current, base });
      }
    }

    if (regressions.length > 0) {
      const summary = regressions
        .map((r) => `  ${r.file}: current=${r.current} > baseline=${r.base} (+${r.current - r.base})`)
        .join('\n');
      const actionHint = updateBaseline
        ? '--update-baseline 拒绝上调基线或新增命中文件；请将新增中文迁入 src/shared/i18n/ 的 zh/en 目录。'
        : '新增 host 用户文案中文必须迁入 src/shared/i18n/ 的 zh/en 目录并用 getHostUiLocale() 取语言，禁止硬编码。';
      throw new Error(
        `检测到 ${regressions.length} 个文件超出 CJK 字面量棘轮基线：\n${summary}\n` +
        `${actionHint}\n命中位置：\n${formatFindingLines(regressionFindings)}`,
      );
    }

    const committed = readCommittedBaseline(KIND, repoRoot, baselinePath);
    if (committed.skipped) {
      console.log(`[host-user-copy-cjk-ratchet] 未做手工上调比对：${committed.skipped}`);
    } else {
      const raised = [];
      const reasoned = [];
      for (const [file, entry] of baseline.entries.entries()) {
        const committedCount = countOf(committed.entries.get(file));
        const count = countOf(entry);
        if (count <= committedCount) continue;
        const legacyException = !baseline.sharded && !committed.sharded && !committedCount && entry.reason;
        (legacyException ? reasoned : raised).push({ file, count, committedCount, reason: entry.reason });
      }
      for (const r of reasoned) {
        console.log(
          `[host-user-copy-cjk-ratchet] 例外上调（对比 ${committed.label}）：` +
          `${r.file} ${r.committedCount} → ${r.count}，reason=${r.reason}`,
        );
      }
      if (raised.length > 0) {
        const summary = raised
          .map((r) => `  ${r.file}: 已提交基线=${r.committedCount} → 工作区基线=${r.count}`)
          .join('\n');
        throw new Error(
          `基线被手工上调（对比 ${committed.label}），${raised.length} 个条目：\n${summary}\n` +
          '基线只降不升：把新增中文迁入 src/shared/i18n/ 目录后还原这些条目。',
        );
      }
    }

    if (updateBaseline) {
      const nextEntries = new Map();
      for (const [file, baseEntry] of baseline.entries.entries()) {
        const current = report.findingsByFile.get(file)?.length ?? 0;
        if (current > 0) {
          nextEntries.set(file, baseEntry.reason ? { count: current, reason: baseEntry.reason } : current);
        }
      }
      writeBaseline(KIND, baselinePath, nextEntries, baseline);
      console.log(
        `[host-user-copy-cjk-ratchet] ✓ 已下调基线：下调 ${lowered.length} 个文件，` +
        `当前 ${nextEntries.size} 个文件 / ${report.totalTargets} 处命中`,
      );
      return;
    }

    if (lowered.length > 0) {
      const summary = lowered
        .map((l) => `  ${l.file}: current=${l.current} < baseline=${l.base}`)
        .join('\n');
      if (allowStale) {
        console.log(`[host-user-copy-cjk-ratchet] 基线过期，待收紧 (pending tightening)：\n${summary}`);
        return;
      }
      throw new Error(
        `基线过期：${lowered.length} 个文件的实际计数低于基线（共 ${baselineTotal - report.totalTargets} 处）：\n${summary}\n` +
        '运行 node scripts/ci/host-user-copy-cjk-ratchet.mjs --update-baseline 把基线收紧到实际值并一并提交；' +
        '基线不允许比现状高（手工改大数字同样会落到这里）。',
      );
    }
    console.log('[host-user-copy-cjk-ratchet] ✓ 等于基线，通过（未新增）');
  } catch (error) {
    console.error(`[host-user-copy-cjk-ratchet] ✗ ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  runCli();
}
