# neo-drive：按元素操作、按状态等待地驱动 Agent Neo

`scripts/neo-drive/neo-drive.mjs` 是一个测试工具，用来替代「按截图坐标点 → 固定 sleep → 截图 → 看图判断」的验收方式。
它按元素去点（文字、`data-testid`、角色），等待都看状态（运行结束、出现需要用户处理的卡片、日志行、库里的行），
截图只在要给人看的时候才截。本机和 mini 用同一份脚本。

## 原理

- Dev 包的窗口加载的就是 `http://localhost:<8180+槽号>/`。本机直接打开这个地址的页面，会拿到页面本来就注入的本机 token（`src/web/routes/static.ts`）。
  所以无头 Chromium 打开同一个地址，用的就是同一份 renderer 包、同一个后端：EventKit 和 TCC 都算在 Dev 包进程头上。
  这条路不读钥匙串或 secure-storage，也不改 Dev 库和 config。
- 浏览器常驻：`browser start` 在后台起一个无头 Chromium（优先用 Playwright 缓存里的 headless shell，不碰日常用的 Chrome），之后每条命令通过 CDP 连上同一个页面。
  命令结束时页面不会关掉，所以在跑的 run 不会因为客户端关页被判成 interrupted。同一时刻只允许一个实例；30 分钟没有命令就自动退出（`--idle-exit-min` 可以改）。
- 辅助功能树只用在网页层够不到的地方，比如系统授权框（`UserNotificationCenter` 进程，按按钮名点）。WKWebView 的 AX 树按元素查询要整棵遍历，很慢，所以应用内的元素首选页面命令；`ax-click --deep` 留着兜底。

## 常用

```bash
# 无头：隔离数据目录 + dogfood 账号（复用 verify-slotless）
node scripts/neo-drive/neo-drive.mjs browser start --slotless            # 已构建过可加 --reuse-dist
node scripts/neo-drive/neo-drive.mjs new-session
node scripts/neo-drive/neo-drive.mjs select-model "MiMo v2.6 Flash"    # 在输入框底部的模型选择器里搜索并选中
node scripts/neo-drive/neo-drive.mjs send "写一段 300 字的介绍"
node scripts/neo-drive/neo-drive.mjs wait-idle --expect idle
node scripts/neo-drive/neo-drive.mjs assert-visible testid=turn-reply-actions
node scripts/neo-drive/neo-drive.mjs shot after
node scripts/neo-drive/neo-drive.mjs browser stop                         # 同时停掉隔离服务

# 场景一次跑完（自动起停浏览器），输出每步耗时 JSON
node scripts/neo-drive/neo-drive.mjs run scripts/neo-drive/scenarios/c-long-session-scroll-send.json --slotless

# 真机：驱动已安装的 Agent Neo Dev（槽 1；--dev=2 选槽 2）
node scripts/neo-drive/neo-drive.mjs preflight "DeepSeek V4.1 Flash" --dev   # 先确认 Dev 包有能用的模型，失败会打出运行失败卡原文
node scripts/neo-drive/neo-drive.mjs run scripts/neo-drive/scenarios/a-calendar-grant.json --dev
node scripts/neo-drive/neo-drive.mjs quit --slot 1        # 只按信号退出（先 TERM，15 秒后 KILL），不用 osascript quit
node scripts/neo-drive/neo-drive.mjs install <worktree>   # 先 quit，再跑 <worktree>/scripts/tauri-install-dev.sh
node scripts/neo-drive/neo-drive.mjs launch
node scripts/neo-drive/neo-drive.mjs reset-tcc Calendar
node scripts/neo-drive/neo-drive.mjs ax-click "Allow Full Access" --process UserNotificationCenter
```

目标的写法：纯文本表示按可见文字找；`testid=<data-testid>`；`role=<角色>:<名称>`（名称精确匹配，比如 `role=button:允许访问日历`；按钮名带快捷键提示时用正则，比如审批卡的 `role=button:/^允许一次/`）；`css=<选择器>`。
同名的元素有多个时，取最后一个可见的，因为聊天里最新的卡片总在最后。

## 真机前置检查和 select-model 的副作用

