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
    '',
  ])('does not flag: %s', (command) => {
    expect(hasRmRecursiveOrForce(command)).toBe(false);
  });
});
