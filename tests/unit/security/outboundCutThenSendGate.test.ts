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
  kind: keyof typeof baseline;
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

function isOutboundCall(call: ts.CallExpression, names: ReadonlySet<string>): boolean {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return names.has(callee.text);
  if (!ts.isPropertyAccessExpression(callee)) return false;
  const { name, expression: receiver } = callee;
  if (names.has(name.text)) return true;
  return name.text === 'chat' && (
    (ts.isIdentifier(receiver) && receiver.text === 'modelRouter') ||
    (ts.isPropertyAccessExpression(receiver) && receiver.name.text === 'modelRouter') ||
    (call.arguments[0] !== undefined && ts.isObjectLiteralExpression(call.arguments[0]))
  );
}

function isSliceFromZero(node: ts.CallExpression): boolean {
  const callee = node.expression;
  if (!ts.isPropertyAccessExpression(callee)) return false;
  const method = callee.name.text;
  if (method !== 'slice' && method !== 'substring') return false;
  const first = node.arguments[0];
  return node.arguments.length >= 2 && !!first && ts.isNumericLiteral(first) && first.text === '0';
}

function hitsInFile(file: string, text: string, names: ReadonlySet<string>): CutHit[] {
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const outboundCalls: ts.CallExpression[] = [];
  const interpolations: ts.Expression[] = [];
  const assignments: ts.BinaryExpression[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && isOutboundCall(node, names)) outboundCalls.push(node);
    if (ts.isTemplateSpan(node)) interpolations.push(node.expression);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      assignments.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  if (outboundCalls.length === 0) return [];

  // Resolve local names with lexical scoping, without loading imports or types from disk.
  const options = { noLib: true, noResolve: true };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = (name) => name === file ? sourceFile : undefined;
  const checker = ts.createProgram([file], options, host).getTypeChecker();
  const writes = new Map<ts.Symbol, ts.BinaryExpression[]>();
  for (const assignment of assignments) {
    const target = assignment.left;
    let receiver = target;
    if (ts.isPropertyAccessExpression(target) && target.name.text === 'content') {
      receiver = target.expression;
    }
    if (ts.isElementAccessExpression(target) && ts.isStringLiteral(target.argumentExpression) &&
        target.argumentExpression.text === 'content') {
      receiver = target.expression;
    }
    if (!ts.isIdentifier(receiver)) continue;
    const symbol = checker.getSymbolAtLocation(receiver);
    if (!symbol) continue;
    const previous = writes.get(symbol) ?? [];
    previous.push(assignment);
    writes.set(symbol, previous);
  }

  const cuts = new Map<ts.CallExpression, CutHit['kind']>();
  // Preserve the existing interpolation check, including prompt builders elsewhere in this file.
  const collectInterpolation = (node: ts.Node) => {
    if (ts.isCallExpression(node) && isSliceFromZero(node)) cuts.set(node, 'interpolations');
    ts.forEachChild(node, collectInterpolation);
  };
  interpolations.forEach(collectInterpolation);

  for (const call of outboundCalls) {
    const sendPosition = call.getStart(sourceFile);
    const visited = new Set<ts.Node>();
    const traceArgument = (node: ts.Node) => {
      if (visited.has(node) || ts.isFunctionLike(node) || ts.isTypeNode(node)) return;
      visited.add(node);
      if (ts.isCallExpression(node) && isSliceFromZero(node) && !cuts.has(node)) {
        cuts.set(node, 'outboundArguments');
      }
      if (ts.isPropertyAccessExpression(node)) {
        traceArgument(node.expression);
        return;
      }
      const symbol = ts.isShorthandPropertyAssignment(node)
        ? checker.getShorthandAssignmentValueSymbol(node)
        : ts.isIdentifier(node) ? checker.getSymbolAtLocation(node) : undefined;
      if (symbol) {
        const declaration = symbol.valueDeclaration;
        if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer) {
          traceArgument(declaration.initializer);
        }
        for (const write of writes.get(symbol) ?? []) {
          // A request built earlier can still hold the message object when its content changes.
          const cutoff = ts.isIdentifier(write.left) ? node.pos : sendPosition;
          if (write.end <= cutoff) traceArgument(write.right);
        }
      }
      ts.forEachChild(node, traceArgument);
    };
    call.arguments.forEach(traceArgument);
  }

  const relative = path.relative(repoRoot, file).split(path.sep).join('/');
  return [...cuts].map(([cut, kind]) => ({
    file: relative,
    line: sourceFile.getLineAndCharacterOfPosition(cut.getStart(sourceFile)).line + 1,
    kind,
  }));
}

