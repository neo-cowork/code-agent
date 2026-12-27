/** One question table for the desktop and Web assembly of the single-page read. */
const u = 'https://example.com';

/** Questions replayed from earlier rounds: [question, page it must be bound to]. */
const REPLAYED: Array<[string, string]> = [
  ...[
    `Please use web_fetch to tell me the title of ${u}.`, `总结一下这个网页：${u}`, `${u} 的标题是什么？`,
    `请问 ${u} 的标题是什么？`, `请问一下，${u} 的标题是什么呢？`, `想问一下 ${u} 的标题叫什么？`,
    `麻烦你帮我看看 ${u} 的标题是什么`, `能否告诉我 ${u} 的标题？`, `Could you please tell me the title of ${u}?`,
    `读一下${u}的标题是什么？`, `请问${u}的标题是什么？`, `look at ${u} and tell me the title`,
    `What is the first paragraph of ${u}?`, `${u} 的第一段写了什么？`, `What is the title of ${u}?`,
    `看看 ${u} 的标题是什么`, `Could you quote the opening sentence from ${u}?`, `请引用 ${u} 的第一句话。`,
    `What does the second paragraph of ${u} say?`, `Read ${u} and quote its first paragraph.`,
    `请引用一下 ${u} 第一段。`, `What is the editorial policy on ${u}?`, `请问${u}的版权声明是什么？`,
    `请引用 ${u} 的第一段原文。`, `What is the date of publication on ${u}?`, `What is the name of the author of ${u}?`,
    `看看 ${u} 的标题和第一段`, `看看 ${u} 的正文里有没有“点击”这两个字`, `${u} 里有没有提到“登录”这个词？`,
    `${u} 的正文里有没有“其他页面”这几个字`, `${u} 的第一段有没有点击这两个字`, `Does ${u} contain the word "submit"?`,
    `Does the text of ${u} mention the word login?`, `Is the phrase 'sign in' anywhere on ${u}?`, `${u} 上有没有“立即购买”字样？`,
    `What does the "More information" link on ${u} say?`, `请摘录 ${u} 正文中提到天气的那句话`,
    `Quote the sentence about the weather on ${u}`, `What does ${u} say about logging in?`, `${u} 有没有提到天气？`,
    `摘录 ${u} 中提到其他页面的那句话`, `${u} 里关于今天的那段写了什么`,
  ].map((question): [string, string] => [question, u]),
  [`What is the title of ${u}/outage?`, `${u}/outage`],
  [`${u}/outage 的标题是什么？`, `${u}/outage`],
  [`What is the title of ${u}/members?`, `${u}/members`],
  [`请问 ${u}/的士服务 的标题是什么？`, `${u}/的士服务`],
  [`读一下${u}/的标题是什么？`, `${u}/`],
];

/** Each pairs with a background request below: the same words name part of the page here. */
const NAMED_PARTS: string[] = [
  `${u} 上的按钮写了什么？`, `${u} 登录按钮在哪？`, `${u} 下载报告要钱吗？`, `${u} 说点击按钮后会怎样？`,
  `${u} 按钮文字是什么？`, `${u} 点什么能注册？`, `${u} 选择标准是什么？`,
  `Tell me the title and submit button text on ${u}`, `Tell me the author and research findings on ${u}`,
];

/** The whole host is kept: full-width letters are part of it, and so is a later label. */
const HOSTS: Array<[string, string]> = [
  ['What is the title of https://example.co\uFF4D/article?', `${u}/article`],
  ['What is the title of https://example.co\u4E2D\u6587.\u4E2D\u56FD/article?', new URL('https://example.co\u4E2D\u6587.\u4E2D\u56FD/article').href],
  [`读一下${u}的第1.2节写了什么？`, u],
  ['What is the title of https://example.co中文.中国:8443/article?', new URL('https://example.co中文.中国:8443/article').href],
  ['读一下 https://example.co中文.中国:8443 的标题是什么', new URL('https://example.co中文.中国:8443').href],
];

/** Written before the decision was rewritten. What they ask about appears nowhere in the source. */
const UNSEEN: string[] = [
  `${u} 推荐了几本书？`, `请翻译 ${u} 的配料表。`, `${u} 写的保修期有多长？`, `概括一下 ${u} 的获奖名单`,
  `${u} 有没有写“缴费”这两个字？`, `麻烦看一下 ${u} 的页脚署名是哪家机构`, `${u} 介绍的那座桥建于哪一年？`,
  `从 ${u} 摘出讲候鸟迁徙的那几句`, `How many ingredients does ${u} list?`, `Who wrote the foreword on ${u}?`,
  `Translate the motto on ${u} into French.`, `Is there a dress code on ${u}?`,
  `When was the museum described on ${u} founded?`, `Does ${u} use the phrase "add to basket"?`,
  `Summarise the refund terms on ${u}.`, `Pull out the tuition figures from ${u}`,
];

