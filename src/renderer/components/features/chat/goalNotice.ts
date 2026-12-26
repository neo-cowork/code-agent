// ============================================================================
// /goal 生命周期通知消息（聊天区卡片）
//
// "开启目标 / 目标已完成 / 目标已中止" 都是宿主落库的 role='system' 行：卡片内容放在
// metadata.goalNotice（systemEventRegistry 的登记键），正文恒空，按登记表投影成
// goal_notice 节点，由 GoalNoticeMessage 渲染。切会话、重启后都还在。
// 这里只负责渲染端乐观插入的开始卡。
// ============================================================================

import type { Message } from '../../../../shared/contract';
import { goalNoticeMessageId } from '../../../../shared/contract/message';
import type { GoalNoticeMetadata } from '../../../../shared/contract/message';
import type { SystemEventMessageMetadata } from '../../../../shared/contract/systemEventRegistry';

export type GoalNoticePayload = GoalNoticeMetadata;

/**
 * 乐观开始卡。id 由开启话的消息 id（clientMessageId）派生，与宿主落库的开始行一致：
 * 重载拿到落库行时按 id 合并，同一句开启话只有一张。
 */
export function buildGoalNoticeMessage(payload: GoalNoticePayload, openingMessageId: string): Message {
  return {
    id: goalNoticeMessageId('start', openingMessageId),
    role: 'system',
    content: '',
    timestamp: Date.now(),
    metadata: { goalNotice: payload } satisfies SystemEventMessageMetadata,
  };
}
