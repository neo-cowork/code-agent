export function goalFileReady(filename: string, locale: 'zh' | 'en'): string {
  return locale === 'zh' ? `${filename} 已做好。` : `${filename} is ready.`;
}
