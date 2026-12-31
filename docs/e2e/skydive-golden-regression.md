# Skydive 黄金 UI/UX 回归与 macOS 打包真机验收速查手册

权威清单与脚本均位于 `scripts/skydive-golden/`：

- 黄金回归清单：`scripts/skydive-golden/golden-suite.json`（6 个历史 Skydive 失败场景 + 6 个真实可达多态叠加 × 中英双语 `zh` / `en` + 9 项 macOS 打包真机验收任务）
- 打包真机验收任务清单：`scripts/skydive-golden/packaged-acceptance-task.json`
- 一键运行器：`scripts/skydive-golden/run-skydive-golden.mjs`
- 真实 UX 指标面板生成器：`scripts/skydive-golden/ux-metrics-report.mjs`

---

## 一、本机启动「macOS 打包真机验收清单」（空闲时随时做、支持断点续跑）

### 1. 查看 9 项清单与离线自检

```bash
node scripts/skydive-golden/run-skydive-golden.mjs --mode dry-run
```

### 2. 本机交互式逐项验收（首次启动）

```bash
node scripts/skydive-golden/run-skydive-golden.mjs \
  --mode packaged-acceptance \
  --app-path "/Applications/Agent Neo.app" \
  --out ./skydive-golden-receipt.json \
  --interactive
```

### 3. 非交互单步录入或断点续跑（可分多次做完 9 项）

```bash
node scripts/skydive-golden/run-skydive-golden.mjs \
  --mode packaged-acceptance \
  --resume ./skydive-golden-receipt.json \
  --record-step pkg-01-tauri-min-window-960x640=pass \
  --evidence pkg-01-tauri-min-window-960x640=./evidence/pkg01.webm \
  --evidence pkg-01-tauri-min-window-960x640=./evidence/pkg01.png \
  --out ./skydive-golden-receipt.json
```

### 4. 发版前严格验收门（9/9 全部实测 PASS + 有效 PNG/WebM/MP4 SHA-256 证据才退出 `0`）

```bash
node scripts/skydive-golden/run-skydive-golden.mjs \
  --mode packaged-acceptance \
  --resume ./skydive-golden-receipt.json \
  --strict-pass
```

> **防假绿契约**：任何 `pass` 步骤必须满足其声明的 `requiredEvidenceTypes`（如录像 `video` + 截图 `screenshot`）且每份证据均为非空合法的 PNG / WebM / MP4 文件（记录 SHA-256，拒绝 `.txt` 等伪造后缀）；存在任意 `pending` / `skip` 时 `overallStatus` 显式为 `INCOMPLETE`（`passed: false`）；存在任意 `fail` 时 `overallStatus` 为 `FAIL` 并直接非零退出；跨 commit SHA、跨 `--app-path` / `buildVersion` 或 `.app` 二进制/`Info.plist` 指纹变更时续跑会被拒绝；所有落盘路径脱敏为相对路径或文件名，绝不写入本机绝对路径。

---

## 二、每晚 / 发版前自动化调度（`mini` / `neo-worker`）

```bash
# Headless Web E2E（强制 E2E_RECORD_VIDEO=1 + CODE_AGENT_E2E_LOCAL_AGENT_MODEL=1 + runtimeErrorSensor + geometrySensor）
# 按 specConfigs 分流 playwright.e2e.config.ts 与 playwright.geometry.config.ts，按每条 spec 校验 0 skip / 0 fail；
# 若 --locale all 包含未具备英文自动化 spec 的项，诚实标为 INCOMPLETE 并列出 unverifiedLocales（零假双语 PASS）
# 并联动 11 张校准图 VR-01..VR-15 跨家族 VLM 盲测（禁 GLM）
node scripts/skydive-golden/run-skydive-golden.mjs \
  --mode web-e2e \
  --locale zh \
  --out-dir /tmp/skydive-golden-run \
  --model gpt-5.4 \
  --author-family google \
  --strict-pass
```

---

## 三、真实 UX 指标面板（禁止假数字）

```bash
node scripts/skydive-golden/ux-metrics-report.mjs \
  --receipts-dir ./skydive-receipts \
  --defects-jsonl ./skydive-receipts/real-device-defects.jsonl \
  --out-md ./skydive-receipts/ux-metrics.md \
  --out-json ./skydive-receipts/ux-metrics.json
```

输出三项真实指标（空目录诚实报 `no data` / `N/A`）：
1. **Owner 每周真机缺陷数**：按 UTC ISO 周（`YYYY-Www`）与严重度 `P0/P1/P2/P3` 汇总；
2. **高优（P0/P1）48h 清零率**：分别给出全量 P0/P1 与已到期 P0/P1 的 48 小时内清零率，并区分 48h 内未结 vs 超 48h 违约未结；
3. **复发率**：按同 `defectFamily` / `calibrationId` 在关闭后再次出现（或 `reopened: true`）统计缺陷复发率与家族复发率。

缺陷记录 JSONL 每行字段示例：

```json
{"id":"DEF-001","owner":"alice","severity":"P0","status":"resolved","reportedAt":"2026-12-28T10:00:00Z","resolvedAt":"2026-12-29T08:00:00Z","defectFamily":"photos-tcc-auth-resume"}
```

---

## 四、9 项 macOS 打包真机验收步骤速查

| # | Step ID | 验收项 |
| --- | --- | --- |
| 1 | `pkg-01-tauri-min-window-960x640` | Tauri 原生窗口物理拖拽缩窗下限严格停在 `960×640` |
| 2 | `pkg-02-unc-policy-a-same-id-replace-retract` | `UNUserNotificationCenter` 下 Policy A `4→3→2→1→0` 同 ID 原地覆盖与归 0 撤回 |
| 3 | `pkg-03-fu1-foreground-cross-session-banner-jump` | FU1 前台停在会话 A、会话 B 触发审批弹系统横幅并点击回跳 B（对照普通完成 `suppressed-focused`） |
| 4 | `pkg-04-wkwebview-focus-residue-finder-switch` | 停在会话 B 切去 Finder（WKWebView 焦点残留）触发 1 条/4 条审批不误压并补推合并横幅 |
| 5 | `pkg-05-os-notify-settings-deeplink-recovery` | macOS 系统设置关闭/重开 Agent Neo 通知：顶部状态条「去开启」深链直达与恢复后红点/状态条自消 |
| 6 | `pkg-06-photos-tcc-auth-card-retry-resume` | Photos TCC 未授权弹原生授权卡 → 点「允许」拉起 Apple Events / 点「不允许」切系统设置 → 开权后 Retry 绕旧缓存续跑（写操作仍经人工确认） |
| 7 | `pkg-07-eventkit-calendar-write-chinese-no-uid` | EventKit 真机日历写操作（`calendar_update_event` / `calendar_delete_event`）快照补题后中文标签完整且隐 UID |
| 8 | `pkg-08-feishu-mcp-connector-approval-bilingual` | 飞书 MCP / 本地连接器外发消息审批卡双语抽检（含 `data.content` 正文可见、无内部字段泄漏） |
| 9 | `pkg-09-lid-sleep-meeting-push-and-thinking-expand` | macOS 合盖睡眠停录与 `MEETING_STATUS_CHANGED` 实时推送 + 纯思考轮真机流式结束后点击展开动画核验 |
