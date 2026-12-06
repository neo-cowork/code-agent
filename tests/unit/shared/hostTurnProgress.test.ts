import { describe, expect, it } from 'vitest';
import { getHostTurnProgress } from '../../../src/shared/i18n/hostTurnProgress';

const zh = getHostTurnProgress('zh');
const en = getHostTurnProgress('en');

describe('host artifact and inference progress copy', () => {
  it.each([
    ['context limit', zh.contextLimit, en.contextLimit, '上下文超限'],
    ['model disconnect', zh.modelConnectionDropped, en.modelConnectionDropped, '模型连接中断，正在换一种方式重新生成产物…'],
    ['fix timeout', zh.artifactFixTimeout, en.artifactFixTimeout, '写入修正内容超时，正在精简后重试…'],
    ['Max Mode', zh.maxModeDrafting(3), en.maxModeDrafting(3), 'Max Mode：3 个候选并行起草中...'],
    ['checking', zh.artifactChecking, en.artifactChecking, '正在检查产物能否正常使用…'],
    ['structure check', zh.artifactStructureFailed, en.artifactStructureFailed, '产物结构检查没通过，正在准备修复…'],
    ['repair attempt', zh.artifactRepairAttempt(1, 4), en.artifactRepairAttempt(1, 4), '产物检查没通过，正在准备第 1/4 次修复…'],
    ['regenerating', zh.artifactRepairRegenerating, en.artifactRepairRegenerating, '几轮修复没有进展，改为重新生成…'],
    ['delivering', zh.artifactRepairDelivering, en.artifactRepairDelivering, '修复没有新进展，准备交付目前最好的版本…'],
    ['check passed', zh.artifactCheckPassed, en.artifactCheckPassed, '产物检查通过'],
    ['writing', zh.artifactWritingFix, en.artifactWritingFix, '正在写入修正内容…'],
    ['reviewing', zh.artifactReviewingFix, en.artifactReviewingFix, '正在检查需要修正的内容…'],
    ['organizing', zh.artifactOrganizing, en.artifactOrganizing, '正在整理结果…'],
    [
      'heartbeat',
      zh.artifactWaitHeartbeat(zh.artifactWritingFix, 12),
      en.artifactWaitHeartbeat(en.artifactWritingFix, 12),
      '正在写入修正内容… 已等待 12 秒，模型仍在处理。',
    ],
  ])('%s preserves Chinese copy and contains no CJK in English', (_name, chinese, english, original) => {
    expect(chinese).toBe(original);
    expect(english).not.toMatch(/[一-鿿]/);
  });
});
