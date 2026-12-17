// ============================================================================
// 权限档词汇 —— 会话档与专家档共用的唯一真源
// ============================================================================
// 此前是两套并存：会话档（底栏）叫「安全模式 / 只读探索 / 自动编辑 / YOLO 模式」，
// 专家档（安全页 + 装包摘要卡）叫「严格 / 标准 / 放手」。同一个概念两种叫法，
// 用户要学两遍；「YOLO 模式」还用玩笑词命名了风险最高的那一档。
//
// 现在两边都 import 这里。作用域说明（「这次对话」vs「这个专家」）各自保留在
// 对应的 description/hint 里；行为相同的档位共用一个主标签，行为不同的各起各名
// （会话 default 只在文件夹外问，专家 strict 每步都问）。
//
// 词汇取业界通行叫法（Cursor / Claude Code / Codex 用户已经见过），不自造词。
// ============================================================================

export const permissionVocabularyZh = {
  /** 每一步都先问你 —— 专家档 strict */
  ask: '每次先问我',
  /** 工作文件夹内直接写，命令关在沙盒里直接跑；写到别处、删除和网络操作才问 —— 会话档 default。和 strict 行为不同，别再并回一个词 */
  askOutsideFolder: '文件夹外先问我',
  /** 只看不动 —— 会话档 readOnly（专家档没有这一档） */
  readOnly: '只读',
  /** 常规操作自己来，风险操作才问你 —— 会话档 acceptEdits / 专家档 development */
  autoApprove: '替我审批',
  /** 不受限制 —— 会话档 bypassPermissions / 专家档 ci。危险档，UI 上必须有警示色 */
  fullAccess: '完全访问权限',
  /** 批准只作用于尚未执行的当前动作，不回滚已经发生的操作 */
  approvalEffectBoundary: '批准只作用于即将发生的这个动作，不能撤回已经完成的操作。',
  /** 目标或影响不明确时的用户决策底线 */
  uncertainActionWarning: '如果无法识别动作的目标或影响，请不要批准。',
};

export const permissionVocabularyEn: typeof permissionVocabularyZh = {
  ask: 'Ask every time',
  askOutsideFolder: 'Ask outside folder',
  readOnly: 'Read only',
  autoApprove: 'Approve for me',
  fullAccess: 'Full access',
  approvalEffectBoundary: 'Approval applies only to this upcoming action; it cannot undo actions already completed.',
  uncertainActionWarning: 'Do not approve an action if you cannot identify its target or impact.',
};