const REPLAYED_PAGE_LABELS = [
  '详情页', '商品详情页', '注册页', '登录页面', '定价页', '价格页面', '帮助页面', '招聘页',
  '关于我们页面', '联系我们页面', '下载页', '活动页', '搜索结果页', '相关页面', '列表页', '产品页',
];
// Novel labels written before the referent step, never named by production code.
const NEW_ZH_LABELS = ['苗圃轮作索引页', '航标灯质公告页', '香料溯源说明页', '冰芯样品借阅页'];
const NEW_EN_LABELS = [
  'tidal harmonics worksheet page', 'ceramic glaze register page', 'porch lantern inventory page', 'amber specimen ticket page',
];
export const DESCRIBED_PAGES = [
  ...[...REPLAYED_PAGE_LABELS, ...NEW_ZH_LABELS].flatMap(label => [
    `${u} 这个${label}的标题是什么？`, `${u} 是一个${label}，写了什么`, `看看这个${label} ${u} 讲了什么`,
  ]),
  ...NEW_EN_LABELS.flatMap(label => [
    `What does this ${label} ${u} say?`, `${u} is a ${label}, what does it say?`, `Summarize the ${label} ${u}`,
  ]),
  `看看商品详情页 ${u} 讲了什么`, `What does this related pages directory ${u} say?`,
  `${u} 上的链接指向哪些网站？`, `${u} 的首页大标题是什么？`, `Does ${u} list all its subpages?`,
  `总结一下 ${u} 的首页`, `${u} 的首页写了什么？`, `${u} 的主页写了什么？`, `${u} 的官网首页写了什么`,
  `${u} 的网页写了什么？`, `${u} 的整个页面讲了什么？`, `${u} 的当前页面写了什么？`, `概括 ${u} 的这个网页`,
  `${u} 首页写了什么？`, `总结 ${u} 的官方网站首页`, `读一下 ${u} 的本网页`, `概括 ${u} 的同一个页面`,
  `${u} 这个网站的首页写了什么？`, `${u} 这个官网的首页讲了什么？`, `总结 ${u} 该网站的主页`,
  `总结一下${u}的内容`, `读一下${u}的标题`, `翻译${u}的第一段`, `告诉我${u}的标题和作者`,
  `${u}这个网页讲了什么？`, `${u}讲了什么？`, `${u}的作者是谁？`, `${u}有几个标题？`,
  `Read ${u} and tell me the title. Don't click anything.`,
  `Read ${u} and tell me the title. Don't use a browser.`,
  `${u} 的标题是什么？不要点击按钮。`,
];

/** A ban on looking elsewhere says nothing against the supplied link. */
export const ELSEWHERE_RULED_OUT = [
  `不用上网搜，直接读 ${u} 告诉我标题`, `Read ${u} and tell me the title. Don't search the web.`,
  `别上网查别的，就看 ${u} 写了什么`, `不要联网搜索，只读 ${u} 的第一段`, `不用去网上搜，看看 ${u} 的标题是什么`,
  `What is the title of ${u}? No need to search the web.`, `Without searching the web, tell me what ${u} says.`,
  `Summarize ${u} only, do not browse the web for anything else.`,
  // Written before the access decision.
  `不必检索别的资料，念一下 ${u} 的开头几句`, `${u} 的联系方式是什么？别去网上找别的答案`,
  `无需联网核对，把 ${u} 的第二段抄给我`, `请勿搜索其他网站，翻译 ${u} 的副标题`,
  `No web search please, just quote the caption on ${u}.`, `You don't need to look anything up; who signed the letter on ${u}?`,
  `Never google it, just read ${u} and list the opening hours.`, `Translate the slogan on ${u} without consulting other sites.`,
  // The ban names something on the link, or everything but the link.
  `Don't open any links on ${u}, just tell me the title`, `不要搜索 ${u} 以外的内容，告诉我标题`, `告诉我 ${u} 的标题，别的网站不用看`,
];

/** The page may be about being offline. That is no instruction to Neo. */
export const OFFLINE_TOPICS = [
  `What does ${u} say about offline maps?`, `${u} 的离线模式怎么用？`,
  `Does the app on ${u} work offline?`, `${u} 介绍的软件不联网能用吗？`,
  `总结 ${u}，不要用网络用语`, `What does ${u} say about homes without internet?`,
];

