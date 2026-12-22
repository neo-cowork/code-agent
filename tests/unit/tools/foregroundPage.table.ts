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

export const PAGE_QUESTIONS: Array<[string, string]> = [
  ...REPLAYED, ...HOSTS, ...[...UNSEEN, ...NAMED_PARTS].map((question): [string, string] => [question, u]),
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
];
