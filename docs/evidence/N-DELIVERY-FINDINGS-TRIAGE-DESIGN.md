# 交付发现逐条处理设计证据

## 验收①

> ① 先画图：现状各核查（deliveryCritic、目标评审闸、交付物落盘核对、渲染后视觉审查）各自出结论、最后只给一个整轮印章（turnOutcomeStamp / TurnOutcomeBadge）→ 目标：统一成一条条发现，每条自动处理成已修 / 判无效（附理由）/ 要你定；② 收尾卡的文案按非程序员能看懂设计：「我修了什么」「哪几条要你定」，不出现内部检查名；③ 与 N-BOT-HOME-ROSTER-DESIGN 的「等你」清单用同一套条目语言，要你定的条目能进专家的等你清单；④ 依据点名：Devin Review 2.0（docs.devin.ai/work-with-devin/devin-review、devin.ai/blog/devin-review-2）+ 私档 docs/research/devin-1119/borrow2-quality.md；⑤ 出两个方向的可点原型（HTML）进私档，交爸选，不改代码；⑥ 预期收益：用户不用看懂技术核查也知道这份产物靠不靠谱、哪里需要自己拍板。出处：私档 docs/competitive/2026-11-19-Devin-harness与Bots-借鉴清单.md（爸 11-19 拍板全立）

1. docs/design/2026-12-18-delivery-findings-triage.md 首行结论后接图，架构决策草稿逐处定位。按 origin/main c33953739f 核对，TurnCard.tsx:392 的整轮徽章仅开发者模式可见。
2. 「收尾卡怎么说」和两版首屏只展开待答题。展开「我修了什么」「为什么没改」可见标题调整与名单反证。
3. 读取 mq/bot-home-roster-design@16113b466a 的 docs/design/2026-12-18-bot-home-roster.md:57,61。两版均答复两题后进入「调研员 · 等你看」，两条仍在，点「回到原题」看到原选择，再逐项「标为完成」清空。
4. 已打开 https://docs.devin.ai/work-with-devin/devin-review 的自动修复与重新打开说明及 https://devin.ai/blog/devin-review-2 的逐条处理说明。两份点名私档均可读，定位见设计稿「借鉴依据与施工顺序」。
5. docs/prototypes/delivery-findings-triage/list.html 与 docs/prototypes/delivery-findings-triage/page.html 分别演示并列答题和逐页预览。推荐甲，四张施工建议只列在稿末。未改产品代码。
6. 首屏明说可内部讨论、对外用前要定人数和店名。答完仍提示复核。收益属预期，稿中给出用户对照测试方法，未做真人研究。

反向变异不适用，交付为设计稿和独立原型。用 Playwright 驱动 Chrome 打开本地文件，2 条流程通过，0 失败，0 跳过，含 375 像素宽度重置检查，乙另核对人数切到 320 和店名变为甲店。未运行产品或接入真实名册。

## Siblings

用 git grep -nE 'deliveryCritic|goalReviewGate|runReviewGate|deliverableDiskCheck|artifactRenderReview|turnOutcomeStamp|TurnOutcomeBadge|webDeliverablePreviewRepair|desktopActionClaimGate' origin/main -- src 定位。
- 设计覆盖 messageProcessor 交付审查、goalCompletionGate 与 toolArtifactValidationLifecycle 两处目标评审、applyDeliverableCloseGates 串联文件和视觉核对、runFinalizer 收尾及 TurnCard 展示，详见设计稿接入表。
- webDeliverablePreviewRepair.ts:92,101 的网页预览修复和 desktopActionClaimGate.ts:69 的桌面操作声明不在本次四路范围，保留现状。
- 名册为同批设计，原型内共享答复，未改名册分支。

## Screenshot self-check

验收①。截图前检查文字可见，逐张打开原图复看。按任务限定只设计中文，英文界面不适用。独立页面不连接存储，保存失败只在设计稿定义。
- ~/work/out/N-DELIVERY-FINDINGS-TRIAGE-DESIGN/shots/list-start.png → list 客流人数用哪个数 visible。无英文、内部名、工具名、路径或裸标记。
- ~/work/out/N-DELIVERY-FINDINGS-TRIAGE-DESIGN/shots/list-detail.png → list 只有三家参加 visible。无英文、内部名、工具名、路径或裸标记。
- ~/work/out/N-DELIVERY-FINDINGS-TRIAGE-DESIGN/shots/list-answered.png → list 已记下你的选择 visible。无英文、内部名、工具名、路径或裸标记。
- ~/work/out/N-DELIVERY-FINDINGS-TRIAGE-DESIGN/shots/list-wait.png → list 已答复 · 用门店人数 visible。无英文、内部名、工具名、路径或裸标记。
- ~/work/out/N-DELIVERY-FINDINGS-TRIAGE-DESIGN/shots/list-empty.png → list 等你看的事都处理好了 visible。无英文、内部名、工具名、路径或裸标记。
- ~/work/out/N-DELIVERY-FINDINGS-TRIAGE-DESIGN/shots/page-start.png → page 客流人数用哪个数 visible。无英文、内部名、工具名、路径或裸标记。
- ~/work/out/N-DELIVERY-FINDINGS-TRIAGE-DESIGN/shots/page-detail.png → page 只有三家参加 visible。无英文、内部名、工具名、路径或裸标记。
- ~/work/out/N-DELIVERY-FINDINGS-TRIAGE-DESIGN/shots/page-answered.png → page 已记下你的选择 visible。无英文、内部名、工具名、路径或裸标记。
- ~/work/out/N-DELIVERY-FINDINGS-TRIAGE-DESIGN/shots/page-wait.png → page 已答复 · 用门店人数 visible。无英文、内部名、工具名、路径或裸标记。
- ~/work/out/N-DELIVERY-FINDINGS-TRIAGE-DESIGN/shots/page-empty.png → page 等你看的事都处理好了 visible。无英文、内部名、工具名、路径或裸标记。

## 任务书缺什么、我假设了什么

- 原验收写进私档，按 12 月 18 日调度更正只入本仓，私档只读。证据按两处指定路径各留一份，队列文件追加。
- 名册未在基线提供，按同批分支的「等你看」对齐。用虚构简报演示，两个文件各自保存页内状态，刷新重置。
- 未指定缺证时如何归类，保留处理中与未核对提示，不凭空判已修或无效。

> Last item: `git diff --stat origin/main` shows only the Deliverable files and the evidence file (paste it).

```text
 docs/design/2026-12-18-delivery-findings-triage.md | 64 +++++++++++++++
 docs/evidence/N-DELIVERY-FINDINGS-TRIAGE-DESIGN.md | 57 ++++++++++++++
 docs/prototypes/delivery-findings-triage/list.html | 76 ++++++++++++++++++
 docs/prototypes/delivery-findings-triage/page.html | 92 ++++++++++++++++++++++
 4 files changed, 289 insertions(+)
```

## Acceptance self-check

- [x] 验收① 先画图：现状各核查: docs/design/2026-12-18-delivery-findings-triage.md 开头图、收尾卡、共享卡及依据，docs/prototypes/delivery-findings-triage/list.html 和 page.html，见上方十张原图。

DONE
