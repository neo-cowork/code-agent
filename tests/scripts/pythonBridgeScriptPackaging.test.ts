import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bridge, scan, type Input } from '../helpers/pythonBridgeScanner';

type Resources = Record<string, string>;

function check(calls: string[], resources: Resources) {
  for (const name of new Set(calls)) {
    const target = `scripts/${name}`;
    if (!statSync(target, { throwIfNoEntry: false })?.isFile()) throw new Error(`missing source: ${target}`);
    const actual = resources[`../${target}`];
    if (actual !== target) throw new Error(`../${target}: expected ${target}, got ${actual}`);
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
  // Keep the full TypeScript parse outside the Vitest worker's V8 coverage session.
  const calls: string[] = JSON.parse(execFileSync(process.execPath, [
    '--input-type=module', '-e',
    "import { hostFiles, scan } from './tests/helpers/pythonBridgeScanner.ts'; console.log(JSON.stringify(scan(hostFiles())));",
  ], { encoding: 'utf8' }));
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
