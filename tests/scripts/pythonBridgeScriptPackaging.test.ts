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

// Fold only module paths. Script arguments must remain a single literal.
function modulePath(node: ts.Node): string | undefined {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isParenthesizedExpression(node)) return modulePath(node.expression);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = modulePath(node.left);
    const right = modulePath(node.right);
    if (left !== undefined && right !== undefined) return left + right;
  }
  if (ts.isTemplateExpression(node)) {
    let value = node.head.text;
    for (const span of node.templateSpans) {
      const part = modulePath(span.expression);
      if (part === undefined) return;
      value += part + span.literal.text;
    }
    return value;
  }
  return undefined;
}

function callsIn({ file, text }: Input) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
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
    const path = ts.isStringLiteralLike(node) ? node.text
      : parent && (ts.isCallExpression(parent) || ts.isVariableDeclaration(parent)) ? modulePath(node) : undefined;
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
