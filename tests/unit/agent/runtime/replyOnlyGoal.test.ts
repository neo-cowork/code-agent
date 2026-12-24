import { describe, expect, it } from 'vitest';
import { isReplyOnlyGoal } from '../../../../src/host/agent/runtime/replyOnlyGoal';
import { buildGoalContractReview } from '../../../../src/renderer/components/features/chat/ChatInput/parseGoalCommand';
import { en } from '../../../../src/renderer/i18n/en';
import { zh } from '../../../../src/renderer/i18n/zh';

// Every sentence that has decided a rule so far. A new rule must keep all of them.
const REPLY_SETTLES = `
在当前对话里用三句话解释 Node.js 是什么，不需要文件
Explain in chat what Node.js is, no files needed
在对话里列出 3 个学习 Vue.js 的建议
在对话里用三句话解释 TCP/IP 协议，不需要创建文件
在当前对话里说明 A/B 测试是什么
在对话里告诉我 100 km/h 等于多少 m/s
请只在当前对话回复「Node.js」
仅在当前对话回复虚构短语「青禾回执复验6475」。验收标准是当前对话的回复中出现该短语。无需创建文件、运行终端或访问任何外部服务。
请只在当前对话回复「U.S.A.」
请只在当前对话回复「是/否」
请只在当前对话回复「会议定在 12/25」
请回复会议日期
Answer the question in chat
请在当前对话说明U.S.A.的全称
Compare the U.S. and the U.K. in chat, e.g. their size
Write the price in U.S. dollars in this chat
Reply in chat with what Ph.D. stands for
地球是圆的吗？请只在当前对话回复「是/否」
Pick one and reply “yes/no” in this chat
请在当前对话回复「是」或「否」
Is 7 a prime number? Answer “yes/no” in this chat
猫是哺乳动物吗？从「是/否」里选一个，在当前对话回复
这句话通顺吗？在当前对话用「通顺/不通顺」回答
Which is larger? Pick one of “cats/lions” and tell me here
Is 7 a prime number? Answer yes/no here
Quote the error from the earlier conversation in your reply
Reply with a greeting in this chat
Reply in chat with Copper orchard
在当前对话给我三个团建点子，不要文件
Put three team-building ideas in this chat, no files.
Reply in this chat with “thank you” translated into French
在当前对话回答「天空为什么是蓝的」
解释一下 Node.js 是什么
Explain what TCP/IP is in two sentences
Node.js 和 Deno 有什么区别？
What is the difference between TCP/IP and UDP?
在对话里解释 ASP.NET 和 .NET 的关系
Tell me in chat what CI/CD means
在对话里说明 client/server 架构
在当前对话里告诉我怎么运行 npm test，不用真的执行
Explain in chat how to save a document in Word
在对话里解释如何把文件保存到桌面
在当前对话里写一首关于春天的短诗
Write a haiku about Node.js in this chat
写一首关于春天的短诗，直接发在当前对话里
在当前对话里，写三条产品口号
在当前对话里生成三个标题
Create a short poem in this chat
在对话里解释生成式 AI 是什么
在对话里给我三个部署方案的优点
在对话里给我 3 条写 PPT 的建议
把这句话翻译成英文，在当前对话里回复：今天天气很好
用三句话介绍 I/O 多路复用
在对话里比较 Next.js 和 Nuxt.js
Tell me in this chat what happens when you run npm install
在当前对话里把这句话改得更正式：「明天别来了」
请只在当前对话回复「保存到桌面」
Without creating files or running commands, explain Node.js in chat
在对话里用一句话说明 and/or 的意思。不要写文件。
What does e.g. mean?
在对话里解释 A/B 测试和灰度发布的区别，不超过 100 字
在聊天里讲讲 HTTP/2 和 HTTP/3 的差别
在当前对话里用一句话说清楚什么是 node.js
在对话里用两句话介绍 Socket.io，别建文件
Tell me in this chat what Next.js is used for
Describe in chat how TCP/IP handles packet loss
In this chat, explain A/B testing in one paragraph
What is Express.js?
在这个对话里告诉我 60 mi/h 是多少 km/h
在对话里列出学 Three.js 要先会什么，不用写代码
在当前对话里解释输入/输出是什么意思
Give me three facts about Vue.js in this chat
请在当前会话中回答：HTTP/HTTPS 有什么不同？
在当前对话里给出三条提交信息的示例
Reply here in chat with only “Node.js”
在当前对话里解释数据库索引，不要执行任何命令，也不要保存文件
在对话里写一段自我介绍
在对话里告诉我 9/10 和 0.9 是不是相等
Summarize what we discussed in this conversation, reply in chat, no files
在对话里推荐三本书，说说理由
What's the capital of France? Answer in this chat.
在对话里说明 Docker 的运行原理
在当前对话里解释 Git 怎么保存历史版本
告诉我 1+1 等于几
在当前对话里总结一下 Node.js 的事件循环，控制在三句话以内
Translate “good morning” into Spanish in this chat
在当前对话里想三个团队名字
只在当前对话回复一句问候，不调用任何工具
In this chat, list the steps to deploy a Node.js app
我在学 Node.js，给我三条建议
我在学 Node.js，在当前对话里给我三条建议
在对话里解释 index.js 通常放什么
在当前对话里解释 Node.js 的文件系统模块
在对话里用表格列出 TCP 和 UDP 的区别
在当前对话里写一个 Python 函数示例，不要建文件
Show me a short Vue.js code example in this chat, no files
在当前对话里告诉我「运行 npm test」是什么意思
在对话里介绍三种设计模式
在当前对话里解释 SQL 里 JOIN 的结果为什么会变多
在对话里解释 Docker 镜像和容器的构建过程
在当前对话里说明手机 App 和网页的区别
在对话里推荐三个做 PPT 的软件
Tell me in chat which apps support TCP/IP
Explain in chat what a file system is
在当前对话里说说你对 AI 写作的看法
用中文在对话里回答：What is Node.js
在当前对话里回复一段 50 字左右的 Node.js 介绍，语气轻松
在对话里告诉我 v2.0 和 v1.9 哪个新
在当前对话里给 Node.js 起三个中文昵称
解释 24/7 的意思
List three pros and cons of Vue.js/React here in chat
在当前对话里告诉我 Nginx 和 Node.js 各自适合做什么
在对话里用一段话说明 GET/POST 的差异，不需要写代码
Explain D3.js in chat in under 50 words. No files, no commands.
用一句话告诉我 kg/m³ 是什么单位
在当前对话里回答：为什么 Vue.js 比 jQuery 流行？
Answer in this chat: is Node.js single-threaded?
请直接在对话里告诉我「A/B 测试」的英文
在对话里给出 Three.js 的三个使用场景，不要生成任何文件
仅在当前对话里解释 I/O 和 CPU 密集的差别，无需联网
In one sentence, tell me in this chat what npm does
在当前对话里解释一下「git status」这个命令是干什么的
Tell me in chat the difference between km/h and mph, without writing any file
在这个聊天里帮我想一句关于 Vue.js 的口号
在对话里概括 HTTP/2 的三个优点；不用保存
帮我写一段生日祝福，直接回复我
写一段 50 字的自我介绍，直接回复我，不要创建文件
帮我想五个公众号标题，直接回复，不用文件
帮我起三个猫的名字，直接告诉我
Write a short birthday wish and reply here, no files
Write a haiku about autumn. Just reply with it, no files needed.
帮我想五个公众号标题
帮我想三个公众号标题
在对话里解释 git log 是做什么的
告诉我怎么保存 Word 文档
写一条朋友圈文案，直接发我
帮我写四句押韵的春联，直接回我就行
帮我取个英文名，直接说
想七个聚会小游戏，直接列出来
帮我写封感谢信，直接在这里回复我
写一段产品介绍，回复我就行，不用建文件
给我讲个冷笑话
起两个团队口号，直接告诉我就好
Write a two-line toast. Reply directly, no files.
Come up with five names for a cat and just tell me
Draft a thank-you note and reply here
Think of six title ideas. Just answer here.
Tell me a joke, just reply with the text
用中文，在对话里给我八个书名
写一段 80 字以内的欢迎词，语气活泼一点，直接回复我
在对话里解释 npm install 和 npm ci 的区别
在对话里介绍 git rebase 的用法
Explain git rebase in this chat
What does git stash do? Reply here.
在当前对话里告诉我 PDF 和 Word 有什么区别
解释 PDF 是什么格式
在对话里写一段关于图片压缩原理的说明
如果我想学 Node.js，该从哪里开始？直接告诉我
帮我把「你好」翻译成法语，直接回复我
写一个 20 字的签名档，直接回复
给新来的同事写两句欢迎语，直接回复我就行
帮我编一个睡前小故事，直接讲给我听
帮我把下面这句话改得礼貌一点，直接回复我：明天必须交
写个请假理由，直接告诉我
Rewrite this sentence more politely and reply here: send it now
Make up a riddle and just tell me
Give me five tips for learning Node.js, reply here
在对话里对比 React.js 和 Vue.js，列三点
直接告诉我 TCP/IP 分几层
一句话告诉我什么是 CI/CD
请直接回答：km/h 怎么换算成 m/s
帮我算一下 12*12，直接告诉我
推荐三部电影，不用写文件
在当前对话里告诉我 git commit 是做什么用的
在对话里举三个 Node.js 适合的场景
为什么天是蓝的？
帮我想一句生日祝福
Reply here with a one-line summary of what A/B testing is
帮我写两句道歉的话，直接告诉我就行
润色下面这段话，直接回复我：我们很抱歉给您带来不便
把下面这句话缩短到 10 个字以内，在当前对话里回复：明天的会议改到下午三点
帮我拟一个会议主题，直接回复我
Write a polite decline to a party invite and reply here
Shorten this sentence and just reply with it: we will meet tomorrow afternoon at three
给我出三道 Vue.js 面试题，直接在对话里列出来
在对话里用比喻讲清楚 TCP/IP 的分层
直接回答我 1 km/h 等于多少 m/s
Could you explain what Node.js streams are? Reply in this chat.
在当前对话里列一个三天的北京行程，不用做成文件
想几个和海有关的词，直接告诉我
在当前对话里把「hello world」翻译成日语
告诉我 HTTP/2 比 HTTP/1.1 快在哪
Is TCP/IP older than HTTP?
在对话里夸我一句
帮我写一句给老师的教师节祝福，直接发给我
写一段辞职感言，直接回复我，别建文档
帮我起一个奶茶店的名字，直接告诉我就行
想三个周末去处，直接回复
在当前对话里解释一下什么是 RESTful API
在对话里说说 Vue.js 的响应式原理
Write a limerick about rain and just reply with it
Answer here: what is the boiling point of water in °F?
Explain CI/CD to a beginner in this chat, no files
用两句话说明 HTTP/3 的优势，直接回复我
把下面这句话扩写成三句，直接回复我：秋天来了
告诉我怎么用 git 撤销上一次提交
在当前对话里列出 5 个和 Node.js 同类的运行时
Which is faster, TCP/IP or UDP? Reply here.
写个三行小诗，直接在当前对话回复，不需要文件
请只在当前对话回复「通过」，不要回复「不通过」
Reply in chat with “yes”, do not reply with “no”
在对话里解释 ls 命令是做什么的
解释 pwd 命令的作用
在对话里介绍 grep 的用法
在对话里解释 ls 的输出每一列是什么意思
告诉我 whoami 的输出是什么意思
Explain what the ls command does in this chat
What does pwd stand for? Reply here.
Tell me what chmod means
在对话里讲讲 chatgpt 的输出为什么每次不一样
告诉我 softmax 的输出范围
在当前对话里解释 JavaScript 里 map 返回什么
告诉我 Python 里 sorted 返回什么
告诉我 5 miles 换算成 km 的结果
告诉我 x 的结果：2x+3=7
告诉我「3+5」的结果
Tell me the result of 12*12
Tell me what history teaches us, reply here
Tell me in chat what research shows about coffee
Tell me what tax returns are
Explain what a function returns in this chat
在对话里解释定期存款是什么
告诉我怎么把照片存起来
帮我写一句鼓励孩子把零花钱存起来的话，直接回复我
在对话里说说把钱存起来的三个好处
告诉我鸡蛋能不能冷冻保存
在对话里推荐三个存钱的办法
告诉我是否存在外星人，直接回复我
给我三个学习 Vue.js 的路径，直接回复我
Tell me in chat what a data store is
写一句关于仓库存货的顺口溜，直接回复我
What does a thermometer show?
在对话里比较 echo 和 printf 的输出有什么区别
只回复「ls 的输出」
在当前对话里告诉我 git 和 svn 的区别
解释一下 diff 的输出格式
在对话里告诉我 HTTP 的返回码 404 是什么意思
In Python, tell me what len returns
在对话里解释 cat 命令的作用
告诉我 grep 和 awk 有什么不同
用一句话说明 chmod 是干什么的
在当前对话里告诉我 sudo 是什么的缩写
直接告诉我 ls 怎么显示隐藏文件
给我三个 grep 的例子，直接回复我
告诉我 kubectl 和 docker 的关系
告诉我 vim 怎么退出
在对话里解释 top 输出里 load average 的含义
告诉我 ping 的结果怎么看
在对话里说说 react 的渲染结果为什么会重复
告诉我 sigmoid 输出的范围
在对话里介绍 bert 的输出层
写一段关于内存的科普，直接回复我
写一首关于生存的诗，直接回复我
在对话里讲讲恐龙是怎么灭绝的
写一句库存清仓的广告语，直接回复我
告诉我食物怎么保存更久
在对话里告诉我数据备份的重要性
给我五条存钱建议，直接回复我
在对话里解释存储过程是什么
告诉我储蓄和存款的区别
在当前对话里给我一个职业发展路径
告诉我从北京到上海的路径
告诉我把照片存在哪里比较安全
在对话里推荐三种保存红酒的办法
Explain in chat what save points are in video games
Tell me three ways to save money, reply here
Write a slogan about saving water and reply here
Write a haiku about a corner store, just reply with it
Tell me what a book store sells
Tell me what stress does to the body, reply here
Tell me in chat what love means
What does the moon reflect? Reply here.
Tell me what a career path in design looks like
Just tell me the path to happiness in one line
Tell me the result of 3 plus 5
Tell me what sort returns in Python
In JavaScript, tell me what typeof null returns
Explain the difference between echo and printf output
Tell me in one sentence what photosynthesis produces
What does e-mail stand for? Answer here.
在当前对话回复「printf 的输出」这五个字
写一段话介绍 linux，直接回复我
请只在当前对话回复「ls」
在当前对话里告诉我 iphone 和 android 的区别
告诉我 10 lb 等于多少 kg，直接回复
告诉我 awk 是用来干嘛的
在对话里解释 curl 和 wget 的区别
直接告诉我 tar 解压的命令
在当前对话里告诉我 npm 是谁开发的
告诉我下午 3:30 到 5:00 有多少分钟
在对话里用一句话评价 gemini 的输出风格
告诉我 http 和 https 的区别，直接回复
写三句话解释怎么把照片存起来，直接回复我
写一段产品介绍，直接回复我
告诉我库存管理是什么
在对话里说明人为什么要存钱
在对话里解释文件路径是什么意思
告诉我下载链接是什么意思
在对话里解释当前目录是什么意思
告诉我 pi 的值
在当前对话里写一个关于 cat 的谜语
告诉我 apple 的复数形式
告诉我 run 的过去式
在对话里告诉我 wifi 是什么的缩写
在对话里用 emoji 描述春天
告诉我 excel 里求和用哪个函数
Tell me what makes a good leader, reply here
Tell me what cats like to eat
Just tell me what love is
Tell me which planet is the largest, here in chat
Give me the answer to 17 times 3
Tell me the path of the sun across the sky
Write a two-line poem about a bookstore, reply here
Tell me what a good resume shows
Write a tagline for a storage company and reply here
Tell me what print does in Python
Explain what stdout is
Name three things people store in a garage, reply here
Tell me why people save receipts
What does OPEC stand for?
Is it better to save or invest? Reply here.
Write a haiku about a results day, reply here
Tell me in chat how the date command works
告诉我 sed 是什么意思
在对话里解释 ssh 的工作原理
在当前对话里比较 zsh 和 bash
用两句话告诉我 cron 能做什么
告诉我 mv 和 cp 的不同，直接回复
在对话里告诉我 json 和 yaml 哪个更易读
讲讲 gpt 返回空结果的常见原因
告诉我 2 的 10 次方的结果
告诉我 sin 函数的图像长什么样
写一条提醒同事备份数据的消息，直接回复我
在对话里解释缓存和存储的区别
给我讲讲古人怎么保存冰块
写一句关于存折的俏皮话，直接回复我
告诉我职业路径有哪些，直接回复
Explain what grep does
Tell me what linux is, reply here
Tell me what the word archive means
Write a joke about a bank, just reply with it
Tell me what a balanced diet includes
Tell me the results of the 1998 World Cup final
What does cron stand for? Reply here.
Write two lines about saving the planet, reply here
Tell me what copper returns to nature
List the pros of storing data in the cloud, here in chat
`;

