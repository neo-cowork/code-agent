# 在 mini 通知中心截取 Agent Neo Dev 通知

## 1. 核对 Dev 1 安装包

从仓库根目录执行。记录探针的 `slot1` 行，以安装包提交为准。确认 macOS「系统设置 → 通知 → Agent Neo Dev」允许横幅和通知中心记录。槽内 Computer Use 需要辅助功能和录屏权限。

```bash
python3 ~/work/fleet-console/mini/bin/dev-slot-commits.py
bash scripts/run-dev-slot.sh 1 --open-only --background
curl -sfS http://localhost:8181/api/health
```

## 2. 创建任务，让 Dev 失去焦点，再手动触发

这次验收中，「自动化 → 新建」的「创建自动化」按钮点击超时。通过同一 Dev 实例的 `cron/createJob` 创建本地测试任务。下面用 `browser start --dev` 返回的 `cdpPort` 连接该实例。执行前把 `CDP_PORT` 换成实际端口。任务只要求模型回复一句话。

```bash
node scripts/neo-drive/neo-drive.mjs browser start --dev
CDP_PORT='<cdpPort>'
node --input-type=module - "$CDP_PORT" <<'JS'
import { chromium } from 'playwright';

const browser = await chromium.connectOverCDP(`http://127.0.0.1:${process.argv[2]}`);
try {
  const page = browser.contexts()[0].pages()[0];
  const result = await page.evaluate(() => window.domainAPI.invoke('cron', 'createJob', {
    name: '通知截图测试',
    scheduleType: 'every',
    schedule: { type: 'every', interval: 1, unit: 'days' },
    action: {
      type: 'agent',
      agentType: 'default',
      prompt: '只回复「通知截图测试完成」。不要读写文件或调用工具。',
    },
    runsOn: 'local',
    enabled: true,
    maxRetries: 0,
  }));
  if (!result.success) throw new Error(JSON.stringify(result.error));
  console.log(JSON.stringify({ id: result.data.id, createdAt: result.data.createdAt }));
} finally {
  await browser.close();
}
JS

open -a Finder
node scripts/neo-drive/neo-drive.mjs reload --dev
node scripts/neo-drive/neo-drive.mjs click 'role=button:自动化' --dev
node scripts/neo-drive/neo-drive.mjs click 'role=button:/^通知截图测试/' --dev
osascript -l JavaScript -e 'ObjC.import("AppKit"); ObjC.unwrap($.NSWorkspace.sharedWorkspace.frontmostApplication.localizedName)'
date -u '+%Y-%m-%dT%H:%M:%SZ'
node scripts/neo-drive/neo-drive.mjs click 'role=button:手动触发' --dev
```

前台应用应显示 `Finder` 或另一款应用。让 Agent Neo Dev 保持运行并留在后台，直到系统收到通知。刷新 neo-drive 页面可让任务列表读到刚创建的任务。若需要再试，用不同的测试标题，避免截图或日志混到上一轮。

## 3. 按运行时间核对派送日志

用任务 ID 查运行 ID、`session_id` 和起止时间。将下列占位值换为实际值。日志时间是 UTC，跨午夜时查看相邻两天的文件。

```bash
sqlite3 -readonly -json ~/.code-agent-dev/code-agent.db \
  "SELECT id,status,error,started_at,completed_at,session_id FROM cron_executions WHERE job_id='<任务 ID>' ORDER BY started_at DESC;"
rg 'Notification dispatched to renderer|Notification delivered natively|Client OS notification delivery' \
  ~/.code-agent-dev/logs/code-agent-YYYY-MM-DD.log
```

记录同一时间窗中 `NotificationService` 的派送行及其 `intent`。走渲染层时，再看同一时间窗的 `Client OS notification delivery`。安装包的系统派送应有 `dispatched:true`。如果桌面只报 `suppressed-focused`，让 Dev 失去焦点后再试。多个窗口会分别回报，可能同窗出现 `suppressed-focused` 或 `mode:web`。以桌面 `dispatched:true` 和实际通知确认截图所对应的派送。

## 4. 实点菜单栏时钟，截取通知卡片

先确认屏幕尺寸和时钟中心。下面的坐标是 mini 1920 × 1080 屏幕的实测值。第一下必须是真点击，使用 `scope:desktop` 在坐标处发送鼠标事件。保持 Finder 在前台，直接打开通知中心。

```bash
CU_APP='/Applications/Agent Neo Dev.app/Contents/Resources/scripts/Agent Neo Computer Use Dev.app'
CU_DRIVER="$CU_APP/Contents/MacOS/cua-driver"
OUT=~/work/out/notification-banner-capture
umask 077
mkdir -p "$OUT"
CU_SOCKET="$OUT/cua.sock"
open -n -g -a "$CU_APP" --args serve --socket "$CU_SOCKET" --no-overlay
# 等 socket 出现后执行。确认通知中心已展开，再截取桌面。
"$CU_DRIVER" call --socket "$CU_SOCKET" click '{"scope":"desktop","x":1835,"y":12}'
"$CU_DRIVER" call --socket "$CU_SOCKET" get_desktop_state \
  "{\"screenshot_out_file\":\"$OUT/desktop-temporary.png\"}"
# 示例卡片的边界。请按当前画面调整。sips 参数顺序是高、宽、y、x。
sips -c 56 344 --cropOffset 42 1559 "$OUT/desktop-temporary.png" \
  --out "$OUT/agent-neo-dev-banner-sample.png"
```

卡片若折叠在 Neo 通知组里，展开该组后再截。横幅通常只显示数秒，已投递的通知仍可在通知中心查看。

## 5. 逐字抄录，复核隐私并清理

打开裁后的 PNG，逐字抄下标题和正文，包括标点和耗时。只留下本次 Agent Neo Dev 卡片，避开其他应用通知、账户信息、密钥和桌面内容。若裁切后仍露出凭据，重新选区域或遮盖凭据后再保存。检查通过后移除私有临时原图。完成后删除测试任务，按启动时记录的 PID 停止本次 Computer Use 进程，并执行 `node scripts/neo-drive/neo-drive.mjs browser stop`。如果改过模型设置或用了 stub，按[额度失败取证流程](../notification-banner-capture.md)恢复。

## 已知问题

mini 的 `~/bin/as-node.sh` 引用的 Node 路径已经不存在。实测通过它调用 `screencapture` 超时，退出码为 124。目前使用上面的 `cua-driver get_desktop_state` 截图。

## 状态与限制

2026-12-02，Dev 1 安装包提交为 `36c99c1`。当前包收到额度或限流响应（1308/429）后，`cron_executions` 仍写入 `status=completed`、`error=null`，只派送 `task_complete`。因此目前无法截到额度或限流失败横幅。预计由 `N-FIX-TASK-COMPLETED-STATUS-IGNORES-OUTCOME-SYSTEMIC` 修复。修复随安装包发布后，由父单 `N-CRON-FAIL-PLAIN-FU1` 的真机验收截取 `cron-quota-banner.png`。

[实拍完成通知样图](agent-neo-dev-banner-sample.png)来自上述 Dev 1 安装包。为复核 1308/429，本次还按[额度失败取证流程](../notification-banner-capture.md)把智谱临时接到了本机 stub。样图逐字抄录如下。

- 标题 `任务完成 - [定时] 通知截图测试`
- 正文 `定时任务已完成 耗时: 28 秒`
