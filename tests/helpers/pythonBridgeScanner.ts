import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import ts from 'typescript';

export type Input = { file: string; text: string };
export const bridge = 'src/host/tools/utils/pythonBridge';
const entry = 'executePythonScript';

function isBridge(file: string, specifier: string) {
  const path = specifier.replace(/\.[jt]s$/, '');
  if (path.startsWith('@host/')) return resolve('src/host', path.slice(6)) === resolve(bridge);
  if (path.startsWith('@/')) return resolve('src', path.slice(2)) === resolve(bridge);
  return resolve(dirname(file), path) === resolve(bridge);
}

// Bind only the file being scanned, and only when a loader needs a local symbol.
// This respects block scope and forward references without reading imports or running code.
function modulePathResolver(source: ts.SourceFile) {
  let checker: ts.TypeChecker | undefined;
  const values = new Map<ts.Node, string | undefined>();

  function symbolOf(node: ts.Identifier) {
    if (!checker) {
      const options = { noLib: true, noResolve: true, types: [] };
      const host = ts.createCompilerHost(options);
      host.getSourceFile = file => resolve(file) === resolve(source.fileName) ? source : undefined;
      checker = ts.createProgram([source.fileName], options, host).getTypeChecker();
    }
    return checker.getSymbolAtLocation(node);
  }

  function modulePath(node: ts.Node, followConstants = true): string | undefined {
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)
      || ts.isNonNullExpression(node) || ts.isTypeAssertionExpression(node)) return modulePath(node.expression, followConstants);
    if (followConstants && ts.isIdentifier(node)) {
      const decl = symbolOf(node)?.valueDeclaration;
      if (!decl || !ts.isVariableDeclaration(decl) || !decl.initializer
        || !ts.isVariableDeclarationList(decl.parent) || !(decl.parent.flags & ts.NodeFlags.Const)) return;
      if (!values.has(decl)) {
        values.set(decl, undefined); // break cycles
        values.set(decl, modulePath(decl.initializer));
      }
      return values.get(decl);
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = modulePath(node.left, followConstants);
      const right = modulePath(node.right, followConstants);
      if (left !== undefined && right !== undefined) return left + right;
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 'concat') {
      const parts = [node.expression.expression, ...node.arguments].map(part => modulePath(part, followConstants));
      if (parts.every(part => part !== undefined)) return parts.join('');
    }
    if (ts.isTemplateExpression(node)) {
      let value = node.head.text;
      for (const span of node.templateSpans) {
        const part = modulePath(span.expression, followConstants);
        if (part === undefined) return;
        value += part + span.literal.text;
      }
      return value;
    }
    return undefined;
  }

  return { modulePath, symbolOf };
}

