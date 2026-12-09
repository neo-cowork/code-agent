export const backgroundQuestionCopy = {
  zh: {
    helper: '后台助手',
    notificationTitle: '等待回答',
    notificationBodyFallback: '请回答问题',
    stopped: '应用重启后，这位助手已停止。你的回答会发到主聊天。',
    noThanks: '不用了',
    handoff: (name: string, answers: { question: string; answer: string }[]) =>
      `${name}在应用重启前问我：${answers.map(({ question, answer }) => `${question} 我的回答：${answer}`).join('\n')}。这位助手已停止，请根据我的回答继续完成它未做完的工作。`,
  },
  en: {
    helper: 'Background helper',
    notificationTitle: 'Answer needed',
    notificationBodyFallback: 'Please answer the question',
    stopped: 'This helper stopped because the app restarted. Your answer goes to the main chat.',
    noThanks: 'No thanks',
    handoff: (name: string, answers: { question: string; answer: string }[]) =>
      `${name} asked me before the app restarted: ${answers.map(({ question, answer }) => `${question} My answer: ${answer}`).join('\n')}. It has stopped; please carry on with what it had not finished using this answer.`,
  },
};
