// 二进制不能当文本读时，界面上给用户看的一句话（zh/en）。
// host 用 getHostUiLocale() 取语言。给模型的替代工具和「不要引用」规则留在 error，不进这句。

const BINARY_NOT_TEXT_USER_MESSAGE = {
  zh: '这个文件是图片或其他非文字格式，不能按文字读取。',
  en: "This file is an image or another non-text format, so it can't be read as text.",
} as const;

export function binaryNotTextUserMessage(locale: 'zh' | 'en'): string {
  return BINARY_NOT_TEXT_USER_MESSAGE[locale];
}