function callsIn({ file, text }: Input) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const { modulePath, symbolOf } = modulePathResolver(source);
  const unknownLoads: ts.CallExpression[] = [];
  const calls: string[] = [];
  const bindings = new Set<string>();
  const specifiers = new Set<string>();
  const namespaces = new Set<string>();
  const declarations = new Set<ts.Node>();
  const references: ts.Identifier[] = [];

  function fail(node: ts.Node): never {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart());
    throw new Error(`${file}:${line + 1}: unsupported Python bridge use: ${node.getText()}`);
  }

  function collect(node: ts.Node) {
    if (ts.isFunctionDeclaration(node) && resolve(file) === resolve(bridge + '.ts') && node.name?.text === entry) {
      bindings.add(entry);
      declarations.add(node.name);
    }
    const parent = node.parent;
    // Only fold loader arguments. A script name must still be a single literal.
    if (ts.isCallExpression(node) && node.arguments.length
      && (node.expression.kind === ts.SyntaxKind.ImportKeyword
        || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      const path = modulePath(node.arguments[0]);
      if (path !== undefined && isBridge(file, path)) fail(node);
      if (path === undefined) unknownLoads.push(node);
    }
    const path = ts.isStringLiteralLike(node) ? node.text
      : parent && (ts.isCallExpression(parent) || ts.isVariableDeclaration(parent)) ? modulePath(node, false) : undefined;
    if (path?.includes('pythonBridge') && isBridge(file, path)) {
      if (ts.isImportDeclaration(parent) && parent.moduleSpecifier === node) {
        const imports = parent.importClause?.namedBindings;
        if (imports && ts.isNamespaceImport(imports)) {
          namespaces.add(imports.name.text);
          declarations.add(imports.name);
        } else if (imports) {
          for (const item of imports.elements) {
            if ((item.propertyName ?? item.name).text === entry) {
              bindings.add(item.name.text);
              declarations.add(item.name);
              if (item.propertyName) declarations.add(item.propertyName);
            }
          }
        }
      } else if (ts.isVariableDeclaration(parent) && parent.initializer === node && ts.isIdentifier(parent.name)) {
        specifiers.add(parent.name.text);
        declarations.add(parent.name);
      } else if (!ts.isLiteralTypeNode(parent)) {
        fail(parent);
      }
    }
    if (ts.isIdentifier(node)) references.push(node);
    ts.forEachChild(node, collect);
  }
  collect(source);

  // Unknown plugins and native modules are legitimate. Follow each unresolved
  // namespace by symbol, and reject access to the bridge at its original loader.
  if (unknownLoads.length) {
    const uses = new Map<ts.Symbol, ts.Identifier[]>();
    for (const id of references) {
      const symbol = symbolOf(id);
      if (!symbol) continue;
      const group = uses.get(symbol) ?? [];
      group.push(id);
      uses.set(symbol, group);
    }
    const visited = new Set<ts.Symbol>();

    function followBinding(name: ts.BindingName | ts.Expression, load: ts.CallExpression) {
      // TS represents declaration patterns and assignment patterns differently.
      const fields = ts.isObjectBindingPattern(name) ? name.elements
        : ts.isObjectLiteralExpression(name) ? name.properties : [];
      for (const field of fields) {
        if (ts.isSpreadAssignment(field)) {
          followBinding(field.expression, load);
          continue;
        }
        if (ts.isBindingElement(field) && field.dotDotDotToken) {
          followBinding(field.name, load);
          continue;
        }
        const key = ts.isBindingElement(field) ? field.propertyName ?? field.name : field.name;
        if (!key) continue;
        if (ts.isComputedPropertyName(key) ? modulePath(key.expression) === entry
          : (ts.isStringLiteralLike(key) || ts.isIdentifier(key)) && key.text === entry) fail(load);
      }
      if (!ts.isIdentifier(name)) return;
      const symbol = symbolOf(name);
      if (!symbol || visited.has(symbol)) return;
      visited.add(symbol);
      for (const id of uses.get(symbol) ?? []) followModule(id, load);
    }

    function followModule(use: ts.Expression, load: ts.CallExpression) {
      const parent = use.parent;
      if (ts.isAwaitExpression(parent) || ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent)
        || ts.isSatisfiesExpression(parent) || ts.isNonNullExpression(parent) || ts.isTypeAssertionExpression(parent)
        || ts.isConditionalExpression(parent)) {
        followModule(parent, load);
      } else if (ts.isSpreadAssignment(parent)) {
        // A spread copies the namespace into the enclosing object, which can
        // itself be spread, assigned, destructured or read through an alias.
        followModule(parent.parent, load);
      } else if (ts.isCallExpression(parent) && ts.isPropertyAccessExpression(parent.expression)
        && ts.isIdentifier(parent.expression.expression) && parent.expression.expression.text === 'Object'
        && parent.expression.name.text === 'assign' && parent.arguments.includes(use)) {
        followModule(parent, load);
        if (ts.isIdentifier(parent.arguments[0])) followBinding(parent.arguments[0], load);
      } else if (ts.isVariableDeclaration(parent) && parent.initializer === use) {
        followBinding(parent.name, load);
      } else if (ts.isBinaryExpression(parent) && parent.right === use
        && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        followBinding(parent.left, load);
      } else if (ts.isPropertyAccessExpression(parent) && parent.expression === use) {
        if (parent.name.text === entry) fail(load);
        if (parent.name.text === 'then' && ts.isCallExpression(parent.parent)) {
          const callback = parent.parent.arguments[0];
          if (callback && (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))
            && callback.parameters[0]) followBinding(callback.parameters[0].name, load);
        }
      } else if (ts.isElementAccessExpression(parent) && parent.expression === use
        && modulePath(parent.argumentExpression) === entry) fail(load);
    }

    for (const load of unknownLoads) followModule(load, load);
  }

  // Resolve aliases before checking uses, including closures above the const declaration.
  // Treat ambiguous uses conservatively rather than losing an escaped function.
  function functionUse(id: ts.Identifier): ts.Expression | undefined {
    if (declarations.has(id)) return;
    const parent = id.parent;
    if (ts.isPropertyAccessExpression(parent) && parent.name === id) return;
    // A stored module path must not hide an import(), require() or another escape.
    if (specifiers.has(id.text)) fail(parent);
    if (bindings.has(id.text)) return id;
    if (namespaces.has(id.text)) {
      if (!ts.isPropertyAccessExpression(parent)) fail(parent);
      if (parent.name.text === entry) return parent;
    }
  }

  const aliases = new Set<ts.Expression>();
  let previousSize;
  do {
    previousSize = bindings.size;
    for (const id of references) {
      const use = functionUse(id);
      if (!use) continue;
      const decl = use.parent;
      if (ts.isVariableDeclaration(decl) && decl.initializer === use && ts.isIdentifier(decl.name)
        && ts.isVariableDeclarationList(decl.parent) && (decl.parent.flags & ts.NodeFlags.Const)
        && ts.isVariableStatement(decl.parent.parent)
        && !decl.parent.parent.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) {
        bindings.add(decl.name.text);
        declarations.add(decl.name);
        aliases.add(use);
      }
    }
  } while (previousSize !== bindings.size);

  for (const id of references) {
    const use = functionUse(id);
    if (!use || aliases.has(use)) continue;
    const call = use.parent;
    if (!ts.isCallExpression(call) || call.expression !== use) fail(call);
    const name = call.arguments[0];
    if (!name || !ts.isStringLiteralLike(name)) fail(call);
    calls.push(name.text);
  }
  return calls;
}

export function scan(files: Iterable<Input>) {
  let count = 0;
  const calls: string[] = [];
  for (const input of files) {
    count++;
    calls.push(...callsIn(input));
  }
  if (!count) throw new Error('src/host: zero files scanned');
  if (!calls.length) throw new Error('src/host: zero executePythonScript calls');
  return calls;
}

export function* hostFiles(): Generator<Input> {
  for (const path of readdirSync('src/host', { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(path) || /(?:^|[/\\])(?:__tests__|tests?)[/\\]|\.(test|spec)\.tsx?$/.test(path)) continue;
    const file = join('src/host', path);
    yield { file, text: readFileSync(file, 'utf8') };
  }
}
