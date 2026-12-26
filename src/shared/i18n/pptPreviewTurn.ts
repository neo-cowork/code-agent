// 本轮派出了 PPT 样张预览，回复却点名了还不存在的成稿或样张文件时，宿主在回复末尾补的一句实情。
// 补这句话不看回复怎么说，所以「已经生成了」和「选完再生成」两种说法后面它都要读得通、都是真话。
// 同一轮可能还派了别的任务，所以只说样张和这份 PPT，不说「只安排了」。
export const PPT_PREVIEW_ONLY_NOTE = {
  zh: '三种风格的样张已安排制作，做好后会发在这里。整套 PPT 等你选定风格后才开始制作，现在还没有这份文件。',
  en: 'The three style samples have been started and will be shown here when they are ready. The full deck is built after you pick a style, so its file is not there yet.',
} as const;

/** 用户点名了一份成稿，样张任务里却没提它：宿主分不清它是样张对应的那份还是另一份，只说它还没有，两种情况都是真话。 */
export const PPT_NAMED_DECK_NOT_MADE = {
  zh: (files: string) => `${files} 现在还没有生成。如果它是另外一份现在就要的 PPT，请告诉我，会单独制作。`,
  en: (files: string) => `${files} has not been made yet. If it is a separate deck you want now, tell me and it will be made on its own.`,
} as const;

/**
 * What the user reads about the three packaged deck styles, next to the samples, on the style card and after the
 * choice. The model does not see the pictures, so the host describes them. Colours: THEMES in merge-to-pptx-hybrid.bundle.mjs.
 */
export const PPT_STYLE_COPY = {
  zh: {
    ready: '三种风格的样张做好了，画的是同一页内容。',
    looks: { corporate: '浅色底配蓝色强调', minimal: '白底配深色强调', 'bold-editorial': '深色底配琥珀色强调' },
    caption: (style: string, look: string) => `**${style}**：${look}`,
    header: '风格',
    question: '整套 PPT 用哪种风格？',
    pickForMe: '直接做（用推荐风格）',
    pickForMeMeans: (style: string, look: string) => `用 ${style}：${look}`,
    chosen: (style: string, look: string) => `已选定 ${style} 风格（${look}），点下面的按钮就开始合成整套 PPT。`,
  },
  en: {
    ready: 'The three style samples are ready. They all show the same slide.',
    looks: {
      corporate: 'pale background with a blue accent',
      minimal: 'white background with a dark accent',
      'bold-editorial': 'dark background with an amber accent',
    },
    caption: (style: string, look: string) => `**${style}**: ${look}`,
    header: 'Style',
    question: 'Which style should the full deck use?',
    pickForMe: 'Just build it (recommended style)',
    pickForMeMeans: (style: string, look: string) => `Uses ${style}: ${look}`,
    chosen: (style: string, look: string) => `The deck will use the ${style} style (${look}). Press the button below to start building it.`,
  },
};
