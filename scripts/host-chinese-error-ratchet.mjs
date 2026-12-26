#!/usr/bin/env node
// ============================================================================
// host-chinese-error-ratchet — host 用户文案 error 字面量棘轮
// ============================================================================
//
// 聊天恢复提示（agentRecoveryNotice）由 scripts/ci/host-user-copy-cjk-ratchet.mjs 检查。
// P2 扫描口径（2026-08-08，基于 origin/main 2498aa02b 实测）：
//   - 扫描 src/host/tools/**/*.{ts,tsx} 与 src/host/memory/**/*.{ts,tsx}。
//   - 排除 __tests__、*.test.*、*.spec.*、*.d.ts；这些不是发行版 host 实现。
//   - 用 TypeScript parser 找对象属性名为 error / 'error' / ['error'] 的
//     PropertyAssignment；只要它的 initializer 子树含至少一个汉字字符串片段，就计 1 个目标。
//   - 字符串、无插值模板串、带插值模板串，以及 `upstreamError || '中文兜底'` 这类
//     组合表达式都覆盖。一个 error 属性即使含多个中文片段仍只计 1，避免改写句子拆分方式
//     造成无业务意义的计数抖动。
//
// 误报边界：initializer 内嵌的回调、对象或函数调用参数若含中文，也会归到外层 error；
// 这是有意偏保守，新增时应人工确认该中文是否真的不会进入 error。
// 漏报边界：间接引用常量（error: SOME_MESSAGE）、变量赋值、throw new Error(...)、运行时
// 拼出的中文，以及 src/host 其他目录不在 error 属性棘轮口径内。P2 只锁事实源点名的
// tools + memory `error:` 字面量，不把它扩成 P3 长尾迁移或全 host 文案治理。
//
// 同步通道桥专项（零容忍，独立于上面的 146 基线）：解析 src/host/channels/channelAgentBridge.ts
// 的 handleSyncMessage，识别封装 responseCallback.sendText/sendMessage 的本地 send helper，
// 扫描这些 helper 调用与直接 sendText 调用的实参；字符串、无插值模板串、带插值模板串中
// 出现汉字即失败。它只堵同步桥两条兜底出站回复回潮，不扫描入站 orchestrator.sendMessage，
// 也不要求把旧 error 属性基线一起清零。
//
// Fail loud：扫描 0 文件、0 目标、任一文件解析失败、根路径配置失效或 TypeScript parser
// 无法加载都会非零退出。低于基线时只提示、不要求本卡下调：基线调整由队列基线单统一处理，
// 单卡未删中文 error 文案时不要改动基线。BASELINE_MAX 只能降，不能升。
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import ts from 'typescript';
import { fileURLToPath } from 'node:url';

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(scriptPath), '..');

export const SCAN_ROOTS = ['src/host/tools', 'src/host/memory'];
export const BASELINE_MAX = 146;
export const CHANNEL_BRIDGE_FILE = 'src/host/channels/channelAgentBridge.ts';

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx']);
const HAN_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u;

function toPosix(value) {
  return value.split(path.sep).join('/');
}

function isExcluded(filePath) {
  const posix = toPosix(filePath);
  const name = path.basename(filePath);
  return (
    posix.includes('/__tests__/') ||
    /\.(?:test|spec)\.(?:ts|tsx)$/.test(name) ||
    name.endsWith('.d.ts')
  );
}

function collectFiles(root, files) {
  if (!fs.existsSync(root)) {
    throw new Error(`扫描根不存在：${root}`);
  }
  const stat = fs.statSync(root);
  if (!stat.isDirectory()) {
    throw new Error(`扫描根不是目录：${root}`);
  }

  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const fullPath = path.join(root, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__') continue;
      collectFiles(fullPath, files);
    } else if (
      entry.isFile() &&
      SOURCE_EXTENSIONS.has(path.extname(entry.name)) &&
      !isExcluded(fullPath)
    ) {
      files.add(fullPath);
    }
  }
}

function staticPropertyName(name) {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  if (ts.isComputedPropertyName(name) && ts.isStringLiteralLike(name.expression)) {
    return name.expression.text;
  }
  return undefined;
}