- 跑真机场景前，先 `preflight [模型名] --dev`。它做的事：新会话 → 切到这个模型 → 发「你好」→ 正常回完才算通过；失败时把运行失败卡原文打出来（比如「这个模型用不了：账号没通过授权」）。
  场景里 `"model"` 写的必须是选择器里真能选、发「你好」能回的那个模型。Dev 包的模型环境不对时，场景会在 wait-idle 判失败，这不是工具的问题。
- `select-model` 按显示名或模型 id **精确**匹配；同名模型挂在多个服务商下时（比如 TokenRhythm 和小米都有 `mimo-v2.5-pro`）直接报错并列出候选，要写成 `服务商/模型名`（如 `TokenRhythm/mimo-v2.5-pro`），不会静默点第一个。
- 真机前置：**会话里选的模型能用，不等于能发出去**。发送前的检查只看全局默认模型（设置 › 通用模型 › 任务主模型），默认模型没有密钥时按回车会弹「当前主任务模型未配置 API Key」并跳到设置页。所以 Dev 包里要有一个有密钥的全局默认模型。
- `select-model` 改的是**当前会话的模型（session override），会持久保存**。所以只在场景或 preflight 自己新建的会话里用，不要对已有会话执行 `open-session` 之后再 `select-model`。
- `open-session`（场景里写 `"session"` 或 `"id"`）点完之后，会断言目标会话真的变成了当前会话（侧栏 `aria-current`），没切过去就判失败。侧栏里找不到这条会话也判失败。
  场景步骤里写了不认识的字段名会直接报错，不会被静默忽略。

## 等待和断言

| 命令 | 什么时候算过 |
|---|---|
| `send` | 这条用户消息真的出现在消息列表里，**并且**见过运行中（不等 run 结束）。输入框清空不算：发送被拦、页面被切到设置页时输入框也会没。输入框消失 1 秒还没见到消息就直接判失败，error 里带页面上新出现的提示条原文（比如「当前主任务模型未配置 API Key…」） |
| `wait-idle` | 出现**新的**、还在等人处理的卡片（审批卡、环境代修卡、停车审批卡，卡里要有可点的按钮）时返回 `needs-user`；见过运行中、而且停止按钮连续 800ms 没再出现时返回 `idle`。前面紧跟着一条确认过的 `send` 时，回得太快没采到运行中也算 idle；否则一直没见到运行中就判失败（never-ran），不当 idle。`--grace` 是允许多久都还没开始跑，比如授权之后自动续做的那段空档，给了 grace 才允许没跑过也收成 idle |
| `wait-idle`（失败） | 出现**新的**运行失败卡（「这个模型用不了…」之类）或限流行，直接判失败，error 里带卡片文字；不会当成 idle |
| `wait-text` | 页面上出现这段文字 |
| `assert-visible` | 元素整个落在视口和它的滚动容器里面，而且上、中、下三个点最上层命中的都是它自己（被输入框或浮层盖住就算不过，并报出盖住它的是谁） |
| `assert-bottom` | 消息列表离底部不超过 4px，在 `--within` 毫秒内达到就算过 |
| `wait-log` | 从上一次 `send` 时的日志位置往后，出现匹配这个正则的行（读的是 `<数据目录>/logs/*.log`） |
| `wait-db` | `sqlite3 -readonly` 查到了结果（加 `"empty": true` 就是等它变成没有结果） |

所有等待都是条件轮询加超时（默认 120 秒，`--timeout` 或步骤里的 `timeout` 可以改），不写固定 sleep。

## 场景文件

```json
{ "name": "…", "steps": [ { "do": "send", "text": "neo-drive 测试 ${ts}" }, { "do": "wait-idle", "expect": "idle" } ] }
```

顶层 `"model": "<模型名>"` 表示每次 `new-session` 之后自动切到这个模型。新会话的默认模型可能是没配钥匙的服务商，所以真机场景都写上这个字段。
`${ts}` 会被替换成这次运行的时间戳。文字目标可以写成 `/正则/`，比如 `/已允许 Neo (访问|控制)/` 可以同时兼容新旧文案。
真机场景要改 TCC 的，写成 `quit → reset-tcc → launch → reload` 开头：应用运行时 reset 不生效；重启后后端换了进程，页面要 `reload` 才能连上新服务。任意一步失败后，后面只跑标了 `"always": true` 的清理步，整个场景判失败。
`click` 加 `"ifVisible": true` 表示在 timeout 之内没出现就跳过。三个基准场景放在 `scripts/neo-drive/scenarios/`。

