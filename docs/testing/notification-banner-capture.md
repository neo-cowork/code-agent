# 在 macOS 通知中心截取定时任务额度失败通知

本流程供 `N-CRON-FAIL-PLAIN-FU1` 在 mini 的 Agent Neo Dev 1 上验收。

2026-12-02 在 mini 上实测打开通知中心、裁出运行前的通知，并让安装包向本机 stub 发出请求。**额度失败通知截图尚未证实**。当天安装的 `8cb3e03` 收到 429/1308 后把运行记成了「完成」，未发出本流程要截取的失败通知。

## 1. 核对 Dev 1 和系统通知权限

只用已经安装的 Dev 1。把 `SLOT1_COMMIT` 换成探针打印的 `slot1` 提交。祖先检查须返回 0。

```bash
python3 ~/work/fleet-console/mini/bin/dev-slot-commits.py
SLOT1_COMMIT='<slot1 提交>'
git merge-base --is-ancestor bd376d16db "$SLOT1_COMMIT"
printf 'merge-base exit=%s\n' "$?"
bash scripts/run-dev-slot.sh 1 --open-only --background
curl -sfS http://localhost:8181/api/health
```

启动后给服务几秒钟再查一次健康。若仍失败，只跑一次 `zsh ~/work/fleet-console/mini/bin/dev-restart.sh`，再次执行 `curl`。仍失败就保留原始输出，停止真机步骤。前往 macOS「系统设置 → 通知 → Agent Neo Dev」，确认允许通知、可显示横幅和通知中心记录，并检查专注模式是否挡住通知。截屏还需要录屏权限，实点时钟需要辅助功能权限。

## 2. 记录原设置并接入本机 stub

先记录默认服务商（`models.default`）、智谱的接口地址、启用状态、模型和是否已存密钥。配置文件检查只打印所需字段。智谱卡片的「✓ 密钥」或「已保存」用来确认钥匙串中的密钥是否存在。

```bash
node - "$HOME/.code-agent-dev/config.json" <<'JS'
const { models } = require(process.argv[2]);
const zhipu = models.providers.zhipu;
console.log(JSON.stringify({
  default: models.default,
  baseUrl: zhipu.baseUrl,
  enabled: zhipu.enabled,
  model: zhipu.model,
  keyInConfig: Boolean(zhipu.apiKey),
}));
JS
npx tsx scripts/acceptance/cron-quota-1308-stub.ts serve
```

保持 stub 的终端打开，记下启动时间和打印的 `http://127.0.0.1:<端口>`。在另一终端用 [neo-drive](neo-drive.md) 找到设置页：

```bash
node scripts/neo-drive/neo-drive.mjs browser start --dev
node scripts/neo-drive/neo-drive.mjs click 'role=button:设置' --dev
node scripts/neo-drive/neo-drive.mjs click 'role=button:/智谱 AI/' --dev
```

设置入口是「设置 → 通用模型 → 智谱 AI」。在 Dev 桌面窗口填入 stub 打印的根地址，点「保存配置」，然后把智谱要用的模型暂设为默认。保留原密钥，跳过「测试连接」，使 stub 的 `POST … -> 429` 计数只来自本次任务。`browser start --dev` 打开的是同一个安装包服务上的浏览器页面，实测该页的「保存配置」被禁用。保存要在桌面窗口完成。备用路径是经同一个 Dev 服务调用设置页用的 `settings/set`，最小更新为 `{models:{default:'zhipu',providers:{zhipu:{baseUrl:stubUrl}}}}`，保存后用配置文件核对。这次使用了备用路径。

## 3. 新建本地任务，截运行前对照，再点手动触发

从「自动化 → 新建」创建本地定时任务，标题可用「每日笔记简报 · 横幅验收」，内容可用「每天早上把工作文件夹里昨天的笔记整理成一份简短日报」。不要关联使用其他模型的来源会话。选择离当前时间足够远的运行时间。设置保存和任务创建都要晚于 stub 启动。

打开通知中心，按第 4 步裁出运行前的对照，确认没有本任务的失败通知。关闭通知中心，让 Dev 窗口失去焦点但保持运行。可在 neo-drive 的后台页面选中刚建的任务，点「手动触发」（Run now）。安装包渲染层在聚焦时可能会抑制系统通知，日志可能出现 `suppressed-focused`。

```bash
node scripts/neo-drive/neo-drive.mjs click 'role=button:自动化' --dev
node scripts/neo-drive/neo-drive.mjs click 'role=button:/^每日笔记简报 · 横幅验收/' --dev
node scripts/neo-drive/neo-drive.mjs click 'role=button:手动触发' --dev
```

按任务名查询创建时间和运行记录。把日志文件名里的日期换成该运行使用的日期，跨午夜时查相邻两天。只保留同一次运行的日志行，按 `session_id` 和时间戳对齐。

