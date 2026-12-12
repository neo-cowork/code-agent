import { describe, expect, it } from 'vitest';
import {
  buildInheritanceRows,
  buildPermissionModeRows,
  buildPermissionRuleSummary,
  parsePermissionRules,
} from '../../../src/renderer/components/features/settings/tabs/GeneralSettings';

describe('GeneralSettings management helpers', () => {
  it('parses permission rules by trimming blank lines', () => {
    expect(parsePermissionRules('\n Bash(git push *) \n\nWrite(*.env)\n')).toEqual([
      'Bash(git push *)',
      'Write(*.env)',
    ]);
  });

  it('builds permission mode rows with selected state and risk labels', () => {
    const rows = buildPermissionModeRows('acceptEdits');

    expect(rows).toHaveLength(4);
    expect(rows[1]).toMatchObject({
      id: 'readOnly',
      selected: false,
      actionLabel: '切换',
      riskLevel: 'low',
      riskLabel: '低风险',
    });
    expect(rows[2]).toMatchObject({
      id: 'acceptEdits',
      selected: true,
      actionLabel: '当前模式',
      riskLevel: 'medium',
      riskLabel: '中风险',
    });
    expect(rows[3]).toMatchObject({
      id: 'bypassPermissions',
      selected: false,
      actionLabel: '切换',
      riskLevel: 'high',
    });
  });

  it('builds inheritance rows with recommended and warning metadata', () => {
    const rows = buildInheritanceRows('strict-inherit');

    expect(rows[0]).toMatchObject({
      id: 'strict-inherit',
      selected: true,
      recommended: true,
      exposureLabel: '永不扩张',
    });
    expect(rows[2]).toMatchObject({
      id: 'independent',
      selected: false,
      statusLabel: '谨慎使用',
      exposureLabel: '可能扩张',
    });
    expect(rows[2].warning).toBe('选择后，子 Agent 可能不经你确认就修改文件或运行命令；改回「严格继承」后，它的权限不会超过主对话。只在排查问题时短暂使用。');
  });

  it('summarizes deny, ask, and allow rule counts', () => {
    expect(buildPermissionRuleSummary({
      denyRules: 'Bash(rm -rf *)\nWrite(/etc/*)',
      askRules: '\nBash(git push *)',
      allowRules: 'Read(*)\n\nBash(ls *)',
    })).toEqual({
      denyCount: 2,
      askCount: 1,
      allowCount: 2,
      totalCount: 5,
      highestPriority: '禁止',
    });
  });

  it('uses the strongest available priority when no deny rules exist', () => {
    expect(buildPermissionRuleSummary({
      denyRules: '',
      askRules: '',
      allowRules: 'Read(*)',
    })).toMatchObject({
      totalCount: 1,
      highestPriority: '直接允许',
    });
  });

  it('excludes invalid rules from counts and priority', () => {
    expect(buildPermissionRuleSummary({
      denyRules: 'Foo((',
      askRules: '',
      allowRules: 'Read(*)',
    })).toMatchObject({
      denyCount: 0,
      allowCount: 1,
      totalCount: 1,
      highestPriority: '直接允许',
    });
  });

  it('validates Bash wildcard rules according to their list', () => {
    expect(buildPermissionRuleSummary({
      denyRules: 'Bash(*)',
      askRules: 'Bash(*)',
      allowRules: 'Bash(*)',
    })).toMatchObject({
      denyCount: 1,
      askCount: 1,
      allowCount: 0,
      totalCount: 2,
      highestPriority: '禁止',
    });
  });
});