## 在 mini 上跑

mini 上的主检出 `~/work/code-agent` 不一定是当前的 main，要先开一棵独立的树：

```bash
ssh neo-worker 'cd ~/work/code-agent && git fetch -q origin && git worktree add --detach ~/work/wt/NEO-DRIVE origin/main \
  && bash scripts/worktree-bootstrap.sh ~/work/wt/NEO-DRIVE'
ssh neo-worker 'cd ~/work/wt/NEO-DRIVE && node scripts/neo-drive/neo-drive.mjs run scripts/neo-drive/scenarios/c-long-session-scroll-send.json --slotless'
```

- 无头模式（`--slotless`，或者 `--url` 指向本机服务）：通过 ssh 直接就能用，不需要图形会话。

场景 c 在 mini 上无头实测耗时（2026-11-17，模型 `custom-tokenrhythm/deepseek-flash`，`ok: true`，一次跑通）：

| 步骤 | 耗时 | 结果 |
|------|------|------|
| bootstrap | n/a（工作树已由派单预先引导好，`node_modules` 在位；再跑会因「目标与源同一路径」被脚本拒绝） | 未计时 |
| 整个场景（`totalMs`） | 72315 ms（约 72 秒） | 通过 |
| `new-session` | 193 ms | 通过 |
| `send`（长文请求） | 516 ms | 通过 |
| `wait-idle` | 66007 ms | 通过 |
| `scroll-up` | 112 ms | 通过 |
| `send`（追问） | 286 ms | 通过 |
| `assert-bottom` | 1 ms | 通过 |
| `wait-idle` | 5092 ms | 通过 |
| `assert-bottom` | 1 ms | 通过 |
| `assert-visible` | 22 ms | 通过 |
| `shot` | 85 ms | 通过 |
| cleanup（`browser stop`） | 不到 1 秒（`--slotless` 的 run 结束时已自行停掉服务，`browser stop` 回「没有常驻浏览器」） | 通过 |

命令总墙钟约 92 秒（含服务启动、渲染层构建和自检，约 20 秒）；耗时主要在第一次 `wait-idle`（模型写长文），随模型响应速度波动。
- 真机模式里，`--dev` 的页面驱动、`quit/launch/install/reset-tcc`、`wait-log/wait-db` 在 ssh 下都能用，前提是 Dev 包已经在 mini 的图形会话里运行。
- `ax-click` 在 ssh 下直接能用（2026-11-22 实测）：mini 的系统授权库里「辅助功能」给了 `/usr/libexec/sshd-keygen-wrapper`，ssh 起的进程借它点得到系统授权框。实测是场景 a 里的日历授权框（`UserNotificationCenter` 的 `Allow Full Access`），点完授权框消失、任务接着读出了日程。mini 系统语言是英文，按钮名要写英文。
- `shot-window` 在 ssh 下直接跑会报「screencapture 失败」：ssh 进程没有屏幕录制授权。要借 mini 上的 `~/bin/as-node.sh`（它用 launchd 让已授权屏幕录制的 Homebrew node 当责任进程）：

```bash
ssh neo-worker 'LANG=en_US.UTF-8 ~/bin/as-node.sh /bin/zsh -c "export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin; cd ~/work/wt/NEO-DRIVE && node scripts/neo-drive/neo-drive.mjs shot-window 名字 --dir ~/work/tmp/nd"'
```

  2026-11-22 实测截到的是 Dev 包原生窗口（1200×800，内容与窗口当时显示的会话一致）。坑：`as-node.sh` 起的进程 PATH 很短，不补 PATH 会报 `spawnSync node ENOENT`；截到的是原生窗口，和 `shot`（截 neo-drive 自己那个页面）不是同一个画面，两边打开的会话可以不同。

需要截 macOS 通知中心里的 Agent Neo Dev 系统通知时，按[通知中心截图流程](notification-banner-capture/README.md)使用槽内 Computer Use。

