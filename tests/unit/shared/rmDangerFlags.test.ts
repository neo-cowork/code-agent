import { describe, expect, it } from 'vitest';
import { hasRmRecursiveOrForce } from '../../../src/shared/rmDangerFlags';

const FLAG_FORMS = [
  '-R', '-r', '-f', '-rf', '-fr', '-Rf', '-rfv', '-r -f', '--recursive', '--force', '-- -rf', '--rec', '--forc',
];
const OPERANDS = ['x', '/tmp/x', '~/x', ''];

describe('hasRmRecursiveOrForce', () => {
  for (const flags of FLAG_FORMS) {
    for (const operand of OPERANDS) {
      const command = `rm ${flags} ${operand}`.trimEnd();
      it(`flags: ${command}`, () => {
        expect(hasRmRecursiveOrForce(command)).toBe(true);
      });
    }
  }

  it.each([
    'sudo rm -rf x',
    'cd a && rm -rf b',
    'ls; rm -R b',
    'echo hi | xargs rm -f',
    '(rm -rf b)',
    '/bin/rm -rf b',
    '\\rm -rf b',
    'rm x -rf',
    'rm "my dir" -r',
    "rm '-rf' x",
    'rm -rf "a b"',
    'RM -RF x',
    'rm -rf>out.txt build',
    'rm -r>>out.txt build',
    'rm -f<in.txt build',
    'rm -rf>&out.txt build',
  ])('flags raw shape: %s', (command) => {
    expect(hasRmRecursiveOrForce(command)).toBe(true);
  });

  // 展开 / 通配粘在 flag 上：展开可能为空（`-rf$x` → `-rf`），也可能复制出 flag（`-rf{,}` → `-rf -rf`）
  it.each([
    'rm -rf{,} ./build',
    'rm -rf$empty ./build',
    'rm -rf"$empty" ./build',
    'rm -rf{,} /',
    'rm -rf${x} ./build',
    'rm -rf$(true) ./build',
    'rm -rf`true` ./build',
    'rm -r* ./build',
    'rm -v -rf{,} ./build',
    'rm -- -rf$x ./build',
    'rm ./build --force{,}',
    'rm ./build --recursive"$y"',
  ])('flags expansion glued to the flag: %s', (command) => {
    expect(hasRmRecursiveOrForce(command)).toBe(true);
  });

  // rm 前粘着可能为空的展开，或 rm 是更长命令名的尾巴（`grm` 是 GNU rm）：被替换的旧正则按子串都判危险。
  // host 侧传进来的是剥掉引号后的文本，`"$x"rm` 到这里就是 `$xrm`。
  it.each([
    '${x}rm -rf ./build',
    '${x}rm -v -rf ./build',
    '{,}rm -rf ./build',
    '$(true)rm -rf ./build',
    '$xrm -rf ./build',
    'grm -rf ./build',
    '/bin/*rm -rf ./build',
  ])('flags rm glued to a prefix: %s', (command) => {
    expect(hasRmRecursiveOrForce(command)).toBe(true);
  });

  it.each([
    'rm file.txt',
    'rm a.txt b.txt',
    'rm -v a.txt',
    'rm -i a.txt',
    'rm "-rf file"',
    "rm 'my -f file'",
    'grep -rn rm',
    'grep -rn rm src',
    'docker rm',
    'docker rm web',
    'rm file.txt && ls -rf',
    'rm file.txt; ls -f',
    'ls -rf',
    'rm a.txt >-f.log',
    'echo format -f',
    'terraform init -reconfigure',
    'rm -i "$f"',
    '',
  ])('does not flag: %s', (command) => {
    expect(hasRmRecursiveOrForce(command)).toBe(false);
  });
});
