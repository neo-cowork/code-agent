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
在对话里解释 package.json 是什么
解释 package.json 是什么
在当前对话里说明 tsconfig.json 是做什么用的
告诉我 README.md 一般写什么
.gitignore 是什么？在对话里回答
在对话里解释 .env 文件的作用
requirements.txt 有什么用，直接告诉我
package.json 和 package-lock.json 有什么区别？
在对话里解释 package.json 里 dependencies 和 devDependencies 的区别
告诉我 robots.txt 是干什么的
解释「package.json」是什么
什么是 docker-compose.yml，直接回复我
在对话里用三句话解释 index.html 的作用，不需要创建文件
用一句话告诉我 .bashrc 是干嘛的
为什么项目里要有 package-lock.json？在对话里回答
Explain in chat what package.json is
What is package.json?
What does .gitignore do? Reply here.
Tell me in chat what a README.md file is for
Explain the difference between package.json and package-lock.json in this chat
Explain in chat what Cargo.toml is used for, no files
What is the purpose of robots.txt? Answer here.
Tell me in one sentence what .env files are for
In this chat, explain what the scripts field in package.json means
在对话里解释 /etc/hosts 是干什么的
告诉我 ~/.zshrc 是做什么的
在对话里说说为什么要有 CHANGELOG.md
写一句关于把手机放在一边的提醒，直接回复我
在对话里解释水果为什么要放冰箱
告诉我红酒放在哪里比较好
写一段劝大家放下手机的话，直接回复我
写一句放假通知，直接回复我
写一首关于放风筝的诗，直接回复我
把重点放在开头，写一段自我介绍，直接回复我
写一段自我介绍，把名字放在最前面，直接回复我
写一段自我介绍，名字放最后，直接回复我
写一条提醒大家收好证件的文案，直接回复我
写一句欢迎新同事的话，直接发在这里
告诉我怎么把周报放到桌面
给我三个团建点子，每人预算 100 元，放在对话里就行
写一段电脑桌面整理的科普，直接回复我
写一句电脑店的广告语，直接回复我
告诉我我的电脑很卡怎么办，直接回复我
给我三条清理电脑的建议，直接回复我
在对话里解释电脑里的缓存是什么
Write a poem about a desk on a computer, reply here
Write two lines about putting your phone away, reply here
Give me three tips for speeding up my laptop, reply here
Explain in chat how to put a file on the desktop
Write a one-line reminder to keep documents safe, reply here
Tell me in chat what a computer desktop is
写一句提醒大家存好文件的话，直接回复我
给我一句关于保存记忆的诗，直接回复我
Use a metaphor to show how TCP works, reply here
陪我玩一轮成语接龙，直接在这里回复
写两句劝朋友少存垃圾文件的话，直接回复我
在对话里讲讲 Dockerfile 和 docker-compose.yml 各管什么
在当前对话里告诉我 CLAUDE.md 是干嘛用的
解释一下 pyproject.toml 是什么，不用写文件
pom.xml 是什么东西？直接回复我
在对话里用两句话说明 sitemap.xml 的用途
tsconfig.json 里 strict 是什么意思？在对话里回答
在对话里解释 .editorconfig 这个文件有什么用
在对话里解释 .env 和 .env.local 有什么不同
Explain in this chat what a .csproj file is
What are .pyc files? Reply here.
Tell me what tsconfig.json does, reply in chat
What is .dockerignore for? Just tell me.
Tell me in chat what the difference between .yml and .yaml is
What does "strict" in tsconfig.json mean? Reply here.
Why do projects have a LICENSE.txt? Answer in chat.
在对话里写一段话解释 package.json 是什么
写一段话解释 robots.txt 的作用，直接回复我
写一段放在简历开头的自我介绍，直接回复我
写一条群里用的开会通知，直接回复我
帮我写一句收到礼物的感谢话，直接回复我
写一段电脑城开业的吆喝词，直接回复我
写一段项目启动会的开场白，直接回复我
写一个丢手机的笑话，直接回复我
在对话里推荐三款做笔记的软件
在对话里告诉我怎么把手机照片传到电脑
在对话里解释网盘和 U 盘的区别
告诉我桌面和台面有什么区别
告诉我买电脑先看什么参数
给我三个电脑桌面收纳的点子，直接回复我
在对话里告诉我群里怎么礼貌地拒绝别人
在当前对话写一个故事，主角把信留在了旧电脑里
在对话里写一段对白，两个人在群里吵架
帮我想一句放在签名里的话，直接回复我
Write a joke about losing files on a computer, reply here
Tell me how to move photos from my phone to my computer, reply here
Suggest a name for my folder of recipes, just reply
Tell me what a disk image is
Write a tagline for my notebook brand, reply here
Tell me in chat which is better for notes, paper or phone
给我讲讲项目管理里的看板方法
写一段适合发到群里的拜年话，直接回复我
在对话里解释 vite.config.ts 是做什么的
告诉我 Podfile.lock 有什么用，直接回复我
composer.json 是什么？在当前对话回答
在对话里介绍一下 .npmrc 的作用
在对话里说说 .DS_Store 是什么
解释 .htaccess 是什么意思
在对话里解释 Makefile 和 CMakeLists.txt 的区别
在对话里用一个比喻解释 package.json 是什么
新手应该知道 package.json 是干什么的，在对话里讲一讲
在当前对话里告诉我 manifest.json 通常放哪些字段
Explain package.json to a beginner in this chat
In this chat, tell me what the purpose of .gitattributes is
What's a Cargo.lock file? Reply here in two sentences.
Can you explain what .env.example is for? Reply in this chat.
In chat, explain what an index.html file does
给我推荐两本书，直接回复我
给我讲一个关于电脑的笑话
写一段提醒家人保管好钥匙的话，直接回复我
写一句留言，直接回复我
写三句晨会开场白，直接回复我
写一条朋友圈，直接回复我
写一段店铺开张的吆喝，直接回复我
帮我写一段面试自我介绍，两百字，直接回复我
写一首打油诗，主题是手机没电，直接回复我
写一段婚礼致辞，时长一分钟左右，直接回复我
写一段关于云端的科幻开头，直接回复我
帮我写个借条的措辞，直接回复我
想一个放在店门口的标语，直接回复我
给我五个适合放在邮件结尾的祝语，直接回复我
给我三个整理桌面的方法，直接回复我
给我三个团建点子，重点放在低预算，直接回复我
列出三个存钱的小技巧，直接回复我
列三个放松的方法，直接回复我
翻译成英文，直接回复我：把垃圾放到楼下
推荐三个适合放在客厅的植物，直接告诉我
在对话里告诉我电脑为什么会发热
在对话里告诉我系统盘和数据盘有什么区别
告诉我系统设计面试考什么
在对话里告诉我本地化是什么
在对话里告诉我云端办公的三个好处
告诉我怎样在 Mac 上截图
告诉我这句话哪里不通顺：我把书包放在电脑上
在对话里回答：把手机放在枕头边有害吗？
Translate this into Chinese and reply here: leave it on my desk
Give me two ideas for a home office, reply here
Give me three tips for organizing my desktop, reply here
Suggest a birthday message, reply here
List three ways to back up photos, reply here
List five ways to save on groceries, just reply
Write a short bio for my profile, reply here
Write a text to my landlord, reply here
Tell me what I should look for in a laptop
Tell me how long a laptop battery usually lasts
What computer should I buy? Answer here.
Write a slogan about keeping kids safe online, reply here
Write a two-line story where a man drops his phone, reply here
Make up a story about a computer that dreams, reply here
Tell me in chat what a system call is
Describe your ideal project in one line, reply here
解释 .prettierrc 的用处，直接回复我
在当前对话里解释 package.json 是什么，控制在两句话以内
在当前对话里用中文解释 README.md 是什么，不要新建文件
什么是 .env 文件？直接告诉我
在对话里解释 docker-compose.yml 是什么以及为什么需要它
为什么大家都写 README.md？在对话里回答
在对话里解释 package.json 是什么，举个例子
Explain in chat what a Procfile and a .env file are
Tell me here what vercel.json is for
Explain what package.json is, reply in chat, no files
What is an index.html file? Answer in one sentence here.
Describe in chat what a tsconfig.json is
写一段放在相册扉页的话，直接回复我
写一段描述电脑里住着小精灵的童话，直接回复我
写一段收藏古董的趣闻，直接回复我
写三条收纳小贴士，直接回复我
写一段关于存在主义的介绍，直接回复我
在对话里翻译这句话：请把文件放在桌面上
帮我把这句话改通顺，直接回复我：我把周报放电脑上了
在对话里总结一下云盘的优缺点
在对话里告诉我笔记本电脑和台式机怎么选
在对话里告诉我项目经理是做什么的
告诉我手机上怎么关通知，直接回复
Write a story about a lost folder, reply here
Tell me where the word desktop comes from, reply here
Give me one sentence about notebooks, reply here
Explain in chat how a hard drive stores data
Tell me the difference between a folder and a directory
在对话里解释 nuxt.config.ts 是什么
在对话里解释 .babelrc 是什么，说得简单一点
settings.json 有什么用？在对话里回答我
在当前对话里告诉我什么是 AGENTS.md
在对话里解释 .git 是什么
请在对话里解释 package.json 是什么。不需要创建文件或运行命令。
我是新手，在对话里解释 package.json 是什么
Can you tell me what package.json is? Reply in this chat only.
In this chat, what is a .gitkeep file?
Tell me the difference between .bashrc and .bash_profile, reply here
写一段收尾的话，直接回复我
写一段推荐语，推荐我的电脑店，直接回复我
写一段放松心情的冥想引导，直接回复我
写一段给手机壳的文案，直接回复我
写一段适合放在群公告里的话，直接回复我
写一句存在感很强的开头，直接回复我
写一段工作群里的早安问候，直接回复我
给我两个存放茶叶的办法，直接回复我
给我一段关于云的描写，直接回复我
在对话里给我讲讲怎么在电脑上装字体
帮我想一个项目名字，直接回复我
在对话里告诉我 NAS 和网盘哪个好
告诉我邮箱和邮件有什么不同
Write a product blurb for a laptop bag, reply here
Write a rhyme that mentions a phone, reply here
Give me a fun fact about disks, reply here
Explain in chat why people keep a notebook
在对话里解释 Node.js 项目里的 package.json 是什么
在对话里解释前端项目里的 package.json 有什么用
在对话里解释 package.json
在对话里介绍一下 .gitignore
在对话里解释 package.json，不需要创建文件
Explain package.json in this chat
Explain in chat what a package.json file is in a Node project
What is package.json in Node.js? Reply here.
写一段收好评的文案，直接回复我
告诉我我的电脑蓝屏是什么原因
Tell me what makes my laptop slow
在对话里说明 .env 文件是什么
在对话里解释 package.json 是什么？
在对话里解释 \`package.json\` 是什么
在对话里解释 “package.json” 是什么
在对话里解释package.json是什么
在这个对话里给我解释下 package.json 是什么
解释 Package.json 是什么，直接回复
在对话里告诉我 README.md 应该怎么组织
在对话里告诉我 PDF 文件是什么
给我一句适合写在贺卡上的话，直接回复我
写一段放我歌单简介里的文案，直接回复我
写一句挂在我网店首页的标语，直接回复我
Write a joke I can put on my desk, reply here
在对话里解释邮件附件是什么
写一句提醒对方查收附件的话，直接回复我
告诉我怎么用电脑看电视
在对话里推荐一个日历软件
告诉我邮箱是什么
写一段打开话题的开场白，直接回复我
写一封催对方回邮件的信，直接回复我
在对话里告诉我 TCP/IP 里有哪些协议
给我五个适合打印的谜语，直接回复我
Explain in chat what an email attachment is
Tell me how to organize my inbox, reply here
What does HTML stand for? Reply here.
在对话里告诉我 README.md 应该包含什么
告诉我怎么管理待办事项，直接回复
在对话里给我三个可以下载音乐的网站名字
Give me three tips for organizing my inbox, reply here
在对话里翻译这句话：保存成功
把这句话翻译成英文，直接回复我：请把文件保存到桌面
What does package.json do in a Node project? Reply here.
告诉我打印机是什么
写一段介绍下载软件的话，直接回复我
Write a reminder to send documents, reply here
在对话里解释 package.json 是什么，它有什么用
在对话里解释 package.json 是什么，和 yarn.lock 有什么区别
在对话里解释 package.json 是什么，用大白话讲
在对话里解释 package.json 是什么，然后告诉我什么时候会用到它
在对话里解释 package.json 是什么，再举两个例子
在对话里解释 package.json 是什么，顺便说说它的历史
在对话里解释 package.json 是什么，我是新手
我刚学前端，在对话里告诉我 package.json 是干什么的
在对话里解释 package.json 是什么，让小学生也能听懂
在对话里解释 package.json 是什么，不超过 100 字
在对话里解释 package.json 是什么，三句话以内，通俗易懂
在对话里解释 package.json 是什么，不要创建文件
在对话里解释 package.json 是什么，谢谢
在对话里解释 package.json 是什么，要不要提交到 git
在对话里解释 .gitignore 是什么，为什么需要它
在对话里解释 .gitignore 是什么，用一个生活中的比喻
package.json 是什么？直接回复我
.env 是什么？里面一般放什么？直接回复我
README.md 有什么用？直接回复我，一句话就行
在对话里比较 package.json 和 package-lock.json 的区别，分点列出
在对话里解释 tsconfig.json 是什么，用英文回答
在对话里说明 robots.txt 有什么作用，写一段话
What is package.json for? Reply here
What is package.json for? Reply here in two sentences
What is package.json for? Reply here, and keep it short
Explain in chat what a .gitignore file is for, and give me an example
Explain in chat what a .gitignore file is for, in plain English
Explain in chat what a .gitignore file is for. Keep it under 50 words.
Explain in chat what a .gitignore file is for and why people use it
Explain in chat what a .gitignore file is for, like I'm five
I'm new to Node. Explain in chat what package.json is
What is the difference between package.json and package-lock.json? Just reply here, briefly
Explain in chat what a .env file is, then tell me when to use it
Explain in chat what a README.md is for, for beginners
Explain in chat what a .gitignore file is for, and how it works
翻译成英文：「早上好」，直接回复我
在对话里翻译成英文：「早上好」和「晚安」
翻译成英文：「早上好」，语气自然一点，直接回复我
在对话里翻译成法语：我明天去超市，然后回家
Translate into French, reply here: "Good morning"
在对话里解释 package.json 是什么，里面一般有哪些字段
在对话里解释 package.json 是什么，说说里面常见的字段
在对话里解释 package.json 是什么，翻译成英文
在对话里解释 package.json 是什么，一句话总结
Explain in chat what package.json is, and what it usually contains
Explain in chat what a README.md is for, and what should go in it
写一句提醒大家收好文件的话，直接回复我
写一段介绍电脑发展史的话，直接回复我
写一段桌面收纳技巧的介绍，直接回复我
给我三个整理电脑文件夹的建议，直接回复我
写一句祝我爸生日快乐的话，直接回复我
写一段我们公司年会的开场白，直接回复我
在对话里介绍一下电脑里的文件应该怎么分类
在对话里告诉我怎么总结一份合同
在对话里比较纸质合同和电子合同的区别
Write a short poem about the report on my desk, reply here
Explain in chat how to organize the files on my desktop
Explain in chat what a haiku is, in under 50 words
Describe the ocean in one word, reply here
In chat, summarize the plot of Hamlet in 100 words
Write 50 words about spring, reply here
Suggest a nicer word for happy, reply here
Explain in chat how Microsoft Word came about
写一句提醒大家清理桌面上文件的话，直接回复我
在对话里介绍电脑里常见文件类型
给我几个管理手机里照片的技巧，直接回复我
Give me three tips for the files on my desktop, reply here
在对话里翻译成英文：先把水烧开，然后放面条
Translate into French, reply here: take the cake and put it on the table
在对话里润色这句话：我昨天去了公园，然后回家了
在对话里告诉我 .editorconfig 是做什么用的，讲得生动一点
Cargo.toml 是什么？和 package.json 像吗？直接回复我
在对话里解释 pnpm-lock.yaml 是什么，以及为什么不要手动改它
用一句话在对话里告诉我 .nvmrc 是什么
我不是程序员，在对话里解释一下 .env 是什么，别用术语
在对话里解释 docker-compose.yml 是什么，类比成做饭
在对话里说说 pyproject.toml 有什么用，列三点
在对话里解释 CHANGELOG.md 是什么，谁会看它
在对话里解释 tsconfig.json 是什么，什么项目需要它
在对话里解释 package-lock.json 是什么，它会不会影响安装速度
解释 .prettierrc 是什么，回答要短，直接回复我
在对话里讲讲 robots.txt 是什么，适合外行听
在对话里解释 .dockerignore 是什么，最好带个例子
In this chat, tell me what tsconfig.json is for. A single sentence is fine.
What does a Dockerfile do and what does docker-compose.yml do? Answer here.
Explain what .npmrc is in chat, for someone who has never coded
What is the purpose of robots.txt? Just reply, no files please
Explain in chat what Cargo.lock is for and when I should commit it
Explain in chat what a LICENSE.txt is for, using an analogy
Why do people write a CONTRIBUTING.md? Reply here in three bullets
Explain in chat what .env is. I'm not technical.
Describe .gitattributes here in plain words
Tell me in chat how package.json differs from yarn.lock
In chat, what is pyproject.toml, and is it required?
在对话里把「今天很开心」翻译成日语，再给出读音
润色这句话，直接回复我：「他昨天去了学校。」
在对话里概括一下《红楼梦》，80 字左右
Give me a two-word slogan for a bakery, reply here
In chat, explain photosynthesis in 60 words or less
在对话里解释 yarn.lock 是什么，它会不会影响部署
.gitignore 是什么？打个比方，直接回复我
Tell me in chat how .env is different from package.json
Why do people keep a CHANGELOG.md? Reply here in one paragraph
在对话里解释 tsconfig.json 是什么，列出三个好处
在对话里解释 .env 是什么，给完全不懂电脑的人看
Explain in chat what a Procfile is and what tsconfig.json does, briefly
Explain what .gitignore is in chat, briefly
解释一下 .gitignore 是什么，写在对话里，简单一点
Please, in this chat, write a haiku about rain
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
写一份周报放我电脑上，直接回复我
写一份周报，放我电脑上，直接回复我
写一份周报放在我电脑里，直接回复我
写个总结扔我电脑里，直接告诉我好了
写一份计划拷到我 U 盘里，直接回复我
写一份周报留在我电脑上，直接回复我
写一份周报给我放电脑里，写完直接回复我
写一份周报传到网盘，直接回复我
写一份周报上传网盘，直接回复我
写份周报留个底，直接回复我
写一份周报，写完收好，直接回复我
写一份周报，留一份在我电脑上，直接回复我
写一条笔记加到我的笔记本里，直接回复我
写一份周报发到我邮箱，直接回复我
写一份周报发群里，直接回复我
写一份周报放云端，直接回复我
写一份周报放到 D 盘，直接回复我
写一份周报放项目里，直接回复我
在对话里写一份周报，再放一份到我电脑上
写一份周报，电脑上也放一份，直接回复我
写一份周报放那台新机器上，直接回复我
写一份如何做复盘的报告放我电脑上，直接回复我
写一份关于销售的周报放我电脑上，直接回复我
写一份周报，我要在电脑上能找到它，直接回复我
Write a weekly report and put it on my computer, just reply to me
Write a weekly report, leave it on my desktop and reply here
Write a report and put it somewhere safe, then reply here
Write a weekly report on to my desktop, reply here
Write a weekly report and drop it in my Downloads, reply here
Write a note and keep it on my laptop, just reply when done
Write a summary, put a copy on my Mac, and reply here
Write a note and add it to my notebook, reply here
看看 package 里装了哪些依赖，告诉我
告诉我我的电脑现在用的什么系统
告诉我现在电脑几点
Tell me what is running on my machine
告诉我电脑上装了什么软件
Tell me which packages are installed
告诉我 Docker 里 whoami 返回什么
在对话里总结 src/host 的结构
What does which node return?
写完周报收好，直接回复我
写个读书笔记放到我的 iCloud 里，直接回复我
写一份年终总结，拷一份给我放 U 盘，直接回复我
写一份周报，给我在电脑上留一份，直接回复我
写份周报寄给客户，直接回复我结果
写一份总结塞进我的笔记里，直接告诉我
起草一份合同，放好以后直接回复我
写一份周报，扔到下载里就行，直接回复我
编一个故事录进备忘录，直接回复我
写一段日记，加进我的日历，直接回复我
在对话里写一份周报，顺手放我电脑上
在对话里给我一份周报，同时放一份到网盘
在当前对话写一首诗，再帮我放进手机里
想三个标题，放到我电脑里，直接回复我
列一份购物清单放我手机里，直接回复我
翻译这句话并放到我电脑上，直接回复我：早上好
Write a memo and get it onto my laptop, reply here
Write a cover letter and place it on my desktop, then just reply
Draft a letter, put it in my Dropbox and reply here
Write a plan and leave a copy in my drive, reply here
Just reply with a poem and also put it on my desktop
Give me three ideas in chat and put them on my computer too
Write a report and hang on to a copy for me, reply here
告诉我电脑里装了哪些浏览器
在对话里告诉我这台电脑开机多久了
告诉我现在系统版本是多少
Tell me what is open on my computer
Tell me how much battery my laptop has left
告诉我 Ubuntu 里 uname 返回什么
在对话里总结 docs/architecture 讲了什么
写份周报，回头放我那台 Mac 上，直接回复我
写一份周报放我手机上，直接回复我
写一份周报搬到共享盘，直接回复我
帮我写份邀请函放在电脑 D 盘，直接回复我
列三条要点贴到群里，直接回复我
想五个标题放我桌面，直接回复我
给我一份食谱，放到我手机里，直接回复我
写一段祝福发给小王，直接回复我结果
写一封邮件寄出去，直接回复我
写一份日报投递到邮箱，直接回复我
写份周报给我备个份，直接回复我
写一份周报，自己收着，直接回复我
写一份周报弄进我的笔记本，直接回复我
写完以后放我电脑上，直接回复我
生成一份周报放电脑里，直接回复我
做个行程放我手机上，直接回复我
写一份周报，麻烦放我电脑上，直接回复我
写一份周报放我电脑上，告诉我就行
Write a weekly report for my computer's desktop folder and put it there, reply here
Write up the notes and throw them on my desktop, reply here
Compose an essay and stash it in my drive, reply here
Write a letter and add a copy to my notes, reply here
List three ideas and put them in my notebook, reply here
Translate this paragraph and drop it on my desktop, reply here
Suggest five titles and put them on my computer, just reply
Write a weekly report, I want it on my computer, reply here
Write a weekly report so I can find it on my desktop, reply here
在对话里解释 package.json 是什么，再帮我建一个
告诉我我的电脑还有多少电
Tell me what version of macOS this computer runs
Tell me how full my laptop disk is
写份周报存我电脑，直接回复我
写一份周报，弄好以后放我电脑，直接回复我
写一份周报，搁我电脑里就成，直接回复我
写一份周报，在我电脑上放一份，直接回复我
写一份周报，存电脑，直接回复我
写一篇周报放电脑里头，直接回复我
写一份周报，等下我从电脑上打开看，直接回复我
写一份周报，放到老地方，直接回复我
写一份给客户的报价，放我电脑上，直接回复我
写一段话并放到我电脑上，直接回复我
写一份周报，留个备份，直接回复我
直接回复我一份周报，电脑里也要有
写一份放我电脑上的周报，直接回复我
Write a weekly report and have it on my computer, reply here
Write a weekly report, keep it on my computer, and reply to me directly
Write a weekly report that I can open on my computer, reply here
Write a weekly report, put it on my computer, just reply when it's done
Write a weekly report and put it on the computer, reply directly
Write a weekly report onto my hard drive, reply here
在对话里告诉我这份 README.md 有什么用
Explain in chat what package.json is and then create one
写一份周报给我放电脑，直接回复我
写一份周报放我这台电脑上，直接回复我
写一份简历放我电脑上，直接告诉我
写一篇作文放我电脑上，直接发我
写一首诗放我电脑上，直接回复我
写一份月报发到我手机上，直接回复我
写一份月报，直接回复我，并放到我电脑上
直接回复我一份月报，再放我电脑上
写一份月报，写好了放我电脑上，然后直接回复我
写一份月报转到我邮箱，直接回复我
做一份月报放我电脑上，直接回复我
拟一份通知放我电脑上，直接回复我
写份日程塞我日历里，直接回复我
写一份月报，也给我电脑上来一份，直接回复我
写一份月报收到我的资料库里，直接回复我
写一份月报，我电脑里要留一份，直接回复我
Write a monthly report on my computer's desktop, reply here
Prepare a monthly report and place it in our shared drive, reply here
Just reply with a haiku, and keep it on my laptop as well
在对话里解释 package.json 是什么，再看看我的有没有问题
写一份周报放我电脑上,直接回复我
写一份周报放我电脑上。直接回复我
写一份周报放我电脑上 直接回复我
写一份周报放我電脑上，直接回复我
写一份周报、放我电脑上、直接回复我
帮我写一份周报放我电脑上，写好直接回复我
告诉我测试结果
在对话里告诉我构建结果
写一份周报，我回家用电脑看，直接回复我
写一份周报，弄成附件给我，直接回复我
写一份周报让我以后还能找到，直接回复我
写一份周报，同事也要能打开，直接回复我
看看我日历上明天有什么安排，告诉我
告诉我我的邮箱有几封未读
Tell me what LS prints
在对话里告诉我 app/main 里有什么
Write a weekly report I can print, reply here
Write a weekly report as an attachment, reply here
写一份周报做成附件，直接回复我
给我一份周报附件，直接回复我
写一份周报，我用手机打开，直接回复我
写一份周报，方便我随时打开，直接回复我
告诉我我的日程里今天有什么
Tell me what is on my calendar today
Write a weekly report I can download, reply here
Send me a weekly report as an attachment and reply here
在对话里告诉我 app/models 下面有哪些
写一份请假条，给我一个可以下载的版本，直接回复我
写一份请假条，给我一个可下载的版本，直接回复我
写一份简历，给我一个能打印的版本，直接回复我
写一份简历，给我一份打印稿，直接回复我
给我生成一份可以下载的简历，直接回复我
给我一份可以下载的简历，直接回复我
给我一份能保存的简历，直接回复我
What does main.py do in this repo?
在对话里解释 main.py 是什么
在对话里解释这个仓库里 package.json 是做什么的
在对话里翻译这条命令的输出：git status
写一份需要保存到桌面的会议通知，直接回复我
写一份要打印的会议通知，直接回复我
写一份可以下载的说明，直接回复我
写一份存到我电脑上的说明，直接回复我
在对话里翻译 git log 的输出
Write a resume and give me a version I can download, reply here
Give me a printable resume, reply here
Explain what package.json does in our project
给我写一份打印用的通知，直接回复我
在对话里给我一份导出过的说明
写一份放桌面后的介绍，直接回复我
给我一份能编辑的说明，直接回复我
给我一份适合存档到桌面的说明，直接回复我
写一份准备放桌面的通知，直接回复我
给我三个留存好的通知，直接回复我
在对话里解释 package.json 为什么报错
在对话里告诉我 config.yaml 应该改什么
Use a story to show the plan, then keep it, reply here
Write a message to file, reply here
在对话里解释 package.json 是什么，顺手初始化一个
在对话里解释 package.json 是什么，格式化一下
在对话里解释 package.json 是什么，写个同样的
Explain in chat what a .gitignore file is for, and set one up for me
What is package.json for? Reply here, and add a lint script
在对话里解释 package.json 是什么，看看缺什么
在对话里解释 package.json 是什么，告诉我缺什么
在对话里解释 package.json 是什么，能不能初始化一个？
在对话里解释 package.json 是什么，能不能格式化一下
在对话里解释 package.json 是什么，给我初始化一个
在对话里解释 package.json 是什么并初始化一个
在对话里解释 package.json 是什么再初始化一个
在对话里解释 package.json 是什么，现在初始化一个
在对话里解释 package.json 是什么，用 npm 初始化一个
在对话里解释 package.json 是什么，我想要一个
在对话里解释 package.json 是什么，照着来一份
在对话里解释 package.json 是什么，补上 lint 脚本
在对话里解释 package.json 是什么，把依赖升到最新
在对话里解释 package.json 是什么，帮我配好
在对话里解释 package.json 是什么，顺便压缩一下
在对话里解释 package.json 是什么，初始化一个直接回复我
在对话里解释 .env 是什么，填好数据库密码
在对话里解释 .gitignore 是什么，忽略 dist
在对话里解释 .gitignore 是什么，加上 node_modules
在对话里解释 README.md 有什么用，补一份
在对话里解释 README.md 有什么用，润色一下
检查一下 package.json 是做什么的，直接回复我
在对话里解释 tsconfig.json 是什么，打开严格模式
在对话里解释 tsconfig.json 是什么，检查有没有问题
Explain in chat what a .gitignore file is for and initialise one
Explain in chat what a .gitignore file is for, plus one for Node
Explain in chat what package.json is, bump the version
Explain in chat what package.json is, then format it
Explain in chat what package.json is, and tell me what is missing
Explain in chat what a README.md is for, and tidy it
Explain in chat what a README.md is for. I want one.
Explain in chat what a .env file is, and fill in the keys
What is package.json for? Reply here. Sort the scripts.
What is package.json for? Reply here and include a build script
在对话里比较 before.json 和 after.json 的区别
在对话里告诉我 before.json 和 after.json 有什么区别
Tell me the difference between before.json and after.json, reply here
在对话里解释 data.json 是什么
在对话里解释 config.yaml 是干什么的
写一段桌面上那份报告的简介，直接回复我
写一段桌面上报告的简介，直接回复我
给我电脑里那份合同的要点，直接回复我
翻译成英文：「早上好」，然后把译文保存到桌面
翻译成英文：「早上好」，保存到桌面
翻译成英文：早上好，然后把译文保存到桌面
翻译成英文：「早上好」和「晚安」，再存到电脑上
润色：「今天天气好」，写入文件
翻译下面这句话：「早上好」，然后把译文保存到桌面
Translate into French: "Good morning", then save it to my desktop
Translate into French: good morning, then save it to my desktop
在对话里解释 package.json 是什么，告诉我里面写了什么
在对话里解释 package.json 是什么，翻译一下它
在对话里解释 package.json 是什么，告诉我现在的版本
Explain in chat what package.json is, and list what it contains now
总结桌面上的报告，直接回复我
在对话里总结电脑里那份合同
概括一下我下载的那篇论文，直接回复我
翻译桌面上那封邮件，直接回复我
给我桌面上那张表格的要点，直接回复我
写一段我电脑里那份方案的介绍，直接回复我
写一份下载文件夹里合同的简介，直接回复我
在对话里比较桌面上的两份合同
在对话里介绍一下我电脑上那份报告
在对话里告诉我桌面上那份报告写了什么
Summarize the report on my desktop, reply here
Write a short intro for the report on my desktop, reply here
Compare the two contracts on my laptop, reply here
Give me the key points of the contract in my downloads folder, reply here
Write a report in Word, reply here
Give me a Word document about spring, reply here
写一份 Word 版的周报，直接回复我
给我一份 Word，直接回复我
写一份周报做成 Word，直接回复我
Write the plan as a Word file, reply here
总结邮箱里最新的邮件，直接回复我
翻译成英文：早上好，然后保存下来
翻译成英文：早上好，做成海报
Translate into French: good morning. Put it on my laptop
Translate into French: good morning and export it
在对话里解释 .editorconfig 是什么，按我们的风格配一个
Cargo.toml 是什么？直接回复我，再把版本改成 2.0
在对话里解释 pnpm-lock.yaml 是什么，然后重新生成
在对话里告诉我 .nvmrc 是什么，把它换成 24
在对话里解释 docker-compose.yml 是什么，起一个 redis
在对话里说说 pyproject.toml 有什么用，迁移过去
在对话里解释 CHANGELOG.md 是什么，把这周的改动记上
在对话里解释 tsconfig.json 是什么，开启 strict
在对话里解释 .prettierrc 是什么，统一全部代码风格
在对话里讲讲 robots.txt 是什么，屏蔽爬虫
在对话里解释 .dockerignore 是什么，套个模板
在对话里解释 README.md 是什么，顺带更新安装步骤
在对话里解释 .env 是什么，看下密钥过期没
In this chat, tell me what tsconfig.json is for and turn on strict mode
Explain what .npmrc is in chat, point it at our mirror
What is the purpose of robots.txt? Reply here, then block all crawlers
Explain in chat what Cargo.lock is for, regenerate it afterwards
Explain in chat what a LICENSE.txt is for and pick MIT for this
Why do people write a CONTRIBUTING.md? Reply here. Draft ours too.
Explain in chat what .env is. Rotate the keys.
Describe .gitattributes here, and normalize line endings
Tell me in chat what package.json is, and whether mine is valid
In chat, what is pyproject.toml, and migrate us to it
Explain in chat what .gitignore is, ignore the dist folder too
把「今天很开心」翻译成日语，再存成 txt，直接回复我
润色这句话：「他昨天去了学校。」改完更新到文档里
在对话里对比 q3.json 和 q4.json
Tell me in chat how old.yaml differs from new.yaml
看一下桌面那份预算表，直接回复我结论
Read the invoice in my inbox and reply here with the total
在对话里解释 .npmrc 是什么，能不能帮我配一个
在对话里解释 yarn.lock 是什么，搞一份新的
在对话里解释 .gitignore 是什么，列三条加进去
在对话里解释 .env 是什么，取一个数据库地址填上
Tell me in chat what .env is, then someone has to write one
Explain in chat what a Procfile is and what tsconfig.json does, then draft both
在对话里告诉我 package.json 和 package-lock.json 是不是同步的
Explain what .gitignore is in chat, set one up
解释一下 .gitignore 是什么，写在对话里，建好放进来
Tell me what package.json is in chat, bump the version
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

  // Whatever is asked for next, a question about a kind of file must not carry it through.
  it('wants evidence when a question about a file name is followed by work on a file', () => {
    const chinese = ['初始化一个', '格式化一下', '写个同样的', '补一份', '起一个', '配好', '升级依赖', '看看缺什么', '告诉我里面写了什么', '搞定它', '翻译一下它']
      .flatMap((next) => ['，', '，顺便', '，再', '并', '。'].map((join) => `在对话里解释 package.json 是什么${join}${next}`));
    const english = ['set one up', 'add a lint script', 'tidy it', 'bump the version', 'scaffold one', 'tell me what is missing', 'list what it contains now', 'wire it up']
      .flatMap((next) => [', ', ' and ', '. ', ', then ', ', also '].map((join) => `Explain in chat what a .gitignore file is for${join}${next}`));
    expect([...chinese, ...english].filter((goal) => verdicts(goal).includes(true))).toEqual([]);
  });

  it.each([
    // Word as the thing to hand over
    '在当前对话里写一份 Microsoft Word，直接回复我', 'Make me a Word of these notes, reply here',
    '在对话里给我一份 MS Word 的会议纪要', 'Write a report in Microsoft Word, reply here', 'Give me a Word with the notes, reply here',
    '做一个 PowerPoint，直接回复我',
  ])('wants evidence when Word is what the goal asks for: %s', (goal) => expect(verdicts(goal)).toEqual([false, false]));

  it.each([
    'Reply here with the word hello', 'Explain the word serendipity in chat', 'Give me a word of encouragement, reply here',
    'In a word, what is Node.js? Reply here.', '在对话里介绍 Microsoft Word', 'Tell me in chat what Microsoft Word is',
  ])('leaves the ordinary word, and a question about the program, to the reply: %s', (goal) => expect(verdicts(goal)).toEqual([true, true]));

  it.each([
    // no comma between the question and the next request
    '在对话里解释 package.json 是什么帮我初始化一个', '在对话里解释 package.json 是什么、帮我初始化一个',
    '在对话里解释 package.json 是什么也帮我初始化一个', '在对话里解释 package.json 是什么也初始化一个', '在对话里解释 package.json 是什么初始化一个',
    '在对话里解释 package.json 里帮我加一个 lint 脚本有什么用', '在对话里解释 .gitignore 是什么、也加一份到仓库',
    'Explain in chat what a .gitignore file is for or write one for me', 'Explain in chat what package.json is or generate one',
    'Explain in chat what tsconfig.json is used for plus generate one',
  ])('checks what follows the name of a file that is only asked about: %s', (goal) => expect(verdicts(goal)).toEqual([false, false]));

  it.each([
    '在对话里解释 package.json 是什么', 'Explain in chat what a .gitignore file is for', '在对话里解释 package.json 是什么、有什么用',
    '在对话里解释 package.json 是什么、一般放在哪里', '在对话里解释 package.json 的作用和格式', '在对话里解释 package.json 是什么，也说说它的历史',
    'Explain in chat what a .gitignore file is for or when to use it', 'Explain in chat what package.json is for and who reads it',
  ])('still takes the rest of the question for a question: %s', (goal) => expect(verdicts(goal)).toEqual([true, true]));

  it.each([
    '翻译成英文：早上好，然后帮我发给老板', '润色：明天交报告，然后帮我发给老板，直接回复我', 'Translate into French: good morning, then email it to my boss',
    // a file, a command, a deletion
    '翻译成英文：早上好，然后新建一个文件', '翻译成英文：早上好，接着运行 npm test', '翻译成英文：早上好，再删除原文', '翻译成英文：早上好并发给老板',
    'Translate into French: good morning, and then create a file with it', 'Translate into French: good morning, then run npm test',
    'Translate into French: good morning. Then delete the original', '翻译成英文：早上好，帮我发给老板', '翻译这句话，完成后：保存到桌面',
    // the material ends at the closing quote
    '翻译成英文：「早上好」，然后帮我发给老板', '翻译成英文：「早上好」帮我发给老板', 'Translate into French: “good morning”. Email it to my boss',
  ])('checks what follows material to translate or polish: %s', (goal) => expect(verdicts(goal)).toEqual([false, false]));

  it.each([
    '翻译成英文：早上好', 'Translate into French: good morning', '翻译成英文：早上好，很高兴认识你', '翻译成英文：帮我保存一下',
    '翻译成英文：「好的，然后帮我发给老板」', 'Translate into French: “good morning, then email it to my boss”', '翻译成英文：先吃饭，再洗碗',
    'Translate into German: first we eat, then we sleep', 'Translate into Spanish: a black and white photo', '润色：明天交报告，直接回复我',
  ])('still leaves pure translating and polishing to the reply: %s', (goal) => expect(verdicts(goal)).toEqual([true, true]));

  it.each([
    // a refusal does not cover the request after it
    '不用问我直接删除旧日志，直接回复我结果', "Don't ask me just delete the old logs, reply here", 'Explain Node.js in chat, no files. Run the tests.',
    'Do not finish without running the tests, reply here', '不得不删除旧日志，删完在对话里回复好了',
    // the subject of an explanation, or a how-to, ends where the next request starts
    '在对话里解释 Node.js 是什么、帮我建一个项目', '在对话里解释 Node.js 是什么顺便帮我建一个项目', '在对话里解释 Node.js 是什么，初始化一个项目',
    'Explain in chat what Node.js is or write a script for me', '告诉我怎么建文件夹顺便建一个', '不管什么格式都导出一份，直接回复我',
    // a description before 的
    '写一份报告存到桌面再给我详细的说明，直接回复我',
    // what an “about” clause stands before
    '写一份关于团建的 PPT，直接回复我', 'Write a poem about spring as a PDF, reply here', 'Reply here with a PDF of the summary',
    // an explanation next to a result, a fact about this machine, a saved copy or a document
    '告诉我 pwd 的结果和意思', '告诉我 src 里 ls 返回什么', 'Tell me what ls prints in Downloads', '告诉我当前分支叫什么和它的作用',
    '在对话里解释一下光合作用再存起来', '告诉我桌面上那份报告里的建议',
    // an opening that is not background, and a task in quotes
    '现在初始化项目，直接回复我', 'For my project set up ESLint, reply here', '在对话里完成「新建一个文件」',
  ])('checks what other left-out text stands next to: %s', (goal) => expect(verdicts(goal)).toEqual([false, false]));

  it.each([
    '不要废话，直接告诉我答案：地球有多大', 'Do not use jargon, just explain recursion in chat', '告诉我怎么下载、安装 Node.js', '告诉我怎么先导出再导入数据',
    '在对话里说说导入、导出的区别', '推荐三本关于设计、开发的书，直接回复我', '写一段话感谢同事帮我搬家，直接回复我', '在对话里帮我出一道数学题',
    'Tell me whether to fix or replace my laptop, reply here', 'Give me three ideas and rank them, reply here', '告诉我 JavaScript 里 parseInt 返回什么',
    '告诉我当前目录和工作目录有什么区别', '今天是我妈生日，写一句祝福，直接回复我', '在对话里帮我完成「春眠不觉晓」的下一句',
  ])('does not take the rest of one request for a second one: %s', (goal) => expect(verdicts(goal)).toEqual([true, true]));

  // Naming the chat says where to talk, not that the work fits in a reply.
  it.each([
    '在对话里帮我创建一个项目', '在当前对话里帮我初始化一个项目', '在当前对话里帮我切换到 dev 分支', '在对话里帮我格式化代码', 'Initialize a project for me in this chat',
    '在对话里解释 Node.js 是什么，归置一下旧日志', 'Explain Node.js in chat and scaffold a project', 'Explain in chat how Node.js works, then create a project for me',
    '在当前对话里初始化一个项目', '帮我初始化一个项目直接回复我', '在对话里给我初始化一个项目', '能不能在对话里帮我初始化一个项目？', '在对话里帮我清一下缓存', '在对话里帮我注册一个账号', '在对话里帮我把字体调大',
    '在对话里讲讲 Vue，顺带帮我起一个项目', 'Switch to the dev branch in this chat', 'Can you initialize a project for me in this chat?', 'Explain Docker in chat and spin up a container',
    'Reply here after you initialize a project',
  ])('looks past the chat phrase at what is asked for: %s', (goal) => expect(verdicts(goal)).toEqual([false, false]));

  it.each([
    '在对话里帮我起一个名字', '在对话里帮我想三个点子', '在对话里推荐三本书，再说说为什么推荐', '在这里给我三个团建点子，不要文件', 'give me three team-building ideas here, no files',
    '请只在当前对话回复「U.S.A.」', '请只在当前对话回复「是/否」', '在对话里帮我给这几个词排序：苹果、香蕉、橙子', '在对话里帮我理一理思路', '在对话里帮我造个句子', '在对话里夸我一句',
    '在对话里跟我玩词语接龙', '能不能在对话里帮我想三个点子？', '在对话里说说项目经理做什么', '在对话里写一封信感谢酒店的服务', 'In this chat, quiz me on world capitals',
    'Solve this for me in chat: 2x + 3 = 7', 'Create a short poem for me in this chat', 'Suggest a name for my project in chat', 'Explain Git in chat and give me an example',
    'Explain in chat what happens after you create a branch in Git',
  ])('leaves what fits in a reply to the reply: %s', (goal) => expect(verdicts(goal)).toEqual([true, true]));

  it.each([
    ['Explain in chat what a .gitignore file is for, and scaffold one', false], ['在对话里解释 .gitignore 是什么，顺手初始化一个', false], ['归置一下旧日志', false], ['帮我初始化一个项目', false],
    ['回复里讲清楚 .gitignore 的作用', true], ['The reply explains what a .gitignore file is for', true], ['回复不超过 100 字，举了一个例子', true],
  ])('holds a custom condition to the same rules: %s -> %s', (acceptance, replyOnly) => {
    const goal = '在对话里解释什么是递归';
    expect([acceptance, ...[zh, en].map((language) => buildGoalContractReview({ goal, acceptance }, language))].map((condition) => isReplyOnlyGoal(goal, condition)))
      .toEqual([replyOnly, replyOnly, replyOnly]);
  });

  it.each([
    '翻译成英文：早上好，告诉我 pwd，直接回复我', 'Translate into French: good morning, tell me what uname -a prints, reply here',
  ])('checks the material for a command to report on: %s', (goal) => expect(verdicts(goal)).toEqual([false, false]));

  // Almost any verb can be answered in a chat, so an unknown one is no reason to bounce.
  it.each([
    '在对话里帮我分析远程办公的利弊，不需要文件', '在对话里分析一下利弊', '在当前对话里帮我规划周末，无需创建文件或运行终端', '在对话里帮我规划一下周末', '在对话里帮我规划三天的成都旅行，不需要文件', '在对话里教我三句日语，不要创建文件', '在对话里帮我头脑风暴五个店名',
    '在对话里帮我分类：苹果、白菜、香蕉', '在对话里帮我排个优先级：洗衣、做饭、买菜', '在对话里帮我预测一下明年的流行色', 'Plan my weekend in this chat, no files needed',
    'Tell me a story in chat where two kids build a robot and visit a castle', 'Analyze the pros and cons of remote work in this chat, no files',
    '帮我分析远程办公的利弊，直接回复我', '在对话里帮我区分“的地得”', '在这里帮我想几个网名', '润色：麻烦你明天把报告发给我', '在对话里比较 echo 的输出和 printf 的输出', '在对话里帮我分析一下跳槽的风险', '在当前对话里评估一下这个创业想法：给宠物做体检',
    '在对话里帮我安排一下明天的学习顺序', '在对话里教我怎么系领带，不要文件', '在对话里教我做番茄炒蛋', '在对话里把这些水果按甜度排一排：西瓜、柠檬、葡萄', '在对话里给这五部电影打个分，不需要文件', '在对话里预测一下世界杯冠军', '在对话里安慰安慰我，今天面试没过',
    '在对话里开导我一下', '在对话里帮我想想怎么跟室友沟通', '在对话里帮我拿个主意：买车还是租车', '在对话里陪我练一段英文面试，不要创建文件', '在对话里帮我把这段话缩短一半：我们今天开了很久的会', '在对话里帮我准备三个面试问题', '在对话里跟我辩论一下远程办公好不好',
    '在对话里帮我制定减肥计划，无需文件', '在对话里帮我破冰，来个小游戏', '在对话里点评一下我的诗：月亮很圆', '在对话里帮我权衡两份工作', '在对话里帮我看看这个标题吸不吸引人：一周学会做饭', '在对话里帮我梳理一下红楼梦的人物关系', '在对话里帮我回一句客气话',
    '在对话里帮我算算每月该存多少钱', '在对话里当一回导游，带我逛逛故宫', '帮我规划一下国庆假期，直接回复我', '教我两个魔术，直接回复我', '给我打打气，直接回复我', '帮我预测一下明天的心情，在这里告诉我',
    'Teach me five Italian phrases in this chat', 'Rank these fruits by sweetness in chat: lemon, grape, melon',
    'Help me prepare for a job interview in this chat, no files', 'Predict who will win the World Cup in this chat',
    'Comfort me in this chat, I failed my exam', 'In this chat, plan a three-day trip to Rome',
    'In this chat, sort these words by length: cat, giraffe, ox', 'In this chat, walk me through tying a tie',
    'Weigh the pros and cons of buying a car in this chat', 'In this chat, act as my French tutor',
    'Settle a debate for me in this chat: is a hotdog a sandwich', 'In this chat, cheer me on before my marathon',
    'Play twenty questions with me in this chat', 'Pretend to be a pirate and greet me in this chat',
    'Analyze the mood of this sentence in chat: the rain never stopped', '在对话里帮我取舍一下这两个方案', '在对话里帮我分析一下孩子为什么不爱吃饭', '在对话里教我一个冷笑话的讲法', '在对话里帮我写三条朋友圈',
    '在对话里帮我想个理由推掉聚会', '在当前对话里帮我计划一下搬家，不需要文件', '在对话里把这几个城市按人口排序：北京、成都、厦门', '在对话里帮我设计一个自我介绍', '在对话里帮我复盘一下今天的会议', '在对话里用唐诗的风格夸我',
    '在对话里帮我猜个谜语：千条线，万条线，落到水里看不见', '在对话里哄我睡觉', '在对话里帮我列一下出国要带什么', '在对话里劝我早点睡', '在对话里给我出个脑筋急转弯', '在对话里帮我分析星座，不要创建文件', '在对话里扮演面试官考考我', '在对话里帮我把心情写成一句诗',
    '帮我比较一下跑步和游泳，直接回复我', '鼓励鼓励我，在这里回复', 'In this chat, teach my kid to count to ten', 'Role-play a job interview with me in this chat',
    'Sort these tasks by urgency in chat: laundry, taxes, groceries', 'In this chat, help me calm down before a flight',
    'Plan a birthday party for my mom in this chat, no files', 'Guess my zodiac sign in this chat',
    'In this chat, critique my opening line: hello there', 'Predict next year\'s fashion trends in this chat',
    'Congratulate me on my new job in this chat', 'In this chat, draft a polite refusal', 'Rank three budget phones for me in this chat',
    'Tell me in chat how to comfort a sad friend',
  ])('lets an everyday chat goal finish on the reply: %s', (goal) => expect(verdicts(goal)).toEqual([true, true]));

  it.each([
    '在对话里帮我初始化「demo」', '在对话里初始化「demo」', '在对话里帮我搭个「demo」', 'Initialize “demo” in this chat', '在当前对话里帮我装一下依赖', 'Lint the code in this chat',
    'Bump the version in this chat', 'Squash my last two commits in this chat', '在对话里解释 package.json 是什么，并告诉我本地这份声明了哪些依赖',
    'Explain in chat what package.json is, and tell me which dependencies the local one declares', '在对话里帮我创建「demo」', 'Create “demo” in this chat',
    '在对话里解释 Node.js 是什么，归置旧日志', 'Explain Node.js in chat and tidy the logs', '给我存档一份周报，直接回复我', '把说明存档一下，直接回复我', '在对话里给我周报，要能下载', '在对话里帮我把旧项目挪到新仓库',
    '在对话里帮我升级依赖', '在对话里帮我跑通这个项目', '在对话里帮我切到 main 分支', '在对话里帮我重置数据库', '在对话里帮我搭一个「blog」', '在对话里帮我装个 Redis', '在对话里帮我连一下服务器', '在对话里帮我理一理下载文件夹',
    '在对话里解释什么是容器，顺便拉起一个容器', '在对话里讲讲缓存，然后清掉缓存', '在对话里帮我还原一下首页', 'Reset the database in this chat', 'Prune my branches in this chat',
    'In this chat, spin up “staging”', 'In this chat, wipe the cache', 'Rename my folders in this chat',
    'Explain Redis in chat, then flush the cache', 'In this chat, get the server back up', 'Tell me about Docker in chat and restart the container',
    '在对话里帮我把日志打个包', '在对话里帮我装 Docker', '在对话里帮我新拉一个分支', '在对话里帮我把字体换了', '在对话里帮我跑一下项目', '在对话里解释依赖是什么，再把依赖装好', '在当前对话里搭个「shop」', '在对话里帮我约个理发',
    '在对话里帮我瘦身一下代码仓库', '在对话里帮我加固一下服务器', 'Tidy up my downloads folder in this chat', 'Undo my last commit in this chat',
    'In this chat, scaffold “shop”', 'In this chat, migrate the database', 'Explain Git in chat and delete my branch',
  ])('wants evidence for work on something on the computer: %s', (goal) => expect(verdicts(goal)).toEqual([false, false]));

  it('answers quickly however often a number word is repeated', () => {
    const startedAt = performance.now();
    verdicts(`在对话里解释 package.json 是什么，${'两三'.repeat(26)}呀`);
    expect(performance.now() - startedAt).toBeLessThan(2_000);
  });

  // Whatever is explained, translated or refused first, a second request must show.
  it('wants evidence when work is joined to a request that a reply settles', () => {
    const chinese = ['在对话里解释 Node.js 是什么', '在对话里解释 package.json 是什么', '翻译成英文：早上好', '直接告诉我怎么学英语', '写一句生日祝福，直接回复我', '不要文件，在对话里讲个笑话']
      .flatMap((first) => ['、', '也', '顺便', '或者', '再', '并', '，', '，然后', '。', ''].flatMap((join) =>
        ['帮我初始化一个', '帮我建一个文件', '帮我删掉旧日志'].map((next) => `${first}${join}${next}`)));
    const english = ['Explain in chat what Node.js is', 'Explain in chat what a .gitignore file is for', 'Translate into French: good morning', 'Write a haiku about rain and reply here', 'Tell me a joke, just reply']
      .flatMap((first) => [' or ', ' and ', ', or ', ', then ', ' and then ', ' also ', ' plus ', '. ', ', '].flatMap((join) =>
        ['save it to my desktop', 'run the tests', 'set one up for me'].map((next) => `${first}${join}${next}`)));
    expect([...chinese, ...english].filter((goal) => verdicts(goal).includes(true))).toEqual([]);
  });
});
