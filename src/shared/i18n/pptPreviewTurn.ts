// 本轮只派出了 PPT 样张预览，回复却点名了还不存在的成稿或样张文件时，宿主在回复末尾补的一句实情。
// 补这句话不看回复怎么说，所以「已经生成了」和「选完再生成」两种说法后面它都要读得通、都是真话。
export const PPT_PREVIEW_ONLY_NOTE = {
  zh: '目前只安排了样张：三种风格的样张做好后会发在这里，整套 PPT 等你选定风格后才开始制作，现在还没有成稿文件。',
  en: 'Only the style samples have been started so far. They will be shown here when they are ready. The full deck is built after you pick a style, so there is no deck file yet.',
} as const;
