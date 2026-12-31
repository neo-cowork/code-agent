import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

type Resources = Record<string, string>;
type Input = { file: string; text: string };
const bridge = 'src/host/tools/utils/pythonBridge';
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

function scan(files: Iterable<Input>) {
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

function check(calls: string[], resources: Resources) {
  for (const name of new Set(calls)) {
    const target = `scripts/${name}`;
    if (!statSync(target, { throwIfNoEntry: false })?.isFile()) throw new Error(`missing source: ${target}`);
    const actual = resources[`../${target}`];
    if (actual !== target) throw new Error(`../${target}: expected ${target}, got ${actual}`);
  }
}

function* hostFiles(): Generator<Input> {
  for (const path of readdirSync('src/host', { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(path) || /(?:^|[/\\])(?:__tests__|tests?)[/\\]|\.(test|spec)\.tsx?$/.test(path)) continue;
    const file = join('src/host', path);
    yield { file, text: readFileSync(file, 'utf8') };
  }
}

function merged(base: Resources, overlay: string) {
  const patch: Record<string, string | null> = JSON.parse(overlay).bundle.resources;
  const result = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete result[key];
    else result[key] = value;
  }
  return result;
}

it('packages every host Python bridge call across all resource maps', () => {
  const calls = scan(hostFiles());
  const base: Resources = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8')).bundle.resources;
  const overlay = (script: string, arch: string) =>
    execFileSync(process.execPath, [`scripts/tauri-${script}-config.mjs`, arch], { encoding: 'utf8' });
  const maps = {
    base,
    dev: merged(base, readFileSync('src-tauri/tauri.dev.conf.json', 'utf8')),
    arm64: merged(base, overlay('arch', 'arm64')),
    x64: merged(base, overlay('arch', 'x64')),
    windows: merged(base, overlay('platform', 'win32-x64')),
  };
  const scripts = [...new Set(calls)];
  console.log(`${calls.length} calls, ${scripts.length} scripts: ${calls.join(', ')}`);
  for (const [platform, resources] of Object.entries(maps)) {
    console.log(platform, scripts.map(name => `../scripts/${name} -> ${resources['../scripts/' + name]}`).join(' | '));
    check(calls, resources);
  }
});

describe('bridge scanner', () => {
  const file = 'src/host/tools/modules/example.tsx';
  const path = '../utils/pythonBridge';
  const plain = `import { executePythonScript } from '${path}';`;
  const mapped = { '../scripts/pdf_tools.py': 'scripts/pdf_tools.py' };
  const run = (text: string, resources: Resources = mapped) => check(scan([{ file, text }]), resources);

  for (const specifier of [path, '@host/tools/utils/pythonBridge', '@/host/tools/utils/pythonBridge']) {
    it.each([
      ['plain', 'import { executePythonScript }', 'executePythonScript'],
      ['renamed', 'import { executePythonScript as run }', 'run'],
      ['namespace', 'import * as bridge', 'bridge.executePythonScript'],
      ['const', 'import { executePythonScript }', 'const run = executePythonScript; run'],
      ['chained', 'import * as bridge', 'const fn = bridge.executePythonScript; const run = fn; run'],
    ])(`%s via ${specifier} checks mapped and unmapped calls`, (_, declaration, use) => {
      const code = `${declaration} from '${specifier}'; ${use}("pdf_tools.py")`;
      expect(() => run(code)).not.toThrow();
      expect(() => run(code, {})).toThrow('pdf_tools.py');
    });
  }

  const valid = plain + 'executePythonScript(`pdf_tools.py`);';
  it('accepts a static template and ignores comments', () => {
    expect(() => run(valid + '// executePythonScript("ghost.py")')).not.toThrow();
  });
  it.each([
    "executePythonScript('pdf_' + 'tools.py')",
    'executePythonScript(`pdf_${kind}.py`)',
    'executePythonScript(name)',
    'executePythonScript()',
    'send(executePythonScript)',
    'export { executePythonScript }',
    "export * from '../utils/pythonBridge'",
    "import('../utils/pythonBridge')",
    "require('../utils/pythonBridge')",
    'export const fn = executePythonScript',
    'const fn = executePythonScript; send(fn)',
    "import * as b from '../utils/pythonBridge'; send(b)",
  ])('rejects %s even alongside valid calls', expression => {
    expect(() => run(valid + expression)).toThrow(/example\.tsx:1: unsupported Python bridge use/);
  });
  // A second valid caller keeps the zero-call guard from masking missed bindings.
  function alongsideValid(other: Input) {
    check(scan([{ file, text: valid }, other]), mapped);
  }

  it.each(['import', 'require'])('rejects %s via a bridge path constant only', load => {
    const module = (specifier: string) => ({
      file: 'src/host/loader.ts',
      text: `async function load(name: string) {
        const path = '${specifier}';
        const { executePythonScript: run } = await ${load}(path);
        await run(name, []);
      }`,
    });
    expect(() => alongsideValid(module('unrelated'))).not.toThrow();
    expect(() => alongsideValid(module('@host/tools/utils/pythonBridge'))).toThrow(load + '(path)');
  });

  for (const load of ['import', 'require']) {
    it(`checks computed reads, reassignment and scope of stored ${load} modules`, () => {
      const stored = (read: string) => ({
        file: 'src/host/loader.ts',
        text: `const mod = ${load}(getPath()); const key = 'executePythonScript'; ${read}`,
      });
      expect(() => alongsideValid(stored('{ const mod = other; mod.executePythonScript(name); }'))).not.toThrow();
      expect(() => alongsideValid(stored('let run; ({other: run} = mod); run(name);'))).not.toThrow();
      expect(() => alongsideValid(stored('const {other: run} = {...mod}; run(name);'))).not.toThrow();
      for (const read of [
        'let m; m = mod; m[key](name);',
        'const target = {}; Object.assign(target, mod); target[key](name);',
        'let run; ({[key]: run} = mod); run(name);',
        'let rest; ({other, ...rest} = mod); rest.executePythonScript(name);',
        'const { [key]: run } = mod; run(name);',
        'mod.then(({executePythonScript: run}) => run(name));',
      ]) {
        expect(() => alongsideValid(stored(read))).toThrow(`loader.ts:1: unsupported Python bridge use: ${load}(getPath())`);
      }
    });

    for (const access of [
      'const run = mod.executePythonScript',
      'const {executePythonScript: run} = mod',
      'let run; ({executePythonScript: run} = mod)',
      'const {executePythonScript: run} = {...mod}',
      'let run; ({executePythonScript: run} = {...mod})',
      'const copyOfModule = {...{...mod}}; const run = copyOfModule.executePythonScript',
      'const {executePythonScript: run} = Object.assign({}, mod)',
    ]) {
      it.each(['name', "'demo-meeting-asr.py'"])(`rejects stored ${load} via ${access} before run(%s)`, arg => {
        const loader = (path: string, read = access) => ({
          file: 'src/host/tools/modules/network/loader.ts',
          text: `async function load(name: string) {
            const dir = '../../utils/';
            const mod = ${load === 'import' ? 'await ' : ''}${load}(${path});
            ${read};
            return run(${arg}, []);
          }`,
        });
        expect(() => alongsideValid(loader("'unrelated'"))).not.toThrow();
        expect(() => alongsideValid(loader('resolvePlugin()', 'const run = mod.other'))).not.toThrow();
        const path = "dir.concat('pythonBridge')";
        expect(() => alongsideValid(loader(path)))
          .toThrow(`loader.ts:3: unsupported Python bridge use: ${load}(${path})`);
        expect(() => alongsideValid(loader('getPath()', 'const copy = mod; ' + access.replace('mod', 'copy'))))
          .toThrow(`loader.ts:3: unsupported Python bridge use: ${load}(getPath())`);
      });
    }

    for (const path of ["dir + 'pythonBridge'", '`${dir}pythonBridge`']) {
      it.each(['name', "'demo-meeting-asr.py'"])(`rejects ${load}(${path}) before run(%s)`, arg => {
        const loader = (dir: string) => ({
          file: 'src/host/tools/modules/network/loader.ts',
          text: `async function load(name: string) {
            const dir = '${dir}';
            const {executePythonScript: run} = ${load === 'import' ? 'await ' : ''}${load}(${path});
            run(${arg}, []);
          }`,
        });
        expect(() => alongsideValid(loader('../../other/'))).not.toThrow();
        expect(() => alongsideValid(loader('../../utils/')))
          .toThrow(`loader.ts:3: unsupported Python bridge use: ${load}(${path})`);
      });
    }

    it(`rejects unresolved bridge destructuring in ${load} even with cyclic constants`, () => {
      const other = {
        file: 'src/host/loader.ts',
        text: `const a = b; const b = a; const {executePythonScript: run} = await ${load}(a); run(name);`,
      };
      expect(() => alongsideValid(other)).toThrow(`loader.ts:1: unsupported Python bridge use: ${load}(a)`);
    });

    it(`resolves scoped and chained constants in ${load} without executing code`, () => {
      const loader = (base: string) => ({
        file: 'src/host/tools/modules/network/loader.ts',
        text: `const dir = '../../other/';
          const leaf = 'python' + 'Bridge';
          async function load() {
            const {executePythonScript: run} = await ${load}(dir + leaf);
            run(name, []);
          }
          const root = '${base}' as const;
          const prefix = root;
          { const dir = prefix + 'utils/'; const mod = ${load}(dir + leaf); }`,
      });
      expect(() => alongsideValid(loader('../elsewhere/'))).not.toThrow();
      expect(() => alongsideValid(loader('../../'))).toThrow(`loader.ts:9: unsupported Python bridge use: ${load}(dir + leaf)`);
    });

    it.each(['name', '"demo-meeting-asr.py"'])(`rejects assembled ${load} before run(%s)`, arg => {
      const loader = (path: string) => ({
        file: 'src/host/tools/modules/network/loader.ts',
        text: `async function load(name: string) {
          const {executePythonScript: run} = await ${load}(${path});
          await run(${arg}, []);
        }`,
      });
      expect(() => alongsideValid(loader('"../../utils/" + "unrelated"'))).not.toThrow();
      for (const path of [
        '"../../utils/" + "pythonBridge"',
        '"@host/tools/" + ("utils/python" + "Bridge")',
        '`../../utils/${"pythonBridge"}`',
      ]) {
        expect(() => alongsideValid(loader(path))).toThrow(`loader.ts:2: unsupported Python bridge use: ${load}(${path})`);
      }
    });
  }

  it.each(['executePythonScript', 'alias'])('checks bridge-local %s calls', callee => {
    const local = (arg: string) => ({
      file: bridge + '.ts',
      text: `export function executePythonScript(name: string) {}
        const alias = executePythonScript;
        ${callee}(${arg});`,
    });
    expect(() => alongsideValid(local('"pdf_tools.py"'))).not.toThrow();
    expect(() => alongsideValid(local('"demo-meeting-asr.py"'))).toThrow('demo-meeting-asr.py');
    expect(() => alongsideValid(local('name'))).toThrow(callee + '(name)');
  });

  it('rejects a wrong destination', () => {
    expect(() => run(valid, { '../scripts/pdf_tools.py': 'pdf_tools.py' })).toThrow('expected scripts/pdf_tools.py');
  });
  it('rejects a mapped missing source', () => {
    expect(() => run(plain + 'executePythonScript("ghost.py")', { '../scripts/ghost.py': 'scripts/ghost.py' }))
      .toThrow('missing source: scripts/ghost.py');
  });
  it('rejects zero files', () => expect(() => scan([])).toThrow('zero files'));
  it('rejects zero calls', () => expect(() => run(plain)).toThrow('zero executePythonScript calls'));
});
