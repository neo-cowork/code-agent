import type { MessageMetadata } from '@shared/contract';

const INTERNAL_DISPATCH_SIGNATURES = [
  /window\.__INTERACTIVE_TEST__\.runSmokeTest\s*\(/i,
  /Playwright\s*的\s*recordVideo/i,
  /不得用代码绘制假视频或静态幻灯片冒充试玩/,
  /demo-source\.txt.*SHA-256/i,
  /\[background-task-dispatch\]/i,
  /^<delegated_task>/i,
];

const INTERNAL_DISPATCH_STRONG_COMBO = [
  /验证要求[：:]/,
  /ffprobe/i,
  /python-pptx/i,
  /Playwright/i,
  /runSmokeTest/i,
  /SHA-256/i,
  /不要修改工作目录之外的用户文件/,
];

/**
 * 防御性识别后台子任务内部执行指令，防止历史 DB 残留或异常回填的 ~1500 字内部指令
 * 被渲染成普通用户气泡（NEO-087，配合 @delivery-fixer 后端根源修复）。
 */
export function isInternalBackgroundDispatchPrompt(
  content: string | undefined,
  metadata?: MessageMetadata,
): boolean {
  const metaRecord = metadata as Record<string, unknown> | undefined;
  if (metaRecord?.relayedInput === 'delegated-task' || metaRecord?.internalDispatch === true) {
    return true;
  }
  const text = (content ?? '').trim();
  if (!text) return false;
  if (INTERNAL_DISPATCH_SIGNATURES.some((re) => re.test(text))) {
    return true;
  }
  if (text.length >= 450) {
    const hits = INTERNAL_DISPATCH_STRONG_COMBO.filter((re) => re.test(text)).length;
    if (hits >= 3) return true;
  }
  return false;
}
