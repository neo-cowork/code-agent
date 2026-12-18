export const imageReadApproval = {
  zh: {
    title: '查看图片',
    question: (name: string) => `允许 Neo 把${name ? ` ${name} ` : '这些图片'}发给模型识别吗？`,
    questionBatch: (count: number) => `允许 Neo 把这 ${count} 条图片路径或匹配规则发给模型识别吗？`,
    consequence: '图片会发给模型服务识别，内容会离开这台电脑。',
    picture: '图片',
    pictures: '图片',
    prompt: '要看什么',
  },
  en: {
    title: 'Look at a picture',
    question: (name: string) => `Let Neo send ${name || 'these pictures'} to the model to read?`,
    questionBatch: (count: number) => count === 1
      ? 'Let Neo send this image path or pattern to the model to read?'
      : `Let Neo send these ${count} image paths or patterns to the model to read?`,
    consequence: 'The picture is sent to the model service to be read; its content leaves this computer.',
    picture: 'Picture',
    pictures: 'Pictures',
    prompt: 'What to look for',
  },
};