function scan(): CutHit[] {
  const names = new Set(taskEntryNames(readFileSync(quickModelPath, 'utf8')));
  const outboundPrefilter = new RegExp(`\\b(?:chat|${[...names].join('|')})\\b`);
  const hits: CutHit[] = [];
  for (const file of listHostTs(hostRoot)) {
    const text = readFileSync(file, 'utf8');
    if (!outboundPrefilter.test(text)) continue;
    hits.push(...hitsInFile(file, text, names));
  }
  return hits.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

const scanned = scan();

describe('outbound cut-then-send gate', () => {
  it('finds a local cut through aliases, concatenation and a prompt builder', () => {
    const file = path.join(hostRoot, 'assignedCutFixture.ts');
    const source = [
      'function send(text: string, flag: boolean) {',
      '  const truncated = flag ? text.slice(0, 300) + "..." : text;',
      '  const alias = truncated;',
      '  let prompt = text;',
      '  prompt = buildPrompt(alias);',
      '  quickTask(prompt);',
      '  quickTask(alias);',
      '}',
    ].join('\n');

    expect(hitsInFile(file, source, new Set(['quickTask']))).toEqual([
      { file: 'src/host/assignedCutFixture.ts', line: 2, kind: 'outboundArguments' },
    ]);
  });

  it('finds a cut inside a chat request without following shadowed or unused locals', () => {
    const file = path.join(hostRoot, 'chatCutFixture.ts');
    const source = [
      'const content = input.slice(0, 40);',
      'function send(content: string) {',
      '  const preview = content.slice(0, 20);',
      '  logger.info(preview);',
      '  const clipped = content.substring(0, 300);',
      '  const request = { messages: [{ content: "User: " + clipped }] };',
      '  modelRouter.chat(request);',
      '  modelRouter.chat({ messages: [{ content }] });',
      '}',
    ].join('\n');

    expect(hitsInFile(file, source, new Set())).toEqual([
      { file: 'src/host/chatCutFixture.ts', line: 5, kind: 'outboundArguments' },
    ]);
  });

  it('finds content writes through a message already in a chat request', () => {
    const file = path.join(hostRoot, 'chatContentWriteFixture.ts');
    const source = [
      'const text = "A harmless sample for structural analysis.";',
      'const message = { role: "user", content: text };',
      'const request = { messages: [message] };',
      'modelRouter.chat(request);',
      'const preview = { content: text };',
      'preview.content = text.slice(0, 20);',
      'logger.info(preview.content);',
      'message.content = text.slice(0, 300);',
      'modelRouter.chat(request);',
      'message["content"] = text.substring(0, 200);',
      'modelRouter.chat(request);',
      'message.content = text.slice(0, 10);',
    ].join('\n');

    expect(hitsInFile(file, source, new Set())).toEqual([
      { file: 'src/host/chatContentWriteFixture.ts', line: 8, kind: 'outboundArguments' },
      { file: 'src/host/chatContentWriteFixture.ts', line: 10, kind: 'outboundArguments' },
    ]);
  });

  describe.each(Object.entries(baseline))('%s', (kind, allowed: Record<string, number>) => {
    const hits = scanned.filter((hit) => hit.kind === kind);
    const counts: Record<string, number> = {};
    for (const hit of hits) counts[hit.file] = (counts[hit.file] ?? 0) + 1;

    it('fails when a file not in the baseline has a hit or a count exceeds its baseline', () => {
      const offending = hits.filter((hit) => counts[hit.file] > (allowed[hit.file] ?? 0));
      expect(offending.map((hit) => `${hit.file}:${hit.line}`)).toEqual([]);
    });

    it('asks to lower the baseline when a count drops', () => {
      const stale = Object.entries(allowed)
        .filter(([file, count]) => (counts[file] ?? 0) < count)
        .map(([file, count]) => `${file}: baseline ${count} but only ${counts[file] ?? 0} left — lower the baseline`);
      expect(stale).toEqual([]);
    });

    it('does not grandfather intentClassifier', () => {
      const classifier = 'src/host/routing/intentClassifier.ts';
      expect(allowed).not.toHaveProperty(classifier);
      expect(counts[classifier] ?? 0).toBe(0);
    });
  });
});
