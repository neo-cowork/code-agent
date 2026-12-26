/** Card shown when another background task would exceed what can run at once. */

type Locale = 'zh' | 'en';

interface OverflowCopy {
  header: string;
  queueLabel: string;
  declineLabel: string;
  replacePrefix: string;
  queueDescription: string;
  declineDescription: string;
  replaceDescription: (runningName: string, nextName: string) => string;
  questionWithReplace: (shortName: string) => string;
  questionWithoutReplace: (shortName: string) => string;
  unansweredFallback: (shortName: string) => string;
  declinedReceipt: (shortName: string) => string;
  queuedChoicePrefix: string;
}

const COPY: Record<Locale, OverflowCopy> = {
  zh: {
    header: '任务已满',
    queueLabel: '排队',
    declineLabel: '暂不创建',
    replacePrefix: '替换',
    queueDescription: '前面的任务做完后，这个会自动开始。',
    declineDescription: '这次先不创建这个后台任务。',
    replaceDescription: (runningName, nextName) => `先停掉「${runningName}」，再开始「${nextName}」。`,
    questionWithReplace: (shortName) => `后台同时能做的任务已经满了，「${shortName}」要排队等前面的做完，还是换掉一件正在做的？`,
    questionWithoutReplace: (shortName) => `后台同时能做的任务已经满了，「${shortName}」要排队等前面的做完，还是先不做？`,
    unansweredFallback: (shortName) => `后台同时能做的任务已经满了，任务「${shortName}」尚未创建，也没有加入排队。要排队等前面的做完，请回复“排队”。`,
    declinedReceipt: (shortName) => `用户选择了暂不创建，后台任务「${shortName}」未创建，也未加入排队。`,
    queuedChoicePrefix: '你已选择排队，无需再次选择。',
  },
  en: {
    header: 'Background tasks full',
    queueLabel: 'Queue',
    declineLabel: 'Not now',
    replacePrefix: 'Replace ',
    queueDescription: 'It starts automatically when an earlier task finishes.',
    declineDescription: 'Do not create this background task.',
    replaceDescription: (runningName, nextName) => `Stop "${runningName}" first, then start "${nextName}".`,
    questionWithReplace: (shortName) => `Only so many background tasks can run at once. Should "${shortName}" wait until an earlier one finishes, or replace one that is running?`,
    questionWithoutReplace: (shortName) => `Only so many background tasks can run at once. Should "${shortName}" wait until an earlier one finishes, or not start now?`,
    unansweredFallback: (shortName) => `Background work is already full. "${shortName}" was not created and was not queued. To queue it until an earlier task finishes, reply "Queue".`,
    declinedReceipt: (shortName) => `You chose not to create it. "${shortName}" was not created and was not queued.`,
    queuedChoicePrefix: 'You chose to queue this. No need to choose again. ',
  },
};

const choices = new Map<string, 'queue' | 'decline'>([
  ['排着吧', 'queue'], ['queue it', 'queue'], ['不用了', 'decline'], ['先不做', 'decline'],
]);
for (const copy of Object.values(COPY)) {
  choices.set(copy.queueLabel.toLowerCase(), 'queue');
  choices.set(copy.declineLabel.toLowerCase(), 'decline');
}

export function matchOverflowReply(text: string) {
  return choices.get(text.trim().replace(/[。.!！~～]+$/u, '').trim().toLowerCase());
}

export function buildBackgroundTaskOverflowQuestion(input: {
  locale: Locale;
  shortName: string;
  replaceableNames: readonly string[];
}): {
  header: string;
  question: string;
  options: Array<{ label: string; description: string }>;
  queueLabel: string;
  declineLabel: string;
  replacePrefix: string;
  unansweredFallback: string;
  declinedReceipt: string;
  queuedChoicePrefix: string;
} {
  const copy = COPY[input.locale];
  const replaceOptions = input.replaceableNames.map((name) => ({
    label: `${copy.replacePrefix}${name}`,
    description: copy.replaceDescription(name, input.shortName),
  }));
  return {
    header: copy.header,
    question: replaceOptions.length > 0
      ? copy.questionWithReplace(input.shortName)
      : copy.questionWithoutReplace(input.shortName),
    options: [
      { label: copy.queueLabel, description: copy.queueDescription },
      ...replaceOptions,
      { label: copy.declineLabel, description: copy.declineDescription },
    ],
    queueLabel: copy.queueLabel,
    declineLabel: copy.declineLabel,
    replacePrefix: copy.replacePrefix,
    unansweredFallback: copy.unansweredFallback(input.shortName),
    declinedReceipt: copy.declinedReceipt(input.shortName),
    queuedChoicePrefix: copy.queuedChoicePrefix,
  };
}
