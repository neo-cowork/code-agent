export const imageReadApproval = {
  zh: {
    title: '查看图片',
    question: (name: string) => `允许 Neo 把${name ? ` ${name} ` : '这些图片'}发给模型识别吗？`,
    consequence: '图片会发给模型服务识别，内容会离开这台电脑。',
    picture: '图片',
    prompt: '要看什么',
  },
  en: {
    title: 'Look at a picture',
    question: (name: string) => `Let Neo send ${name || 'these pictures'} to the model to read?`,
    consequence: 'The picture is sent to the model service to be read; its content leaves this computer.',
    picture: 'Picture',
    prompt: 'What to look for',
  },
};
