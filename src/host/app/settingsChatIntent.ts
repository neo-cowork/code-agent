// 用户在说 Neo 自己的设置 → 本轮带上 view_settings / change_setting。前台白名单与 deferred 预载
// 共用同一判据，避免「预载了又被白名单裁掉」。两个工具不进每轮都发的索引（omitFromPromptSummary），
// 没命中时仍可经 ToolSearch 找到。权限、密钥这类改不了的也要命中：工具说明会让模型直接
// 指路设置页，否则它会去翻文件找改法（2026-12-15 真机实录）。
const SETTINGS_TOPIC_RE =
  /(?:深色|浅色|暗色|亮色|夜间|高对比度?)(?:模式|主题|界面)|(?:换|改|切换?|调).{0,6}(?:主题|深色|浅色|暗色|亮色)|字(?:号|体)?(?:太|有点|再|调|改|变|放).{0,3}[大小]|字号|快捷键|热键|默认(?:的)?(?:对话|聊天)?模型|默认(?:用|换成|改成).{0,16}模型|搜索源|语速|(?:说话|说得|讲得).{0,3}[快慢]|断句|专名词表|专有名词|界面(?:语言|.{0,4}(?:中文|英文|详细|简单|简洁))|默认(?:打开)?(?:的)?(?:目录|文件夹)|截图.{0,6}(?:发|放|送)到.{0,8}(?:会话|对话)|(?:改|查|看|调|打开|你的|neo\s*的?).{0,4}设置|设置(?:里|项|页|改)|权限(?:模式|档)|完全访问|放行规则|api ?key|密钥|\b(?:dark|light|high[- ]contrast) (?:mode|theme)\b|\b(?:app|neo|interface|your) (?:settings?|theme|language|preferences)\b|\bfont size\b|\b(?:text|font) (?:is )?(?:too |bigger|larger|smaller)|\b(?:keyboard )?shortcuts?\b|\bhot ?keys?\b|\bkey ?bindings?\b|\bpermission mode\b|\bfull access\b|\bdefault (?:chat )?model\b|\bsearch sources?\b|\b(?:speak|talk)(?:ing)? (?:speed|rate|slower|faster)\b/i;
const GENERATION_MODEL_RE = /默认.{0,4}(?:生图|出图|画图|图片|图像|生?视频).{0,3}模型|\bdefault (?:image|video)(?: generation)? model\b/i;
/** 「深色主题的 PPT」说的是产物，不是 Neo 的界面。 */
const ARTIFACT_STYLE_RE = /ppt|幻灯|演示|网页|网站|海报|图片|文档|表格|看板|落地页|\b(?:slides?|deck|website|web ?page|poster|landing page|dashboard)\b/i;
/** 「改回去」「撤销」单独成句才算，长句里的多半在说文档。 */
const SHORT_UNDO_RE = /^.{0,6}(?:撤销|撤回|改回(?:去|来)|换回(?:去|来)|调回(?:去|来)|恢复(?:原样|原来)|undo|revert|change (?:it|that) back).{0,8}$/i;

export function isSettingsChatIntent(text: string): boolean {
  const trimmed = text.trim();
  return SHORT_UNDO_RE.test(trimmed) || GENERATION_MODEL_RE.test(trimmed) || (SETTINGS_TOPIC_RE.test(trimmed) && !ARTIFACT_STYLE_RE.test(trimmed));
}
