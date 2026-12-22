// ============================================================================
// Member View Store - 正在查看哪位团队成员
// ============================================================================
// 纯视图态：有值时聊天区渲染这位成员的对话，输入框被「回主会话」覆盖层挡住
// （人只跟团长说话，不跟成员说话）。换会话由 App 常驻的 useMemberViewNavigation 清空，不跟聊天列挂载走。
// 独立成 store 而不是塞进 appStore：那边已经顶到 max-lines，且这是一个自洽的小关注点。
// ============================================================================

import { create } from 'zustand';

interface LaunchReveal {
  sessionId: string;
  launchId: string;
}

interface MemberViewState {
  viewingMemberId: string | null;
  /** 每次打开成员都加一，再次打开同一位也算，窄屏据此把聊天列让回来。 */
  memberOpenSeq: number;
  setViewingMemberId: (memberId: string | null) => void;
  /** 回到主时间线并把这张启动审批卡滚进视口；时间线可能正在重挂载，所以留在 store 里等它消费。 */
  launchReveal: LaunchReveal | null;
  revealLaunch: (target: LaunchReveal | null) => void;
  /** 这位成员待你决定的事项，等决策槽挂载后选中它；窄屏时决策槽可能还没挂载。 */
  approvalReveal: string | null;
  revealApproval: (memberId: string | null) => void;
}

export const useMemberViewStore = create<MemberViewState>()((set) => ({
  viewingMemberId: null,
  memberOpenSeq: 0,
  setViewingMemberId: (memberId) => set((state) => (memberId
    ? { viewingMemberId: memberId, memberOpenSeq: state.memberOpenSeq + 1 }
    : { viewingMemberId: null })),
  launchReveal: null,
  revealLaunch: (target) => set(target ? { launchReveal: target, viewingMemberId: null } : { launchReveal: null }),
  approvalReveal: null,
  revealApproval: (memberId) => set(memberId ? { approvalReveal: memberId, viewingMemberId: null } : { approvalReveal: null }),
}));
