/** Stands in for a reply that held nothing but a suggestion the user has already dealt with. */
export const nothingNewToAdd = {
  zh: '这次没有新的内容要补充。',
  en: 'Nothing new to add this time.',
} as const;

/** The new-role suggestion a role is shown as an example. A wake leaves the reason out. */
export const newRoleExampleCopy = {
  zh: {
    title: '设立供应商跟进专员',
    reason: '报价每周都要跟进，值得交给专人。',
    draft: { name: '供应商跟进专员', responsibilities: '跟踪报价和交付承诺', initialRoutine: '每周检查待回复报价，起草跟进清单' },
  },
  en: {
    title: 'Create a supplier liaison',
    reason: 'Quotes need following up every week, so this is worth a dedicated owner.',
    draft: { name: 'Supplier liaison', responsibilities: 'Track quotes and delivery commitments', initialRoutine: 'Review outstanding quotes weekly and draft a follow-up list' },
  },
} as const;
