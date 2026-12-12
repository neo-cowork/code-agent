import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import baseline from './outboundCutThenSendBaseline.json';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const hostRoot = path.join(repoRoot, 'src/host');
const quickModelPath = path.join(hostRoot, 'model/quickModel.ts');

interface CutHit {
  file: string;
  line: number;
}

function listHostTs(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : listHostTs(full);
    if (!entry.name.endsWith('.ts') || entry.name.endsWith('.d.ts')) return [];
    return [full];
  });
}

function isExported(node: ts.Node): boolean {
  return (ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined)
    ?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) === true;
}

/** quickTask / memoryTask，再加上 quickModel.ts 里其它会把文本送进出云任务的导出。 */
function taskEntryNames(source: string): string[] {
  const sourceFile = ts.createSourceFile('quickModel.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const names = new Set<string>();
  const consider = (name: string, body: string) => {
    if (name.endsWith('Task') || /\b(?:quickTask|memoryTask)\s*\(/.test(body)) names.add(name);
  };
  for (const statement of sourceFile.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name && isExported(statement)) {
      consider(statement.name.text, statement.body?.getText(sourceFile) ?? '');
    }
    if (ts.isVariableStatement(statement) && isExported(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name)) continue;
        consider(declaration.name.text, declaration.initializer?.getText(sourceFile) ?? '');
      }
    }
  }
  return [...names];
}

function callsOutbound(text: string, names: string[]): boolean {
  if (/modelRouter\.chat\s*\(/.test(text) || /\.chat\(\s*\{/.test(text)) return true;
  return names.some((name) => new RegExp(`(?<!function\\s)\\b${name}\\s*\\(`).test(text));
}

function isSliceFromZero(node: ts.CallExpression): boolean {
  const callee = node.expression;
  if (!ts.isPropertyAccessExpression(callee)) return false;
  const method = callee.name.text;
  if (method !== 'slice' && method !== 'substring') return false;
  const first = node.arguments[0];
  return node.arguments.length >= 2 && !!first && ts.isNumericLiteral(first) && first.text === '0';
}

function interpolationCuts(expression: ts.Expression): boolean {
  let found = false;
  const visit = (node: ts.Node) => {
    if (found) return;
    if (ts.isCallExpression(node) && isSliceFromZero(node)) found = true;
    ts.forEachChild(node, visit);
  };
  visit(expression);
  return found;
}

function hitsInFile(file: string, text: string): CutHit[] {
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const relative = path.relative(repoRoot, file).split(path.sep).join('/');
  const hits: CutHit[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isTemplateSpan(node) && interpolationCuts(node.expression)) {
      const pos = sourceFile.getLineAndCharacterOfPosition(node.expression.getStart(sourceFile));
      hits.push({ file: relative, line: pos.line + 1 });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return hits;
}

function scan(): { counts: Record<string, number>; hits: CutHit[] } {
  const names = taskEntryNames(readFileSync(quickModelPath, 'utf8'));
  const hits: CutHit[] = [];
  for (const file of listHostTs(hostRoot)) {
    const text = readFileSync(file, 'utf8');
    if (!callsOutbound(text, names)) continue;
    hits.push(...hitsInFile(file, text));
  }
  hits.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  const counts: Record<string, number> = {};
  for (const hit of hits) counts[hit.file] = (counts[hit.file] ?? 0) + 1;
  return { counts, hits };
}

const scanned = scan();

describe('outbound cut-then-send gate', () => {
  it('fails when a file not in the baseline has a hit or a count exceeds its baseline', () => {
    const offending = scanned.hits.filter((hit) => {
      const allowed = (baseline as Record<string, number>)[hit.file];
      return allowed === undefined || scanned.counts[hit.file] > allowed;
    });
    expect(offending.map((hit) => `${hit.file}:${hit.line}`)).toEqual([]);
  });

  it('asks to lower the baseline when a count drops', () => {
    const stale = Object.entries(baseline as Record<string, number>)
      .filter(([file, count]) => (scanned.counts[file] ?? 0) < count)
      .map(([file, count]) => `${file}: baseline ${count} but only ${scanned.counts[file] ?? 0} left — lower the baseline`);
    expect(stale).toEqual([]);
  });

  it('does not grandfather intentClassifier', () => {
    expect(baseline).not.toHaveProperty('src/host/routing/intentClassifier.ts');
    expect(scanned.counts['src/host/routing/intentClassifier.ts'] ?? 0).toBe(0);
  });
});
