import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import {
  BANNED_PREFIXES,
  ExecPolicyStore,
  getExecPolicyStore,
  learnedRuleCovers,
  resetExecPolicyStore,
  resolvePolicyDecision,
  type PrefixRule,
} from '../../src/host/security/execPolicy';

describe('ExecPolicyStore', () => {
  let tmpDir: string;
  let store: ExecPolicyStore;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exec-policy-test-'));
    store = new ExecPolicyStore(tmpDir);
  });

  afterEach(() => {
    resetExecPolicyStore();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('data directory isolation', () => {
    it('stores policy directly in CODE_AGENT_DATA_DIR', async () => {
      const dataDir = path.join(tmpDir, 'slot-a');
      vi.stubEnv('CODE_AGENT_DATA_DIR', dataDir);

      const slotStore = getExecPolicyStore();
      slotStore.addRule(['slot-a-probe'], 'allow');
      await slotStore.save();

      expect(fs.existsSync(path.join(dataDir, 'exec-policy.json'))).toBe(true);
      expect(fs.existsSync(path.join(dataDir, '.code-agent', 'exec-policy.json'))).toBe(false);
    });

    it('falls back to the home config directory when CODE_AGENT_DATA_DIR is unset', async () => {
      const homeDir = path.join(tmpDir, 'home');
      vi.stubEnv('CODE_AGENT_DATA_DIR', '');
      vi.stubEnv('CODE_AGENT_HOME', '');
      vi.stubEnv('HOME', homeDir);

      const fallbackStore = getExecPolicyStore();
      fallbackStore.addRule(['home-probe'], 'allow');
      await fallbackStore.save();

      expect(fs.existsSync(path.join(homeDir, '.code-agent', 'exec-policy.json'))).toBe(true);
    });

    it('keeps rules isolated between different data directories', async () => {
      const dataDirA = path.join(tmpDir, 'slot-a');
      const dataDirB = path.join(tmpDir, 'slot-b');
      vi.stubEnv('HOME', path.join(tmpDir, 'home'));

      vi.stubEnv('CODE_AGENT_DATA_DIR', dataDirA);
      const storeA = getExecPolicyStore();
      storeA.addRule(['slot-a-probe'], 'allow');
      await storeA.save();

      resetExecPolicyStore();
      vi.stubEnv('CODE_AGENT_DATA_DIR', dataDirB);
      const storeB = getExecPolicyStore();
      expect(storeB.match('slot-a-probe')).toBeNull();
      storeB.addRule(['slot-b-probe'], 'allow');
      await storeB.save();

      resetExecPolicyStore();
      vi.stubEnv('CODE_AGENT_DATA_DIR', dataDirA);
      const reloadedStoreA = getExecPolicyStore();
      expect(reloadedStoreA.match('slot-a-probe')).toBe('allow');
      expect(reloadedStoreA.match('slot-b-probe')).toBeNull();
    });
  });

  // =================================================================    });

  // 基础匹配
  // =================================================================    });


  describe('match', () => {
    it('returns null when no rules exist', () => {
      expect(store.match('npm install')).toBeNull();
    });

    it('matches exact prefix', () => {
      store.addRule(['npm', 'install'], 'allow');
      expect(store.match('npm install')).toBe('allow');
      expect(store.match('npm install lodash')).toBe('allow');
    });

    it('does not match different commands', () => {
      store.addRule(['npm', 'install'], 'allow');
      expect(store.match('npm publish')).toBeNull();
      expect(store.match('yarn install')).toBeNull();
    });

    it('longest prefix wins', () => {
      store.addRule(['git'], 'prompt');
      store.addRule(['git', 'status'], 'allow');
      expect(store.match('git status')).toBe('allow');
      expect(store.match('git push')).toBe('prompt');
    });

    it('supports forbidden decision', () => {
      store.addRule(['rm', '-rf'], 'forbidden');
      expect(store.match('rm -rf /')).toBe('forbidden');
    });

    // 2026-09-05 真机：学到 ['find','.'] 后 `find . -delete` 被前缀放行免审批。
    it('a learned prefix that is itself a safe command does not cover the dangerous flags outside it', () => {
      store.addRule(['find', '.'], 'allow');
      expect(store.match('find . -name "*.ts"')).toBe('allow');
      expect(store.match('find . -delete')).toBeNull();
      expect(store.match('find . -exec rm {} \\;')).toBeNull();
    });

    it('a learned prefix that carries the risk itself keeps allowing', () => {
      store.addRule(['git', 'push'], 'allow');
      expect(store.match('git push origin main')).toBe('allow');
      store.addRule(['npm', 'install'], 'allow');
      expect(store.match('npm install lodash')).toBe('allow');
    });

    it('a learned npm install allow does not let a compound publish tail hitch a ride', () => {
      store.addRule(['npm', 'install'], 'allow');
      expect(store.match('npm install lodash')).toBe('allow');
      expect(store.match('npm install && npm publish')).toBeNull();
      expect(store.match('npm install; npm publish')).toBeNull();
      expect(store.match('npm install | npm publish')).toBeNull();
    });

    it('compound commands stay allowed only when every segment is independently allowed', () => {
      store.addRule(['npm', 'install'], 'allow');
      expect(store.match('npm install lodash && npm install express')).toBe('allow');
    });

    it('forbidden still applies to a compound command as a whole', () => {
      store.addRule(['rm', '-rf'], 'forbidden');
      expect(store.match('rm -rf /tmp && echo done')).toBe('forbidden');
    });

    it('rules loaded from a file without source are treated as learned and still guarded', () => {
      const dir = path.join(tmpDir, '.code-agent');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'exec-policy.json'), JSON.stringify({
        version: 1,
        rules: [{ pattern: ['find', '.'], decision: 'allow', createdAt: 1 }],
      }));
      const loaded = new ExecPolicyStore(tmpDir);
      expect(loaded.match('find . -name x')).toBe('allow');
      expect(loaded.match('find . -delete')).toBeNull();
    });

    it('builtin rules are not subject to the learned-prefix guard', () => {
      store.addRule(['find', '.'], 'allow', 'builtin');
      expect(store.match('find . -delete')).toBe('allow');
      store.addRule(['rm', '-v'], 'allow', 'builtin');
      expect(store.match('rm -v /tmp/demo.txt')).toBe('allow');
    });

    it('rejects previously persisted user allow rules for deletion programs on reload', () => {
      const dir = path.join(tmpDir, '.code-agent');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'exec-policy.json'), JSON.stringify({
        version: 1,
        rules: [
          { pattern: ['rm', '-v'], decision: 'allow', createdAt: 1, source: 'user' },
          { pattern: ['rm', '-rfv'], decision: 'allow', createdAt: 2, source: 'user' },
          { pattern: ['rm', '-r'], decision: 'allow', createdAt: 3, source: 'user' },
          { pattern: ['rm', '-rf'], decision: 'allow', createdAt: 4 },
          { pattern: ['rmdir', '-p'], decision: 'allow', createdAt: 5, source: 'user' },
          { pattern: ['unlink'], decision: 'allow', createdAt: 6, source: 'user' },
          { pattern: ['shred', '-u'], decision: 'allow', createdAt: 7, source: 'user' },
        ],
      }));

      const loaded = new ExecPolicyStore(tmpDir);
      expect(loaded.match('rm -v old-notes.txt')).toBeNull();
      expect(loaded.match('rm -v -rf /Users/u/dir')).toBeNull();
      expect(loaded.match('rm -rfv /Users/u/dir')).toBeNull();
      expect(loaded.match('rm -r drafts')).toBeNull();
      expect(loaded.match('rm -rf drafts')).toBeNull();
      expect(loaded.match('rmdir -p empty-dir')).toBeNull();
      expect(loaded.match('unlink old-notes.txt')).toBeNull();
      expect(loaded.match('shred -u secret.txt')).toBeNull();
    });

    it('blocks higher-risk escalations under a learned non-deletion prefix while keeping same-risk commands allowed', () => {
      const rules: PrefixRule[] = [
        { pattern: ['git', 'push'], decision: 'allow', createdAt: 1, source: 'user' },
        { pattern: ['git', 'reset'], decision: 'allow', createdAt: 2, source: 'user' },
        { pattern: ['git', 'clean'], decision: 'allow', createdAt: 3, source: 'user' },
        { pattern: ['chmod', '-R'], decision: 'allow', createdAt: 4, source: 'user' },
      ];

      expect(resolvePolicyDecision(rules, 'git push origin main')).toBe('allow');
      expect(resolvePolicyDecision(rules, 'git push --force origin main')).toBeNull();
      expect(resolvePolicyDecision(rules, 'git push -f origin main')).toBeNull();
      expect(learnedRuleCovers(rules[0], 'git push --force origin main')).toBe(false);

      expect(resolvePolicyDecision(rules, 'git reset HEAD~1')).toBe('allow');
      expect(resolvePolicyDecision(rules, 'git reset --hard HEAD~1')).toBeNull();

      expect(resolvePolicyDecision(rules, 'git clean -n')).toBe('allow');
      expect(resolvePolicyDecision(rules, 'git clean -fd')).toBeNull();

      expect(resolvePolicyDecision(rules, 'chmod -R 777 ./dir')).toBeNull();
      expect(resolvePolicyDecision(rules, 'chmod -R 755 ./dir')).toBeNull();
    });

    it('keeps BANNED_PREFIXES and forbidden rules intact', () => {
      expect(BANNED_PREFIXES.has('bash')).toBe(true);
      expect(BANNED_PREFIXES.has('sudo')).toBe(true);
      expect(BANNED_PREFIXES.has('rm')).toBe(false);
      store.addRule(['rm', '-rf'], 'forbidden');
      expect(store.match('rm -rf /Users/u/dir')).toBe('forbidden');
    });
  });

  // =================================================================    });

  // 学习
  // =================================================================    });


  describe('learnFromApproval', () => {
    it('does not persist executor approval across different write targets', async () => {
      const approved = 'env -u MODE printf ok > ./out.txt';
      const subsequent = 'env -u MODE printf overwritten > ./report.csv';
      const learned = store.learnFromApproval(approved);
      await store.save();
      const reloaded = new ExecPolicyStore(tmpDir);
      const patterns = reloaded.getRules().map(rule => rule.pattern);
      const decision = reloaded.match(subsequent);
      console.info('APPROVAL_PREFIX_PROBE', JSON.stringify({ learned, patterns, subsequent, decision }));
      expect({ learned, patterns, decision }).toEqual({ learned: false, patterns: [], decision: null });
    });

    it.each([
      ['env -u MODE', ['env', '-u']],
      ['env --unset=MODE', ['env', '--unset=MODE']],
      ['env MODE=1', ['env', 'MODE=1']],
      ['env', ['env', 'printf']],
      ['xargs -n 1', ['xargs', '-n']],
      ['xargs', ['xargs', 'printf']],
    ])('keeps %s approval local to one command, including previously saved rules', async (wrapper, pattern) => {
      const approved = `${wrapper} printf ok > ./out.txt`;
      const subsequent = `${wrapper} printf x > ./other.csv`;
      expect(store.learnFromApproval(approved)).toBe(false);
      expect(store.getRules()).toEqual([]);
      // Simulate a persisted rule learned before the guard was fixed.
      store.addRule(pattern, 'allow');
      await store.save();
      const reloaded = new ExecPolicyStore(tmpDir);
      expect(reloaded.match(subsequent)).toBeNull();
      expect(reloaded.match(`${wrapper} tee ./other.csv`)).toBeNull();
    });

    it('does not learn delegated operations even without shell redirection', () => {
      expect(store.learnFromApproval('env tee ./out.txt')).toBe(false);
      expect(store.learnFromApproval('xargs chmod 777')).toBe(false);
      expect(store.learnFromApproval('xargs')).toBe(false);
    });

    it('preserves ordinary printf learning and its redirection guard', async () => {
      expect(store.learnFromApproval('printf ok > ./out.txt')).toBe(false);
      expect(store.getRules()).toEqual([]);
      expect(store.learnFromApproval('printf ok')).toBe(true);
      await store.save();
      const reloaded = new ExecPolicyStore(tmpDir);
      expect(reloaded.getRules().map(rule => rule.pattern)).toEqual([['printf', 'ok']]);
      expect(reloaded.match('printf ok more')).toBe('allow');
      expect(reloaded.match('printf ok > ./other.csv')).toBeNull();
    });

    it('learns prefix from approved command', () => {
      const learned = store.learnFromApproval('npm install lodash');
      expect(learned).toBe(true);
      expect(store.match('npm install')).toBe('allow');
      expect(store.match('npm install express')).toBe('allow');
    });

    it('does not learn banned prefixes', () => {
      expect(store.learnFromApproval('python3 script.py')).toBe(false);
      expect(store.learnFromApproval('bash -c "ls"')).toBe(false);
      expect(store.learnFromApproval('sudo rm -rf /')).toBe(false);
      expect(store.learnFromApproval('node script.js')).toBe(false);
    });

    it.each([
      'env npm install lodash',
      'nohup npm install lodash',
      'timeout 5 npm install lodash',
      'command npm install lodash',
    ])('does not learn a wrapper prefix: %s', (command) => {
      expect(store.learnFromApproval(command)).toBe(false);
      expect(store.getRules()).toEqual([]);
    });

    it('does not learn a variable command prefix', () => {
      expect(store.learnFromApproval('$RUNNER --version')).toBe(false);
      expect(store.getRules()).toEqual([]);
    });

    it('does not learn a prefix that leaves the approved risk outside it', () => {
      expect(store.learnFromApproval('find . -delete')).toBe(false);
      expect(store.learnFromApproval('find /tmp -exec rm {} \\;')).toBe(false);
      expect(store.getRules()).toHaveLength(0);
      // 风险在前缀里的照学
      expect(store.learnFromApproval('git push origin main')).toBe(true);
    });

    it('does not learn duplicate rules', () => {
      store.learnFromApproval('npm install lodash');
      const secondLearn = store.learnFromApproval('npm install express');
      expect(secondLearn).toBe(false); // same prefix ["npm", "install"]
      expect(store.getRules().length).toBe(1);
    });

    it('handles single-word commands', () => {
      const learned = store.learnFromApproval('make');
      expect(learned).toBe(true);
      expect(store.match('make build')).toBe('allow');
    });

    it('learns from compound commands (first part)', () => {
      // 只取前两个 token
      const learned = store.learnFromApproval('tsc --noEmit --pretty');
      expect(learned).toBe(true);
      expect(store.match('tsc --noEmit')).toBe('allow');
    });

    it('does not learn a prefix from a compound command approval', () => {
      expect(store.learnFromApproval('npm install && npm publish')).toBe(false);
      expect(store.getRules()).toEqual([]);
    });

    it.each([
      'rm -v old-notes.txt',
      'rm -v /tmp/old-notes.txt',
      'rm -rfv drafts',
      'rm -r drafts',
      'rmdir empty-dir',
      'unlink old-notes.txt',
      'shred -u secret.txt',
    ])('never learns a permanent allow prefix for deletion command: %s', (command) => {
      expect(store.learnFromApproval(command)).toBe(false);
      expect(store.getRules()).toEqual([]);
      expect(store.match('rm -v -rf /Users/u/dir')).toBeNull();
      expect(store.match('rm -rfv /Users/u/dir')).toBeNull();
    });

    it('does not learn prefixes whose risk is lower than the approved command', () => {
      expect(store.learnFromApproval('git push --force origin main')).toBe(false);
      expect(store.learnFromApproval('git reset --hard HEAD~1')).toBe(false);
      expect(store.learnFromApproval('git clean -fd')).toBe(false);
      expect(store.learnFromApproval('chmod -R 777 ./dir')).toBe(false);
      expect(store.getRules()).toEqual([]);
    });

    it('learns git push from a normal push without allowing force push later', () => {
      expect(store.learnFromApproval('git push origin main')).toBe(true);
      expect(store.match('git push origin main')).toBe('allow');
      expect(store.match('git push --force origin main')).toBeNull();
    });
  });

  // =================================================================    });

  // 持久化
  // =================================================================    });


  describe('persistence', () => {
    it('saves and loads rules', async () => {
      store.addRule(['npm', 'install'], 'allow');
      store.addRule(['make', 'build'], 'allow');
      await store.save();

      // 创建新实例，应该从磁盘加载
      const store2 = new ExecPolicyStore(tmpDir);
      expect(store2.match('npm install lodash')).toBe('allow');
      expect(store2.match('make build')).toBe('allow');
    });

    it('creates directory if needed', async () => {
      const deepDir = path.join(tmpDir, 'deep', 'nested');
      const deepStore = new ExecPolicyStore(deepDir);
      deepStore.addRule(['test'], 'allow');
      await deepStore.save();

      const policyFile = path.join(deepDir, '.code-agent', 'exec-policy.json');
      expect(fs.existsSync(policyFile)).toBe(true);
    });

    it('handles corrupt file gracefully', () => {
      const dir = path.join(tmpDir, '.code-agent');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'exec-policy.json'), 'not json!!');

      // Should not throw, just start fresh
      const corruptStore = new ExecPolicyStore(tmpDir);
      expect(corruptStore.getRules().length).toBe(0);
    });
  });

  // =================================================================    });

  // 边界场景
  // =================================================================    });


  describe('edge cases', () => {
    it('handles empty command', () => {
      expect(store.match('')).toBeNull();
    });

    it('handles command with extra spaces', () => {
      store.addRule(['npm', 'install'], 'allow');
      expect(store.match('  npm   install  lodash  ')).toBe('allow');
    });

    it('handles quoted arguments', () => {
      store.addRule(['grep'], 'allow');
      expect(store.match('grep "hello world" file.txt')).toBe('allow');
    });

    it('learnFromApproval ignores empty commands', () => {
      expect(store.learnFromApproval('')).toBe(false);
      expect(store.learnFromApproval('   ')).toBe(false);
    });
  });
});
