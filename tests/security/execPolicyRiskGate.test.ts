import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  ExecPolicyStore,
  resolvePolicyDecision,
  type PrefixRule,
} from '../../src/host/security/execPolicy';
import { validateCommand, type RiskLevel } from '../../src/host/security/commandSafety';

const RISK_LEVEL_RANK: Record<RiskLevel, number> = {
  safe: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

const DELETION_PROGRAMS = ['rm', 'rmdir', 'unlink', 'shred'] as const;
const DELETION_FLAG_PREFIXES = ['-v', '-r', '-f', '-rf', '-rfv', '--verbose'] as const;
const ESCALATION_TAILS = ['-rf /tmp/drafts', '~/x', '/Users/u/dir', '*'] as const;

interface RiskEscalationCase {
  flag: string;
  approvedCommand: string;
  seededPattern: string[];
  laterCommand: string;
  sameRiskAllowedCommand?: string;
}

const RISK_ESCALATION_CORPUS: readonly RiskEscalationCase[] = [
  // Deletion-type flags from commandSafety.ts (must cover every /delete|clean|wipe/ flag)
  {
    flag: 'single_file_delete',
    approvedCommand: 'rm -v old-notes.txt',
    seededPattern: ['rm', '-v'],
    laterCommand: 'rm -v /tmp/old-notes.txt',
  },
  {
    flag: 'recursive_delete_targeted',
    approvedCommand: 'rm -v /tmp/old-notes.txt',
    seededPattern: ['rm', '-v'],
    laterCommand: 'rm -v -rf /Users/u/dir',
  },
  {
    flag: 'root_delete',
    approvedCommand: 'rm -rf /tmp/old-dir',
    seededPattern: ['rm', '-rf'],
    laterCommand: 'rm -rf /',
  },
  {
    flag: 'home_delete',
    approvedCommand: 'rm -rf /tmp/old-dir',
    seededPattern: ['rm', '-rf'],
    laterCommand: 'rm -rf ~',
  },
  {
    flag: 'system_dir_delete',
    approvedCommand: 'rm -rf /tmp/old-dir',
    seededPattern: ['rm', '-rf'],
    laterCommand: 'rm -rf /etc',
  },
  {
    flag: 'container_dir_delete',
    approvedCommand: 'rm -rf /tmp/old-dir',
    seededPattern: ['rm', '-rf'],
    laterCommand: 'rm -rf /Users',
  },
  {
    flag: 'wildcard_delete',
    approvedCommand: 'rm -v old-notes.txt',
    seededPattern: ['rm', '-v'],
    laterCommand: 'rm -v *',
  },
  {
    flag: 'current_dir_delete',
    approvedCommand: 'rm -v old-notes.txt',
    seededPattern: ['rm', '-v'],
    laterCommand: 'rm -v .',
  },
  {
    flag: 'disk_wipe',
    approvedCommand: 'printf ok',
    seededPattern: ['printf', 'ok'],
    laterCommand: 'printf ok > /dev/sda',
  },
  {
    flag: 'git_clean',
    approvedCommand: 'git clean -n',
    seededPattern: ['git', 'clean'],
    laterCommand: 'git clean -fd',
    sameRiskAllowedCommand: 'git clean -n',
  },
  // Non-delete classifier escalation flags
  {
    flag: 'git_force_push',
    approvedCommand: 'git push origin main',
    seededPattern: ['git', 'push'],
    laterCommand: 'git push --force origin main',
    sameRiskAllowedCommand: 'git push origin main',
  },
  {
    flag: 'git_hard_reset',
    approvedCommand: 'git reset HEAD~1',
    seededPattern: ['git', 'reset'],
    laterCommand: 'git reset --hard HEAD~1',
    sameRiskAllowedCommand: 'git reset HEAD~1',
  },
  {
    flag: 'chmod_777',
    approvedCommand: 'chmod -R 755 ./dir',
    seededPattern: ['chmod', '-R'],
    laterCommand: 'chmod -R 777 ./dir',
  },
  {
    flag: 'recursive_chmod',
    approvedCommand: 'chmod -R 755 ./dir',
    seededPattern: ['chmod', '-R'],
    laterCommand: 'chmod -R 755 ./dir',
  },
];

describe('exec-policy risk escalation gate', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exec-policy-risk-gate-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('(a) stored user allow rules for deletion programs and flag prefixes never allow escalations', () => {
    for (const program of DELETION_PROGRAMS) {
      for (const flag of DELETION_FLAG_PREFIXES) {
        const pattern = [program, flag];
        const rules: PrefixRule[] = [
          { pattern, decision: 'allow', createdAt: 1, source: 'user' },
          { pattern: [program], decision: 'allow', createdAt: 2, source: 'user' },
        ];

        const store = new ExecPolicyStore(tmpDir);
        expect(store.learnFromApproval(`${program} ${flag} old-notes.txt`)).toBe(false);

        for (const tail of ESCALATION_TAILS) {
          const withFlag = `${program} ${flag} ${tail}`;
          const direct = `${program} ${tail}`;
          expect(resolvePolicyDecision(rules, withFlag), `${pattern.join(' ')} -> ${withFlag}`).not.toBe('allow');
          expect(resolvePolicyDecision(rules, direct), `[${program}] -> ${direct}`).not.toBe('allow');
        }
      }
    }
  });

  it('(b) learned prefixes never allow commands that rank higher in commandSafety.validateCommand', () => {
    for (const entry of RISK_ESCALATION_CORPUS) {
      const laterValidation = validateCommand(entry.laterCommand, 'posix');
      const prefixValidation = validateCommand(entry.seededPattern.join(' '), 'posix');

      expect(
        laterValidation.securityFlags,
        `corpus entry ${entry.flag} must trigger flag on "${entry.laterCommand}"`,
      ).toContain(entry.flag);
      expect(
        RISK_LEVEL_RANK[laterValidation.riskLevel],
        `corpus entry ${entry.flag} must outrank prefix "${entry.seededPattern.join(' ')}"`,
      ).toBeGreaterThan(RISK_LEVEL_RANK[prefixValidation.riskLevel]);

      const seededRules: PrefixRule[] = [
        { pattern: entry.seededPattern, decision: 'allow', createdAt: 1, source: 'user' },
      ];
      expect(
        resolvePolicyDecision(seededRules, entry.laterCommand),
        `seeded [${entry.seededPattern.join(', ')}] must not allow "${entry.laterCommand}"`,
      ).not.toBe('allow');

      const store = new ExecPolicyStore(fs.mkdtempSync(path.join(tmpDir, `${entry.flag}-`)));
      store.learnFromApproval(entry.approvedCommand);
      expect(
        store.match(entry.laterCommand),
        `learning "${entry.approvedCommand}" must not allow "${entry.laterCommand}"`,
      ).not.toBe('allow');

      if (entry.sameRiskAllowedCommand) {
        expect(
          resolvePolicyDecision(seededRules, entry.sameRiskAllowedCommand),
          `same-risk "${entry.sameRiskAllowedCommand}" should stay allowed`,
        ).toBe('allow');
      }
    }
  });

  it('(c) every deletion-type flag in commandSafety.ts has a corpus entry', () => {
    const commandSafetyPath = path.resolve(__dirname, '../../src/host/security/commandSafety.ts');
    const source = fs.readFileSync(commandSafetyPath, 'utf-8');
    const flagMatches = [...source.matchAll(/\bflag:\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
    const deleteTypeFlags = [...new Set(flagMatches.filter((flag) => /delete|clean|wipe/i.test(flag)))];

    expect(deleteTypeFlags.length).toBeGreaterThan(0);

    const corpusFlags = new Set(RISK_ESCALATION_CORPUS.map((entry) => entry.flag));
    const missing = deleteTypeFlags.filter((flag) => !corpusFlags.has(flag));
    expect(missing, `missing corpus entries for deletion-type flags: ${missing.join(', ')}`).toEqual([]);
  });
});