const NEEDS_MORE_THAN_A_REPLY = `
把会议纪要保存成 Word 文档
帮我把会议纪要写成文档保存到桌面
Save the meeting notes as a document
写一个待办网页
运行 npm test 并告诉我结果
Run the unit tests and tell me the result
用终端执行 git status，把结果告诉我
Write the summary to summary.md
把这周的会议纪要整理成 summary.md
Put the summary in ./deliverables/final
Save the reply to ./12/25
Save the reply to 12/25.md
Reply with “yes/no” and save the reply to “notes/final”
请只回复「./notes/final」
Reply with “summary.md”
Explain the U.S.A. in U.S.A.md
Save the U.S. notes, e.g. summary.md
Put it in ./U.S.A.
Put it in U.S.A./final
Write the parser in a.c
Save the reply to “U.S.A.”
把回复保存为「U.S.A.」
把回复写入U.S.A.
Save the answers to yes/no
用「notes/final」保存回复
从「notes/final」里读取要点并回复
Pick a title and save it in “notes/final”
Write three team-building ideas to ideas.md
在当前对话里告诉我 npm test 的运行结果
在当前对话里运行 npm test 并告诉我结果
告诉我 git status 的输出
Tell me the output of git status
Tell me in chat the result of running the tests
用命令行列出当前目录，在对话里告诉我
Use the terminal to list the files and tell me here
在当前对话里告诉我测试能不能通过
修复登录页的 bug 并告诉我原因
Fix the login bug and tell me what was wrong
Refactor the login module and tell me what changed
优化首页加载速度，把结果告诉我
修改登录页的按钮颜色，在当前对话里说明改了什么
在当前对话里修改 index.js
在 index.js 里加一行注释，在当前对话告诉我
更新 Node.js 并在当前对话告诉我版本
做一个 PPT
在当前对话里做一个网页
在当前对话里总结会议纪要，并保存成 Word 文档
总结会议纪要写成 Word 文档
总结会议纪要，导出为 PDF
写一个登录功能，在当前对话里告诉我结果
写一个脚本并告诉我怎么用
Write a script and tell me how to use it
Create a web page for my to-do list
Make a slide deck about Vue.js
Summarize the notes and put them in a Word document
不要在对话里回复，保存成 Word 文档
不要只回复，把它保存成文档
别忘了保存到桌面
Don't forget to save the notes as a document
把这份总结发到群里
把介绍页改成蓝色
打开终端运行 npm test
进入项目目录跑一遍测试
Install the dependencies and tell me when done
Build the project and tell me if it works
整理桌面上的截图并告诉我数量
给首页加一个按钮
Can you create a web page?
请帮我运行一下单元测试
把结果写进 notes/final，再在当前对话告诉我
在当前对话里解释 Node.js 是什么，然后写一份 Word 文档
Explain Node.js in chat and save the explanation as a document
把刚才的结论整理成一份文档
给我做一份周报 PPT
写个倒计时网页
帮我建一个文件夹放照片
帮我导出一份 Excel
保存这段文字
把结果存到桌面
Create a Word document with the meeting notes
Export the table as a spreadsheet
Build me a landing page
Please write a document about our Q3 plan
Turn the notes into slides
跑一下单元测试，告诉我过没过
执行 ls 看看有哪些文件
在终端里运行 git log，然后总结一下
用 npm 跑一遍 lint，把结果告诉我
Execute git log and summarize it
Can you run npm test and report back?
Check whether the build passes and tell me in this chat
运行构建，在当前对话里汇报
在当前对话里告诉我执行 ls 之后的输出
Please run the linter, then reply in chat with the result
请先运行 npm test，再在当前对话回复「通过」
把首页标题改成蓝色，完成后在对话里回复「好了」
Rename the folder and reply “done” in this chat
删除旧日志并在当前对话回复「完成」
生成一张海报
画一张架构图保存下来
Design a poster for the event
写一份会议纪要文档
制作一个待办事项小程序
把这段内容做成网页
Write a to-do web page
安装 eslint 并告诉我版本号
发一封邮件给团队
在当前对话里总结 TCP/IP，并把总结保存成文档
Explain Node.js in chat, then create a Word document with it
Using the terminal, tell me the current git branch
会议纪要整理好放桌面
把会议纪要做成 Word
会议纪要，Word 版
我要一个倒计时网页
我需要一份周报 PPT
给我一个登录页的网页
I need a landing page
Give me a Word document with the notes
A one-page PDF summary of the notes
单元测试跑一下，把结果告诉我
npm test 跑一下，把结果告诉我
在当前对话里告诉我 npm test 过了没有
看看 git 状态，在当前对话里告诉我
查看当前目录有哪些文件并告诉我
Check git status and tell me here
What does npm test print in this repo? Run it.
告诉我当前 git 分支名
新建个文档，把纪要放进去，然后在当前对话告诉我
在当前对话里回复「好」，并把纪要存一份到桌面
在当前对话里告诉我结论，另外生成一份 PDF
Tell me the summary in this chat and also save it to my desktop
在当前对话里把会议纪要写成 Word 文档
在对话里帮我把图片压缩到 1MB 以内
重跑测试
把待办清单做出来，网页形式
把上周的聊天记录整理成一份 Word
给团队写一份 Node.js 入门文档
写一个介绍 TCP/IP 的网页
Make a document that explains Node.js
Create a Vue.js web page
在当前对话里用 Node.js 写一个网页
运行 node app 并在当前对话里告诉我输出
Start the dev server and tell me the port in this chat
启动 Node.js 服务，在当前对话告诉我端口
帮我装一下 Vue.js
给项目配置 CI/CD，完成后告诉我
Set up CI/CD for the project and tell me here
把 A/B 测试方案存成文档
Save an explanation of TCP/IP to my desktop
执行数据库迁移，不需要写文件，在当前对话告诉我结果
不需要保存文件，跑一下测试告诉我结果
No files needed, just run the unit tests and tell me the result
给我一份 PDF 版的简历
给我一份 Word 版的会议纪要
告诉我 git log 最近三条提交
在对话里告诉我 git log 最近三条提交
告诉我 npm test 有几个用例失败
压缩这些图片，在当前对话里告诉我大小
给我一份 Excel 版的预算
简历给我 PDF 格式的
给我一份简历，PDF 格式
做一份 PPT 直接发给我
写一份 Word 文档，直接发我
告诉我 git status 现在是什么情况
告诉我 npm run build 有没有报错
告诉我 docker ps 里有几个容器
Tell me the last three git log entries
Tell me how many npm test cases fail
Compress these images and just tell me the size
裁剪这张照片，直接告诉我尺寸
统计桌面上有多少个文件，直接告诉我
告诉我桌面上有几个文件
告诉我这个仓库有多少个分支
Tell me how many files are in this folder
转码这段视频，直接回复我时长
压缩图片后在当前对话里告诉我大小
修改登录页后直接回复我
优化首页加载速度，直接告诉我结果
Refactor the login module and just reply with what changed
Speed up the home page and just tell me the result
在当前对话里告诉我大小，先压缩这些图片
先跑测试，直接回复我结果
帮我订一张机票，直接告诉我时间
升级依赖，直接回复我升了哪些
Resize the photos and reply here with the new sizes
在对话里告诉我 npm outdated 列了哪些包
直接告诉我，运行测试的结果是什么
帮我把简历排版成 PDF
要一份 PPT，讲 Node.js
来一份 Word 版的 Vue.js 教程
给我做个 Excel 预算表
Give me the notes as a PDF
I want a spreadsheet of these numbers
告诉我 npm ls 里有没有 react
看一下 git diff 改了哪些文件，直接告诉我
查一下磁盘还剩多少空间，在当前对话里告诉我
Tell me whether npm run lint reports errors
Tell me which branch git is on
Count the files in my downloads folder and just tell me
检查一下构建有没有通过，直接告诉我
把这些照片重命名，直接回复我好了没有
合并这两个 PDF，直接回复我
录一段屏幕，直接告诉我时长
在当前对话里告诉我测试覆盖率是多少
帮我关掉占用 8080 端口的进程，直接回复我
Uninstall lodash and just reply done
提醒我明天开会，直接回复我好了
把这份合同翻译成英文，存成 Word
给我一版 PPT 的演讲稿文件
帮我抠图，直接告诉我好了没有
把下面这段话做成海报：六一快乐
Turn this paragraph into a PDF: we will meet tomorrow
给这个项目写单元测试，直接回复我
帮我写个爬虫脚本，直接告诉我怎么用
Set an alarm for 7am and reply here when done
把音乐关掉，直接回复我
用 git blame 看看谁改的，直接告诉我
帮我跑个脚本，直接告诉我输出
告诉我最近一次提交是谁写的
在当前对话里告诉我这个项目用了哪些依赖
Tell me what the build log says
生成一段视频，直接发我
Generate an image of a cat and reply here
帮我把字幕加到视频里，直接回复我
给我一份 Markdown 文档
帮我把这周的数据做成图片
写一份 PDF 报告，直接回复我
帮我检查 npm audit 有没有漏洞，直接告诉我
跑一遍 lint，直接回复我有没有错误
Give me a PDF version of my resume
Create a folder called drafts and reply here
Tell me what git diff shows
在对话里告诉我 git stash list 里有几条
替换掉这些图片里的水印，直接告诉我好了没
把日志清空，直接回复我
Move the photos to a new folder and just tell me how many
帮我安装依赖，在当前对话里告诉我结果
导出聊天记录，直接回复我
给我生成一张头像，直接发我
在当前对话回复 ls 的输出
告诉我 pwd 的结果
在对话里告诉我 date 命令的输出
告诉我 whoami 返回什么
Tell me what uname -a prints
写一份报告存起来，直接回复我路径
告诉我 hostname 命令返回的内容
在当前对话里回复 uptime 会显示什么
告诉我 df -h 输出了什么
告诉我 \`ls\` 的输出
告诉我「git status」的结果
在当前对话告诉我 "pwd" 返回什么
把 whoami 的结果贴在当前对话里
告诉我 pwd 的输出是什么
告诉我 ps aux | wc -l 的结果
告诉我 id 这个命令打印了什么
直接回复我 env 列出了哪些变量
Tell me what whoami returns
Tell me what ls shows in this folder
What does pwd print? Reply here.
Reply here with the output of ls
Tell me the result of pwd
Tell me what the date command outputs
Tell me what \`hostname\` returns
Reply in chat with the ls output
Tell me what df -h shows
What does uname return on this machine?
Give me the results of whoami in this chat
写一份周报存好，告诉我路径
写一首诗存下来，在当前对话告诉我
在当前对话里写一段总结并存档
帮我写个总结保存下来，直接回复我
写一段会议总结存一份，直接回复我
直接回复我一份报告，同时保存一下
写一份报告，直接回复我路径
写一份报告，直接告诉我文件路径
Write a report and store it, then reply here with the path
Write a poem and keep a copy, just reply when done
Write a short report and reply with the file path
Draft a summary, archive it and tell me here
在对话里总结今天的要点，存起来
用 ls 看看有哪些文件，直接告诉我
告诉我 uname -m 的输出
在当前对话里贴出 id 的输出
只在当前对话回复 pwd 的输出，不要文件
告诉我 sw_vers 显示什么
直接告诉我 lsof -i :8080 的结果
告诉我 du -sh * 的结果
回复 which node 的输出
在对话里回复 echo $PATH 的结果
告诉我 crontab -l 列出了什么
把 df 的输出发给我
在当前对话里告诉我 ifconfig 的返回内容
告诉我 git 命令 status 的输出
告诉我 \`uname -a\` 会打印什么
告诉我 “whoami” 命令的返回值
告诉我 top 现在显示的内容
直接回复我 ls -la 的完整输出
用 du 看看这里占了多少空间，直接告诉我
在当前对话里告诉我 netstat 输出的结果
Tell me what lsb_release -a prints
Tell me in this chat what id prints
Paste the output of env here
What does date print right now?
Tell me what "uptime" shows
Reply with what the pwd command returns
Show me what ls -la lists here
Tell me the results from ping here
Reply here with the whoami command's output
Tell me what which node prints
Use ls to see which files are here and tell me
写一份周报并存好，直接回复我
写一段总结，存盘，然后回复我好了
写一首诗，帮我存起来，直接回复我
在当前对话里列一个清单，存下来
写份说明留存，直接回复我
写完自我介绍后保存一份，直接回复我
把总结存好，在当前对话里告诉我
写一份分析，把保存位置告诉我
写一份方案，告诉我存在哪了
写一份如何学英语的报告存起来，直接回复我
Write a summary, save it, and tell me here
Write a plan, store the plan, and just reply when done
Draft a memo and tell me where you saved it
Write a note to disk and reply here
Write a report and just tell me the file name
Write a poem to be stored, just reply when done
告诉我当前目录是什么
告诉我当前分支叫什么
告诉我这台电脑的主机名
告诉我本机的 IP
告诉我 pwd
告诉我 arch 返回的结果
在对话里告诉我 ls /tmp 里的输出
回复我 pwd 命令现在的输出
告诉我执行 whoami 返回什么
在当前对话告诉我 nslookup example.com 的结果
告诉我 'ls -la' 的输出结果
告诉我 npm -v 的结果
在对话里回复 node -v 输出什么
告诉我 brew list 列出了哪些软件
只回复 date 的结果就行
帮我看 df -h 的输出，直接告诉我
用 wc 数一下行数，直接回复我
把 uptime 命令的输出直接回复我
在当前对话里汇报 ping 的结果
Tell me what sw_vers prints
Reply with what ls prints
Tell me what the uptime command shows
Just reply with the result of whoami
Tell me here what arch outputs
Tell me what ping returns
Tell me the output from date
Tell me what brew list prints in this chat
Using ls to check the folder, tell me what is there
写一封信存着，直接回复我
写一份产品介绍存起来，直接回复我
写一段话，帮我存一下
整理今天的要点，存成笔记
写一份清单，存个档，直接回复我
帮我记下来，直接回复我
写个方案，告诉我文件名
写一份总结备份，直接回复我
在当前对话里写一份日报，然后归档
写一段说明，保存，在当前对话回复好了
Write a letter, archive a copy, reply here
Write a story and store it somewhere safe, reply here
Write a list, keep a copy, and reply here
Write a summary and tell me the file path
Prepare a report and reply with its path
Tell me here where you stored the report
告诉我我现在的工作目录是什么
告诉我当前文件夹是哪个
在当前对话里告诉我这台机器的系统版本
告诉我 groups 命令的输出
在对话里回复 tty 的结果
告诉我 sysctl hw.ncpu 返回什么
在当前对话里告诉我 vm_stat 打印的内容
只告诉我 hostname 的输出，别的不要
直接回复我 ruby -v 显示什么
回复「pwd」的结果
告诉我 lscpu 命令会输出哪些内容
在对话里告诉我用 df 查到的剩余空间
Tell me what arch returns
Reply here with what groups outputs
Tell me what the hostname command prints
Give me the result of uptime
Tell me the output of tty in this chat
What does pwd show?
写一篇短文存起来，告诉我好了
写三句祝福语并保存好，直接回复我
在对话里写个计划，存下来备用
写一份纪要存档，直接回复我
整理一份要点，存着以后用，直接回复我
写一份检讨，直接回复我保存路径
Write a memo, store it, reply here
Write a poem and archive it, then just reply done
Write a short bio and give me the file path
`;

const goals = (block: string) => block.trim().split('\n');
const verdicts = (goal: string) => [zh, en].map((language) => isReplyOnlyGoal(goal, buildGoalContractReview({ goal }, language)));

describe('isReplyOnlyGoal', () => {
  it('reads a custom condition that starts with 只, unlike the contract limits', () => {
    expect(isReplyOnlyGoal('在当前对话里解释 Node.js 是什么', '只运行测试并全部通过')).toBe(false);
    expect(isReplyOnlyGoal('在当前对话里解释 Node.js 是什么', '只修改与目标直接相关的文件')).toBe(true);
  });

  it('lets a goal finish on the chat reply when that is all it asks for', () => {
    expect(goals(REPLY_SETTLES).filter((goal) => verdicts(goal).includes(false))).toEqual([]);
  });

  it('wants evidence when the goal asks for a file, a command or a change', () => {
    expect(goals(NEEDS_MORE_THAN_A_REPLY).filter((goal) => verdicts(goal).includes(true))).toEqual([]);
  });
});