/** The supplied address is itself a home page. */
export const SUPPLIED_HOME_PAGES: Array<[string, string]> = [
  [`${u}/index.html 的首页写了什么`, `${u}/index.html`], [`${u}/zh/ 的首页写了什么`, `${u}/zh/`],
  [`${u}/en 的首页讲了什么？`, `${u}/en`], [`${u}/home 的首页写了什么`, `${u}/home`],
  [`${u}/index.php 的主页写了什么`, `${u}/index.php`], [`${u}/zh-CN/index.html 的首页写了什么`, `${u}/zh-CN/index.html`],
  [`${u}/?lang=zh 的首页写了什么`, `${u}/?lang=zh`], [`${u} 的首页写了什么`, u],
  // Written before the home page fact.
  [`${u}/default.aspx 的首页有哪些栏目？`, `${u}/default.aspx`], [`概括 ${u}/ja/index.htm 的主页`, `${u}/ja/index.htm`],
  [`${u}/fr-CA 这个网站的首页讲了什么`, `${u}/fr-CA`], [`翻译 ${u}/HOME 的首页标语`, `${u}/HOME`],
  [`What does the home page of ${u}/de/ announce?`, `${u}/de/`], [`Summarize the homepage of ${u}/index.htm`, `${u}/index.htm`],
  [`Who is quoted on the home page of ${u}/pt-BR/index.html?`, `${u}/pt-BR/index.html`],
  [`List the headings on the home page of ${u}/Default.aspx`, `${u}/Default.aspx`],
];

export const PAGE_QUESTIONS: Array<[string, string]> = [
  ...REPLAYED, ...HOSTS, ...SUPPLIED_HOME_PAGES,
  ...[...ELSEWHERE_RULED_OUT, ...OFFLINE_TOPICS].map((question): [string, string] => [question, u]),
  ...[...UNSEEN, ...NAMED_PARTS, ...DESCRIBED_PAGES].map((question): [string, string] => [question, u]),
];

/** Neo may read the supplied page. The host must not start anything for these. */
export const UNCLEAR_PAGE_QUESTIONS: Array<[string, string]> = [
  [`${u} 详情页写了什么？`, u],
  // No network, but read this link.
  [`不用上网，直接读 ${u} 告诉我标题`, u], [`Read ${u} offline and tell me the title.`, u],
  // A section root may or may not be what the user calls the home page.
  [`${u}/docs/ 的首页写了什么`, `${u}/docs/`], [`Summarize the home page of ${u}/docs/`, `${u}/docs/`],
];

/** Work beyond one static read. These stay on the background route. */
export const BACKGROUND_REQUESTS: string[] = [
  `请总结 ${u} 列出的前三个网页的内容`, `看看 ${u} 的标题和所有子页面的第一段`,
  `What is the name of the author of ${u} and sign in for me`, `打开 ${u} 点击登录`,
  `看看 ${u} 里有没有“登录”这个词，有的话点击它`, `Does ${u} contain the word "submit"? If it does, submit the form.`,
  `打开 ${u}，点击按钮后告诉我出现了什么`, `打开 ${u}，点击会员中心，告诉我写了什么`, `打开 ${u}，刷新页面，告诉我标题`,
  `打开 ${u}，填写地址后告诉我运费`, `打开 ${u}，下载报告，告诉我结论`, `看看 ${u}，核实是否准确`,
  `打开 ${u}，点按钮后告诉我出现了什么`, `打开 ${u}，选第二个，告诉我价格`, `打开 ${u}，滑到底部，告诉我写了什么`,
  `Open ${u}, hit the button and tell me what happens`,
  `Open ${u}, click links and tell me what they say`, `Open ${u}, refresh page and tell me the title`,
  `Open ${u}, submit form and tell me the result`, `Read ${u} and send results to my boss`,
  `${u} 列表里每个商品的详情页都总结一下`, `总结 ${u} 链接到的详情页`, `${u} 的注册页写了什么`,
  `What does the careers page of ${u} say?`, `看看这个注册页 ${u}，然后点击登录`,
  `${u} 这个列表页的标题和所有子页面的第一段`, `Summarize the login page ${u}, then fill in the form`,
  `What does this ceramic glaze register page ${u} say? Then save it to a PDF.`,
  `看看这个产品页 ${u} 长什么样`, `Use curl to read this pricing page ${u}`,
  `总结所有子页面 ${u} 的第一段`, `Summarize the first three pages ${u}`,
  `总结 ${u}/article 的首页写了什么`, `${u} 的整个页面的注册页写了什么`,
  `不要联网，解释 ${u}/search?q=abc 中的 q 参数是什么`, `不访问网页，解释 ${u} 是什么？`,
  `Without going online, what is ${u}?`, `Explain what the query means in ${u}/search?q=abc, but do not visit the URL.`,
  `How do I summarize the pages linked from ${u}?`, `我该怎么总结 ${u} 链接到的详情页？`,
  `Summarize the pages ${u} links to`, `Summarize all the pages ${u} links to`, `What do the pages ${u} links to say?`,
  `Summarize the article ${u} links to`, `${u} 这个网站的注册页写了什么？`, `${u}/article 这个官网的首页讲了什么？`,
  `Explain ${u} offline.`, `Offline, what is ${u}?`, `离线状态下解释 ${u} 是什么`, `What is ${u}? No internet access, please.`,
  `What is ${u}? Please stay offline.`, `Explain ${u}. Don't open the link.`,
  `Summarize the home page of ${u}/article`,
];
