# N-BOT-HOME-ROSTER-DESIGN

## 验收①

> ① 先画图：现状五处分散（会话列表/后台任务/待过目收件箱/资料库/角色详情）→ 目标信息架构，一张图对齐后再出方案；② 依据种类点名（不许拍脑袋）：Grok 设计文 x.ai/news/designing-grok-bot（名册、头像即状态、routine 进主界面、约 50 bot/群 6 个）+ 10-26 mini 实测；Duet 帮助文（一条主线程+话题频道+Tasks/Make，只有你能标完成）；OpenAI dots 单 dot 形态；Memoh/纳米Work 超级助理作对照；③ 爸 10-26 口径：用户对 Grok 多 bot 好评、对 dots 单 dot 差评——方案须补齐用户原帖证据（Reddit/X/测评，带链接），并说明 Neo 多角色入口怎么吃到这份好评；④ 三个方向的原型（可点 HTML），每个说明：新建角色、切换角色、看「谁在等我」、看某角色名下 routine 和产物各几步；⑤ 不改代码，产出方案+原型进私档，交爸选方向；⑥ 预期收益：常驻 bot 的入口从「会话列表里找」变成「找人」，是本季方向的主界面。出处：私档 docs/competitive/2026-10-26-Duet-GrokBot-借鉴清单.md 第二批（场景与打磨，爸 10-26 拍板全立）

1. docs/design/2026-12-18-bot-home-roster.md 首行结论后即五处映射图，首提交只有结论与图。
2. 「判断依据」区分官方设计、官方帮助、实测与对照。指定四份私档均可读，10-26 借鉴清单第 4、101 行及源材料实测记录 T1/T3/T4/T8，11-23 两周动向与借鉴清单补注第 85–91 行，12-15 月度复核第 35、41 行。未新增设备实测。
3. 「用户原帖与反例」链接 Reddit 1ylxvk3（按专长分工、主理人汇总）、1yhspji（希望分开管理，也认可单体能力）。补证晚于原判断，未把其他界面差评归因为单角色。
4. docs/prototypes/bot-home-roster/ 的 roster.html、inbox.html、studio.html。按表列顺序点击数为甲 2/1/1/1/1、乙 3/1/0/1/1、丙 2/1/1/0/0。离线 Chromium 逐份打开，切人、安排及交付、清单回复与清空、追问、隐藏恢复、新建选头像及窄屏检查。首轮恢复按钮与浏览器同名属性冲突，修复后整轮 3 份通过、0 失败、0 跳过。仅原型交互，未跑产品全量。反向变异不适用（设计文档）。
5. 依 12-18 改址指令交仓内供选，私档只读。六张施工单仅列在方案。无产品改动。
6. 推荐甲，以常驻头像直达原对话和文件。隔日找回耗时、首次点对率和误入次数为待测指标，未声称已有收益。

## Siblings

按 origin/main c33953739f 用 git grep -n 核对，以下均相对 src/renderer/components/features/，仅图与方案覆盖。
- sidebar/SidebarSessionList.tsx:59 → 主对话。
- background/BackgroundSessionPanel.tsx:253 → 近况与安排。
- cron/AutomationReviewInbox.tsx:154 → 等我处理。
- knowledge/LibraryPanel.tsx:87 → 按人看交付。
- expert/RoleDetailPage.tsx:823 → 名册与详情。
- git grep -n '^[[:space:]]*{roleId}' origin/main -- src/renderer 仅 sidebar/SidebarProjectDetail.tsx:497 独行直出，:528 候选已本地化。施工单一统一显示规则，未改实现。

## Screenshot self-check

验收①，离线原型首屏，1440×900，保存前可见断言，逐张打开检查。
- ~/work/out/N-BOT-HOME-ROSTER-DESIGN/shots/roster.png — roster 今天的进展 visible，头像近况和周会提纲，无英文、内部名、工具名、路径或标记。
- ~/work/out/N-BOT-HOME-ROSTER-DESIGN/shots/inbox.png — inbox 明天也按门店 visible，两张待答卡，无英文、内部名、工具名、路径或标记。
- ~/work/out/N-BOT-HOME-ROSTER-DESIGN/shots/studio.png — studio 本周交付 visible，四人安排与作品，无英文、内部名、工具名、路径或标记。
- 仅中文独立样稿，无英文界面、真实执行成败或产品构建变化。折叠交接、空清单与创建结果属于本页示例。UI naming defects: 无。

## 任务书缺什么、我假设了什么

- 单次执行总量未指定，草拟十二次，独立于六跳限制。无人点名时由系统内部单点，隐藏仍保留待决和未读。
- 步数以首屏点击为准，填写另计。示例不持久化，主机、角标、群聊分发与下轮读取只做设计。
- 两处证据要求并存，仓内保存本轮，队列路径追加同一份。遵循施工环境仅提交。

> Last item: `git diff --stat origin/main` shows only the Deliverable files and the evidence file (paste it).

```text
 docs/design/2026-12-18-bot-home-roster.md   |  82 +++++++++++++++++++
 docs/evidence/N-BOT-HOME-ROSTER-DESIGN.md   |  51 ++++++++++++
 docs/prototypes/bot-home-roster/inbox.html  | 123 ++++++++++++++++++++++++++++
 docs/prototypes/bot-home-roster/roster.html | 123 ++++++++++++++++++++++++++++
 docs/prototypes/bot-home-roster/studio.html | 123 ++++++++++++++++++++++++++++
 5 files changed, 502 insertions(+)
```

## Acceptance self-check
- [x] 验收① ① 先画图：docs/design/2026-12-18-bot-home-roster.md 首图、判断依据、步数表与施工单，docs/prototypes/bot-home-roster/ 三份样稿及上列截图。
DONE
