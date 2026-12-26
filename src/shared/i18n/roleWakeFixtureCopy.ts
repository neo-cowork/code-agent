// Deterministic local-model scenario for the wake → propose_role confirmation flow.
export const roleWakeFixtureCopy = {
  zh: {
    evidence: '三周询价',
    summary: '连续三周的调研都需要跟进报价，建议由专人接手。',
    rationale: '连续三周都需要跟进报价。',
    title: '安排专人跟进供应商',
    draft: {
      name: '供应商联络员',
      responsibilities: '追踪供应商报价和交付承诺',
      initialRoutine: '每周核对待回复的报价',
    },
    friday: '每周五核对待回复的报价',
    revision: '改为下午',
    afternoon: '每周五下午核对待回复的报价',
    instructions: '追踪供应商报价和交付承诺。每周五核对待回复的报价，列出待办。',
    revisedInstructions: '追踪供应商报价和交付承诺。每周五下午核对待回复的报价，列出待办。',
    review: '请核对角色草案。',
    empty: '暂无其他建议。',
  },
  en: {
    evidence: 'Three weeks of quote requests',
    summary: 'The last three weeks of research all required quote follow-up. I suggest assigning a specialist.',
    rationale: 'Quotes needed follow-up three weeks in a row.',
    title: 'Assign a dedicated supplier liaison',
    draft: {
      name: 'Supplier Liaison',
      responsibilities: 'Track supplier quotes and delivery commitments',
      initialRoutine: 'Check outstanding quotes weekly',
    },
    friday: 'Check outstanding quotes every Friday',
    revision: 'Move it to the afternoon',
    afternoon: 'Check outstanding quotes every Friday afternoon',
    instructions: 'Track supplier quotes and delivery commitments. Check outstanding quotes every Friday and list action items.',
    revisedInstructions: 'Track supplier quotes and delivery commitments. Check outstanding quotes every Friday afternoon and list action items.',
    review: 'Please review the role draft.',
    empty: 'No other suggestions.',
  },
};
