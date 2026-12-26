// ============================================================================
// 「等你处理」状态标签的唯一文案源（N-FIX-UX-WAITING-LABEL-APPROVE-VS-CONFIRM）
//
// 规范（按语言 × 状态类）：
//   审批（approval：命令/操作待用户放行）
//     zh  等你确认          带事项：等你确认：{label}（全角冒号）
//     en  Needs your approval   带事项：Needs your approval: {label}
//   有明确提问或后台等待时显示具体原因；只有汇总信号时保留通用状态。
// 侧栏、聊天状态行、任务栏、概览、自动化、审批通知的状态标签一律从这里取，禁止再写字面量
// （由 tests/renderer/i18n/waitingOnUserLabelsGate.test.ts 静态扫描守住）。
// 不在范围：审批/提问卡片标题与按钮、「N 个操作等你确认」计数句。
// ============================================================================
export const WAITING_ON_USER_LABELS: Record<
  'zh' | 'en',
  {
    approval: string;
    approvalWithLabel: string;
    generic: string;
    question: string;
    background: string;
    short: Record<'permission' | 'question' | 'background', string>;
  }
> = {
  zh: {
    approval: '等你确认',
    approvalWithLabel: '等你确认：{label}',
    generic: '等你确认',
    question: '在等你回答',
    background: '后台任务在等你处理',
    short: { permission: '待批准', question: '待回答', background: '后台在等' },
  },
  en: {
    approval: 'Needs your approval',
    approvalWithLabel: 'Needs your approval: {label}',
    generic: 'Waiting for you',
    question: 'Waiting for your answer',
    background: 'Background task needs your input',
    short: { permission: 'Needs approval', question: 'Needs answer', background: 'Background waiting' },
  },
};
