import { describe, expect, it } from 'vitest';
import {
  formatRoleCadenceJobCopy,
  isFactoryRoleCadenceDescription,
  isFactoryRoleCadenceName,
  localizeBuiltinRole,
  localizeStoredBuiltinRoleName,
  localizeStoredMemberName,
} from '../../src/shared/localizeBuiltinRole';

describe('localizeBuiltinRole', () => {
  it('shows pinyin name and English profession for built-in experts in en', () => {
    expect(localizeBuiltinRole('牧之', { name: '牧之', profession: '资深产品经理' }, 'en'))
      .toEqual({ name: 'Muzhi', profession: 'Senior Product Manager' });
    expect(localizeBuiltinRole('数据分析师', { name: '知微', profession: '数据分析师' }, 'en'))
      .toEqual({ name: 'Zhiwei', profession: 'Data Analyst' });
    expect(localizeBuiltinRole('研究员', { name: '研究员', profession: '研究员' }, 'en').name).toBe('Researcher');
  });

  it('names the cloud-shelf packs by their real profession', () => {
    expect(localizeBuiltinRole('岚析', { name: '岚析', profession: '增长分析师' }, 'en')).toEqual({ name: 'Lanxi', profession: 'Growth Analyst' });
    expect(localizeBuiltinRole('映川', { name: '映川', profession: '视觉设计师' }, 'en')).toEqual({ name: 'Yingchuan', profession: 'Visual Designer' });
  });

  it('resolves the zh display name of the data analyst (知微) too', () => {
    expect(localizeBuiltinRole('知微', { name: '知微' }, 'en').name).toBe('Zhiwei');
  });

  it('returns inputs unchanged in zh', () => {
    const parts = { name: '牧之', profession: '资深产品经理' };
    expect(localizeBuiltinRole('牧之', parts, 'zh')).toBe(parts);
  });

  it('leaves custom / unknown roles untouched in en', () => {
    const parts = { name: '我的助手', profession: '写作' };
    expect(localizeBuiltinRole('我的助手', parts, 'en')).toBe(parts);
    expect(localizeBuiltinRole('toString', { name: 'x' }, 'en')).toEqual({ name: 'x' });
  });

  it('keeps an empty profession empty', () => {
    expect(localizeBuiltinRole('溯真', { name: '溯真', profession: '' }, 'en')).toEqual({ name: 'Suzhen', profession: '' });
    expect(localizeBuiltinRole('溯真', { name: '溯真' }, 'en')).toEqual({ name: 'Suzhen', profession: undefined });
  });

  it('has no CJK in any English name or profession', () => {
    for (const id of ['数据分析师', '牧之', '溯真', '青禾', '明镜', '持衡', '记言', '万卷', '岚析', '映川', '研究员']) {
      const r = localizeBuiltinRole(id, { name: id, profession: id }, 'en');
      expect(`${r.name}${r.profession}`).not.toMatch(/\p{Script=Han}/u);
    }
  });

  it('localizes a stored memberName that is a name or a profession (en only)', () => {
    expect(localizeStoredMemberName('资深产品经理', 'en')).toBe('Senior Product Manager');
    expect(localizeStoredMemberName('牧之', 'en')).toBe('Muzhi');
    expect(localizeStoredMemberName('资深产品经理', 'zh')).toBe('资深产品经理');
    expect(localizeStoredMemberName('我的助手', 'en')).toBe('我的助手');
  });

  it('maps stored built-in role names bidirectionally and leaves custom names untouched', () => {
    expect(localizeStoredBuiltinRoleName('牧之', 'en')).toBe('Muzhi');
    expect(localizeStoredBuiltinRoleName('知微', 'en')).toBe('Zhiwei');
    expect(localizeStoredBuiltinRoleName('数据分析师', 'en')).toBe('Zhiwei');
    expect(localizeStoredBuiltinRoleName('Muzhi', 'zh')).toBe('牧之');
    expect(localizeStoredBuiltinRoleName('Zhiwei', 'zh')).toBe('数据分析师');
    expect(localizeStoredBuiltinRoleName('Researcher', 'zh')).toBe('研究员');
    expect(localizeStoredBuiltinRoleName('我的助手', 'en')).toBe('我的助手');
    expect(localizeStoredBuiltinRoleName('CustomBot', 'zh')).toBe('CustomBot');
    expect(localizeStoredBuiltinRoleName('toString', 'zh')).toBe('toString');
    // Custom role whose id collides with a built-in English name is not remapped to the built-in zh role
    expect(localizeStoredBuiltinRoleName('Researcher', 'zh', 'Researcher')).toBe('Researcher');
    expect(localizeStoredBuiltinRoleName('Researcher', 'zh', '研究员')).toBe('研究员');
  });

  it('formats canonical role cadence job copy and identifies factory names/descriptions without clobbering edits', () => {
    expect(formatRoleCadenceJobCopy('牧之', 'en')).toEqual({
      name: '[Cadence] Muzhi',
      description: 'Muzhi checks in on schedule and tells you when something is worth knowing',
    });
    expect(formatRoleCadenceJobCopy('牧之', 'zh')).toEqual({
      name: '[Cadence] 牧之',
      description: '牧之 定时醒来巡检，有值得你知道的事再告诉你',
    });
    expect(isFactoryRoleCadenceName('[Cadence] 牧之', '牧之')).toBe(true);
    expect(isFactoryRoleCadenceName('[Cadence] Muzhi', '牧之')).toBe(true);
    expect(isFactoryRoleCadenceName('[Cadence] 牧之周报', '牧之')).toBe(false);
    expect(isFactoryRoleCadenceDescription(undefined)).toBe(true);
    expect(isFactoryRoleCadenceDescription('   ')).toBe(true);
    expect(isFactoryRoleCadenceDescription('角色主动性：牧之 定时醒来巡检（内部文档）', '牧之')).toBe(true);
    expect(isFactoryRoleCadenceDescription('牧之 定时醒来巡检，有值得你知道的事再告诉你', '牧之')).toBe(true);
    expect(isFactoryRoleCadenceDescription('Muzhi checks in on schedule and tells you when something is worth knowing', '牧之')).toBe(true);
    expect(isFactoryRoleCadenceDescription('只在工作日。牧之 定时醒来巡检，有值得你知道的事再告诉你', '牧之')).toBe(false);
    expect(isFactoryRoleCadenceDescription('只在工作日。牧之 定时醒来巡检，有值得你知道的事再告诉你')).toBe(false);
    expect(isFactoryRoleCadenceDescription('角色主动性：自定义备注', '牧之')).toBe(false);
    expect(isFactoryRoleCadenceDescription('Custom user note', '牧之')).toBe(false);
    expect(isFactoryRoleCadenceDescription('Muzhi checks in on schedule and tells you when something is worth knowing (edited)', '牧之')).toBe(false);
  });
});
