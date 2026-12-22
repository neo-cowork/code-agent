// The host's own reply once the chosen PPT style is composed: only what the delivered deck holds.
export function formatPptComposedReply(
  locale: 'zh' | 'en',
  deck: { file: string; theme: string; titles: readonly string[] },
): string {
  const titles = deck.titles.map((title, index) => `${index + 1}. ${title.replace(/\s+/g, ' ').trim()}`).join('\n');
  const head = locale === 'zh'
    ? `已按 ${deck.theme} 风格合成 ${deck.titles.length} 页演示稿，页面依次是：`
    : `The ${deck.titles.length}-slide deck is ready in the ${deck.theme} style. Slides in order:`;
  return `${head}\n\n${titles}\n\n[PPTX](<${deck.file}>)`;
}