function expressionContainsHanLiteral(expression) {
  let matched = false;
  const visit = (node) => {
    if (matched) return;
    if (
      (ts.isStringLiteralLike(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node)) &&
      HAN_RE.test(node.text)
    ) {
      matched = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(expression);
  return matched;
}

function formatParseDiagnostic(diagnostic, sourceFile) {
  const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n');
  if (typeof diagnostic.start !== 'number') return message;
  const { line, character } = sourceFile.getLineAndCharacterOfPosition(diagnostic.start);
  return `${line + 1}:${character + 1} ${message}`;
}


function staticNameText(name) {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  return undefined;
}

function callTargetsOutboundSendMethod(node) {
  return ts.isCallExpression(node)
    && ts.isPropertyAccessExpression(node.expression)
    && (node.expression.name.text === 'sendText' || node.expression.name.text === 'sendMessage');
}

function collectOutboundSendHelpers(handleSyncMethod) {
  const helpers = new Set();
  const visit = (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
    ) {
      let wrapsOutboundSend = false;
      const inspect = (candidate) => {
        if (callTargetsOutboundSendMethod(candidate)) wrapsOutboundSend = true;
        if (!wrapsOutboundSend) ts.forEachChild(candidate, inspect);
      };
      inspect(node.initializer);
      if (wrapsOutboundSend) helpers.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  if (handleSyncMethod.body) visit(handleSyncMethod.body);
  return helpers;
}

function isSynchronousBridgeSendCall(node, helpers) {
  if (!ts.isCallExpression(node)) return false;
  if (ts.isIdentifier(node.expression)) return helpers.has(node.expression.text);
  return ts.isPropertyAccessExpression(node.expression)
    && node.expression.name.text === 'sendText';
}

function parseSingleSource(rootDir, relFile) {
  const file = path.resolve(rootDir, relFile);
  if (!fs.existsSync(file)) {
    throw new Error(`同步通道桥文件不存在：${relFile}`);
  }
  const source = fs.readFileSync(file, 'utf8');
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const parseDiagnostics = sourceFile.parseDiagnostics ?? [];
  if (parseDiagnostics.length > 0) {
    const details = parseDiagnostics
      .slice(0, 5)
      .map((diagnostic) => formatParseDiagnostic(diagnostic, sourceFile))
      .join('\n  ');
    throw new Error(`TypeScript 解析失败：${relFile}\n  ${details}`);
  }
  return sourceFile;
}

export function scanChannelBridgeHanSendLiterals(options = {}) {
  const rootDir = path.resolve(options.repoRoot ?? repoRoot);
  const relFile = options.bridgeFile ?? CHANNEL_BRIDGE_FILE;
  const sourceFile = parseSingleSource(rootDir, relFile);

  let handleSyncMethod;
  const findMethod = (node) => {
    if (handleSyncMethod) return;
    if (
      ts.isMethodDeclaration(node) &&
      staticNameText(node.name) === 'handleSyncMessage'
    ) {
      handleSyncMethod = node;
      return;
    }
    ts.forEachChild(node, findMethod);
  };
  findMethod(sourceFile);
  if (!handleSyncMethod?.body) {
    throw new Error(`同步通道桥缺少 handleSyncMessage 方法体：${relFile}`);
  }

  const sendHelpers = collectOutboundSendHelpers(handleSyncMethod);
  if (sendHelpers.size === 0) {
    throw new Error(`同步通道桥缺少封装 responseCallback.sendText/sendMessage 的出站 send helper：${relFile}`);
  }

  const findings = [];
  let sendCallCount = 0;
  const visit = (node) => {
    if (isSynchronousBridgeSendCall(node, sendHelpers)) {
      sendCallCount += 1;
      const hanArgument = node.arguments?.find((argument) => expressionContainsHanLiteral(argument));
      if (hanArgument) {
        const { line, character } = sourceFile.getLineAndCharacterOfPosition(hanArgument.getStart(sourceFile));
        findings.push({
          file: relFile,
          line: line + 1,
          column: character + 1,
          preview: hanArgument.getText(sourceFile).replace(/\s+/g, ' ').slice(0, 180),
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(handleSyncMethod.body);

  if (sendCallCount === 0) {
    throw new Error(`同步通道桥 handleSyncMessage 内扫描到 0 个出站 send 调用；扫描器或口径可能已失效：${relFile}`);
  }

  return {
    file: relFile,
    sendCallCount,
    helperCount: sendHelpers.size,
    findings,
  };
}

export function assertChannelBridgeNoHanSendLiterals(report) {
  if (!Number.isInteger(report.sendCallCount) || report.sendCallCount <= 0) {
    throw new Error(`同步通道桥出站 send 扫描计数无效：${String(report.sendCallCount)}`);
  }
  if (report.findings.length > 0) {
    const sample = report.findings
      .slice(0, 20)
      .map((finding) => `  ${finding.file}:${finding.line}:${finding.column}\t${finding.preview}`)
      .join('\n');
    throw new Error(
      `同步通道桥出站 send 调用含内联中文文案 ${report.findings.length} 处（baseline=0）\n` +
      `两处兜底回复必须走 channelFallbackReply 的稳定双语 copy；命中：\n${sample}`,
    );
  }
}

export function scanHostChineseErrorLiterals(options = {}) {
  const rootDir = path.resolve(options.repoRoot ?? repoRoot);
  const roots = options.roots ?? SCAN_ROOTS;
  if (!Array.isArray(roots) || roots.length === 0 || roots.some((root) => typeof root !== 'string' || root.trim() === '')) {
    throw new Error('扫描根配置为空或格式无效');
  }

  const files = new Set();
  for (const root of roots) {
    collectFiles(path.resolve(rootDir, root), files);
  }
  const sortedFiles = [...files].sort();
  if (sortedFiles.length === 0) {
    throw new Error(`扫描 0 个源文件：${roots.join(', ')}`);
  }

  const findings = [];
  for (const file of sortedFiles) {
    const source = fs.readFileSync(file, 'utf8');
    const sourceFile = ts.createSourceFile(
      file,
      source,
      ts.ScriptTarget.Latest,
      true,
      file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const parseDiagnostics = sourceFile.parseDiagnostics ?? [];
    if (parseDiagnostics.length > 0) {
      const details = parseDiagnostics
        .slice(0, 5)
        .map((diagnostic) => formatParseDiagnostic(diagnostic, sourceFile))
        .join('\n  ');
      throw new Error(`TypeScript 解析失败：${toPosix(path.relative(rootDir, file))}\n  ${details}`);
    }

    const visit = (node) => {
      if (
        ts.isPropertyAssignment(node) &&
        staticPropertyName(node.name) === 'error' &&
        expressionContainsHanLiteral(node.initializer)
      ) {
        const { line, character } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
        findings.push({
          file: toPosix(path.relative(rootDir, file)),
          line: line + 1,
          column: character + 1,
          preview: node.getText(sourceFile).replace(/\s+/g, ' ').slice(0, 180),
        });
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }

  if (findings.length === 0) {
    throw new Error(`扫描 ${sortedFiles.length} 个源文件但命中 0 个中文 error 字面量；扫描器或口径可能已失效`);
  }

  return {
    roots: [...roots],
    fileCount: sortedFiles.length,
    targetCount: findings.length,
    findings,
  };
}

export function assertHostChineseErrorBaseline(report, baseline = BASELINE_MAX) {
  if (!Number.isInteger(baseline) || baseline < 0) {
    throw new Error(`基线配置无效：${String(baseline)}`);
  }
  if (report.targetCount > baseline) {
    const sample = report.findings
      .slice(0, 30)
      .map((finding) => `  ${finding.file}:${finding.line}:${finding.column}\t${finding.preview}`)
      .join('\n');
    throw new Error(
      `中文 error 字面量超基线 ${report.targetCount - baseline} 个（current=${report.targetCount}, baseline=${baseline}）\n` +
      `新增命中必须改为稳定 code + renderer i18n；前 30 个命中：\n${sample}`,
    );
  }
}

function runCli() {
  try {
    const report = scanHostChineseErrorLiterals();
    console.log(`[host-chinese-error-ratchet] 扫描 ${report.fileCount} 个 host 源文件`);
    console.log(`[host-chinese-error-ratchet] 中文 error 字面量 current=${report.targetCount} baseline=${BASELINE_MAX}`);
    assertHostChineseErrorBaseline(report);
    const bridgeReport = scanChannelBridgeHanSendLiterals();
    console.log(`[host-chinese-error-ratchet] 同步通道桥出站 send 调用 ${bridgeReport.sendCallCount} 个，内联中文 current=${bridgeReport.findings.length} baseline=0`);
    assertChannelBridgeNoHanSendLiterals(bridgeReport);
    if (report.targetCount < BASELINE_MAX) {
      console.log(`[host-chinese-error-ratchet] ✓ 低于基线 ${BASELINE_MAX - report.targetCount} 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线`);
    } else {
      console.log('[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）');
    }
  } catch (error) {
    console.error(`[host-chinese-error-ratchet] ✗ ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  runCli();
}
