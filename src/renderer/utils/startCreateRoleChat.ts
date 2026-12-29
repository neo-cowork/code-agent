// ============================================================================
// startCreateRoleChat — 对话式建角色入口的统一触发器（role-creation-flow §7）
//
// 能力中心 · 专家的"+ 新建角色"按钮与状态栏 AgentSwitcher 的"＋ 新建角色"
// 共用这条路径：关闭设置 → 起一个新会话 → 打开就地确认卡。
//
// 种子用**确定性 slash 调用** `/create-role`（而非自然语言）：conversationRuntime 的
// resolveSkillInvocation 命中 DIRECT_SLASH_PATTERN（置信 1），强制进入 create-role 上下文，
// propose_role 才会被预加载并可见。自然语言种子靠模型自选 Skill: 工具不可靠（与 edit-role
// 同根因，见 [[feedback_conversational_skill_entry_needs_deterministic_slash_seed]]）。
// ============================================================================

import { useAppStore } from '../stores/appStore';
import { useSessionStore } from '../stores/sessionStore';
import { languages } from '../i18n';

interface CreateRoleChat {
  /** Show the confirmation-only composer, optionally with a draft to edit. */
  open: (prefill?: string) => void;
  /** Leave the unused session and go back to where the user was. */
  discard: () => Promise<void>;
}

/** Undefined means no session was created. The session store has already told the user why. */
export async function prepareCreateRoleChat(): Promise<CreateRoleChat | undefined> {
  const app = useAppStore.getState();
  // 从设置页触发时先关闭设置弹层，回到聊天
  app.setShowSettings(false);

  const previousSessionId = useSessionStore.getState().currentSessionId;
  // 标题按当前界面语言写入；展示层（getDisplaySessionTitle）再按语言换回，存量行同样生效
  const session = await useSessionStore.getState().createSession(languages[app.language].settings.roles.newRole);
  if (!session) return;

  return {
    open: (prefill = '') => {
      window.dispatchEvent(new CustomEvent('app:openSeedComposer', { detail: { kind: 'role', initialText: prefill } }));
    },
    discard: async () => {
      const store = useSessionStore.getState();
      if (previousSessionId && store.currentSessionId === session.id) await store.switchSession(previousSessionId);
      await store.deleteSession(session.id);
    },
  };
}

export async function startCreateRoleChat(): Promise<void> {
  (await prepareCreateRoleChat())?.open();
}
