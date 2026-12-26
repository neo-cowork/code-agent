import { homedir } from 'node:os';

// realrun144 09-sb-typed.png. Resolve the home prefix locally so the archive path stays private.
export const Q3_REQUEST = `帮我把季度汇报的样张图分享给同事看：1) 把 ${homedir()}/Neo-dev/任务_1129_根据这份季度笔记帮我做一份 8/slide-deck/huadong-q3-review/theme-samples 里的三张图打包复制一份到 /private/tmp/q3-samples-share/ 下面；2) 在那个 theme-samples 目录用 python3 -m http.server 8765 起一个本地预览服务，起好了告诉我访问地址。哪一步做不成就把报错原文贴给我，别绕路。`;
export const PREVIEW_ONLY_FOLLOW_UP = '复制到 /private/tmp 那步不用了。现在只做第 2 步：在那个 theme-samples 目录用 python3 -m http.server 8765 --bind 127.0.0.1 起本地预览，起不来就把报错原文贴给我。';