场景 a、b 在 mini 的 Dev 包上实测耗时（2026-11-22，Dev 包 0.33.0，模型 `小米 MiMo/MiMo v2.6 Flash`，经 ssh 跑 `run … --dev`，均 `ok: true`）。两个场景都是先按当前产品流程改过才跑通的，改完后 a 一次跑通；b 的场景文件边跑边改了几版（等待写错、收尾断言收紧），表里是定稿那一版的一次整场结果：

场景 a（重置日历授权 → 问日程 → 批准 → 点系统授权框 → 续做出结果）：

| 步骤 | 耗时 | 结果 |
|------|------|------|
| 整个场景（`totalMs`） | 26498 ms（约 26 秒） | 通过 |
| `quit` | 215 ms | 通过 |
| `reset-tcc`（Calendar） | 26 ms | 通过 |
| `launch` | 3271 ms | 通过 |
| `reload` | 6014 ms | 通过 |
| `new-session` | 90 ms | 通过 |
| `select-model` | 472 ms | 通过 |
| `send` | 302 ms | 通过 |
| `wait-idle`（等到审批卡） | 10436 ms | 通过 |
| `click`（允许一次） | 32 ms | 通过 |
| `ax-click`（Allow Full Access） | 633 ms | 通过 |
| `wait-idle`（续做完） | 4949 ms | 通过 |
| `wait-log` | 1 ms | 通过 |
| `assert-visible` | 6 ms | 通过 |
| `shot` | 51 ms | 通过 |

场景 b（建 → 改 → 删测试日程，跑完清理）：

| 步骤 | 耗时 | 结果 |
|------|------|------|
| 整个场景（`totalMs`） | 80407 ms（约 80 秒） | 通过 |
| `new-session` | 271 ms | 通过 |
| `select-model` | 634 ms | 通过 |
| 建：`send` → `wait-idle` → `click`（创建）→ `wait-idle` | 243 / 12262 / 37 / 7625 ms | 通过 |
| 改：`send` → `wait-idle` →（可选的允许一次，本次没出现，等 2003 ms）→ `click`（更新）→ `wait-idle` | 207 / 9832 / 2003 / 52 / 4546 ms | 通过 |
| 删：`send` → `wait-idle` →（可选的允许一次，没出现，2004 ms）→ `click`（删除）→ `wait-idle` | 236 / 4711 / 2004 / 35 / 5335 ms | 通过 |
| `shot` | 78 ms | 通过 |
| 收尾清理（查 7 天内的测试日程并删除，等到回复「已清空」，共 9 步） | 约 30 秒 | 通过 |

耗时随模型波动很大：同一天换成 Dev 包默认的 NeoHorse 1.5 Flash 各跑一次，a 是 100874 ms（等审批卡用了 85 秒），b 是 47376 ms；b 用 MiMo 的另外两次是 105637 ms 和 155234 ms（后一次建日程前模型想了 68 秒）。看性能有没有退化只比 `click`、`ax-click`、`launch`、`reload` 这些不经过模型的步骤。

这次踩到、已在本仓修掉的三处：
- 日历授权流程变了：现在是先出「允许 Neo 查看你的日程吗」审批卡（点「允许一次」），随后直接弹系统授权框；没有「允许访问日历」按钮和「已允许 Neo…」提示了。
- 写日历的确认卡按钮是「创建 / 更新 / 删除」，不是「允许一次」。模型在改或删之前有时会先查一次日历，多出一张「允许一次」卡，场景里用 `ifVisible` 的可选点击兜住。可选点击后面不要再接 `wait-idle --expect needs-user`：它只认新出现的卡，卡已经在场时会一直等到超时。
- 场景 b 收尾原来的 `wait-text 已清空` 是空断言：清理提示语里自己就有「已清空」三个字，模型没回也会通过。现在写成 `/^已清空[。.！!]?$|无需删除/`，只认单独成段的回复（模型查不到残留时常答「无需删除」，也认）。
- `select-model` 以前只认触发钮提示里的模型 id；小米 MiMo 的提示写的是显示名（`xiaomi/MiMo v2.6 Flash`），实际切成功了却等到超时。现在模型 id 和显示名都认。