```bash
sqlite3 -readonly -json ~/.code-agent-dev/code-agent.db "
  SELECT j.id AS job_id, j.created_at, e.id, e.status, e.error,
         e.session_id, e.started_at, e.completed_at
  FROM cron_jobs j JOIN cron_executions e ON j.id=e.job_id
  WHERE j.name='每日笔记简报 · 横幅验收' ORDER BY e.started_at DESC;"
rg 'Notification dispatched to renderer|Notification delivered natively' \
  ~/.code-agent-dev/logs/code-agent-YYYY-MM-DD.log | rg -F '<本次 session_id>'
```

核对 `status=failed`、`error` 含 1308 或 429、stub 至少一次 `POST … -> 429`，以及同一时间窗的失败通知派送日志。窗口开着时预期派送给渲染层，无窗口且后台退出意图成立时可走原生派送。若记录为 `completed` 或日志为 `task_complete`，按原样记录。网页 `run` 模式会开 `CODE_AGENT_NOTIFICATION_DRY_RUN=1` 并选 legacy 引擎，只用于独立诊断。

## 4. 在前台打开通知中心并截图

在运行前对照和运行后取证时使用系统桌面。横幅约 5 秒就会消失，通知中心会保留已经投递的通知。等派送后再把 Dev 带回前台，并用槽 1 的 Computer Use 实点菜单栏时钟。任务 ID 和归一化错误都相同的失败在 `failureNoticeGate` 的一小时冷却内只发一次。

```bash
bash scripts/run-dev-slot.sh 1 --open-only
# mini 示例坐标。先按当前分辨率确认时钟中心再点击。
CU_APP='/Applications/Agent Neo Dev.app/Contents/Resources/scripts/Agent Neo Computer Use Dev.app'
CU_DRIVER="$CU_APP/Contents/MacOS/cua-driver"
OUT="$HOME/work/out/N-CRON-FAIL-PLAIN-FU1-PREP-FU1"
mkdir -p "$OUT"
CU_SOCKET="$OUT/cua.sock"
open -n -g -a "$CU_APP" --args serve --socket "$CU_SOCKET" --no-overlay
# 待 socket 出现后执行。已起自己的驱动时可以复用它。
"$CU_DRIVER" call --socket "$CU_SOCKET" click '{"scope":"desktop","x":1835,"y":12}'
# 待面板展开。把区域换成当前卡片边界，前后两张分别用不同文件名。
RECT='<x,y,w,h>'
~/bin/as-node.sh /usr/sbin/screencapture -x -R"$RECT" "$OUT/cron-quota-banner.png"
```

本次 `as-node.sh` 的录屏步骤尚未证实。脚本固定引用的 Node 已移除，改用本机当前 Node 的临时副本仍返回 `could not create image from rect`。同槽 Computer Use 的屏幕读取已实测可用。可用下面的命令取原始屏幕，再按卡片实际边界裁切。原图留在私有临时位置，裁完即移除。

```bash
umask 077
"$CU_DRIVER" call --socket "$CU_SOCKET" get_desktop_state \
  "{\"screenshot_out_file\":\"$OUT/desktop-temporary.png\"}"
# 填入从屏幕左上角量出的像素。sips 的顺序是高、宽，以及 y、x。
sips -c "$HEIGHT" "$WIDTH" --cropOffset "$Y" "$X" "$OUT/desktop-temporary.png" \
  --out "$OUT/cron-quota-banner.png"
rm "$OUT/desktop-temporary.png"
```

打开裁后的 PNG 检查。画面只保留 Agent Neo Dev 对应卡片，避开邮件、Telegram、其他通知、桌面内容和密钥。逐字抄下标题和正文。中文额度正文预期为「模型额度/余额用完了。恢复时间以服务商为准」，限流正文为「服务商暂时限流，下次运行会自动再试」。记录实际属于哪一种，若有原始 JSON、英文内部状态、工具名、命令或内部路径就记为缺陷。通过检查的运行后截图放到本页旁的 `notification-banner-capture/cron-quota-banner.png` 并链接到本页。运行前的对照放在证据输出目录。

## 5. 恢复槽位并留存证据

在原设置入口恢复接口地址、启用状态、模型和默认模型，再重跑第 2 步的只读命令，并核对卡片的密钥存在状态与开始时相同。在「自动化」里删除本次任务并确认，保留删除前的数据库与日志证据。到启动 stub 的终端按 Ctrl-C。停止自己启动的驱动和浏览器。

```bash
sqlite3 -readonly ~/.code-agent-dev/code-agent.db \
  "SELECT count(*) FROM cron_jobs WHERE name='每日笔记简报 · 横幅验收';"
pgrep -fl cron-quota-1308-stub
node scripts/neo-drive/neo-drive.mjs browser stop
```

测试任务计数应为 0，stub 的 `pgrep` 应为空。证据中记录前后设置、两张图、对应的任务和运行 ID，以及没有达到的步骤。运行后图缺失时保留真实对照和日志，标为尚未证实。
