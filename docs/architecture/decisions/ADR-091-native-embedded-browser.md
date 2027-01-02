# ADR-091：工作台内嵌原生浏览器架构（Tauri v2 Child WebView 与 `BrowserStageSurface` 抽象）

- 状态：**已接受（分阶段实施：Stage 1 抽象与自适应流已合入，Stage 2 Tauri v2 原生子 WebView 按本文契约推进）**
- 范围：Agent Neo 桌面端工作台「浏览器」面板（`BrowserAgentWindow`）
- 关联代码：
  - `src/renderer/components/workbench/BrowserStageSurface.tsx`
  - `src/renderer/components/workbench/BrowserAgentWindow.tsx`
  - `src/host/services/infra/browser/pageScreencast.ts`
  - `src/host/services/infra/browser/browserDomInspector.ts`

## 背景与问题

Browser 三期通过 CDP `Page.startScreencast` + Playwright 托管浏览器，把工作台「浏览器」面板做成了「可见、可点、可滚、可输入、视口跟随」的实时画布。但 JPEG 截帧流在重交互场景存在四类物理天花板：

1. **延迟与帧率带宽权衡**：60fps 原生滚动、文字选区、平滑动画、WebGL/Canvas 在 JPEG 编码 + IPC base64 传输下需要数百 KB/s~MB/s，弱化文本锐度并增加主进程 CPU 负担。
2. **输入法与原生表单体验**：跨进程转发 IME 组合、系统右键菜单、原生 `<select>` / 日期选择器、拖放上传文件仍需大量合成事件兜底。
3. **前端调试与设计微调**：用户在 localhost 预览自己让 Neo 生成的网页时，期望像 Devin / Codex 那样直接 60fps 交互、点选真实 DOM 元素、预览样式修改并将结构化 diff 发回对话。
4. **跨端兼容约束**：Agent Neo 同时运行在 Tauri 桌面端（macOS / Windows）、Web 模式（`src/web/webServer.ts`）以及 Linux 无头 CI/云端容器，架构必须支持同一套上层工作台 UI 无缝切换渲染后端。

## 架构决策

采用**两阶段演进 + 渲染后端解耦**策略：

### 1. Renderer 层引入 `BrowserStageSurface` 抽象（Stage 1，已落地）

在 `src/renderer/components/workbench/BrowserStageSurface.tsx` 中定义唯一画面容器接口：

```ts
export type BrowserStageBackendKind = 'screencast' | 'native-webview';

export interface NativeWebViewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
}
```

- **上层零耦合**：多标签条（`BrowserTabStrip`）、地址栏/历史工具条、设备视口切换器（Auto / 1440 / 768 / 390）、Split/Full 视图切换、元素/区域批注与聊天提交编排**全部留在 `BrowserAgentWindow` 与控制器层**，不直接依赖 `<img>` 或 Tauri 原生句柄。
- **后端可热插拔**：
  - `backend === 'screencast'`：渲染自适应 CDP JPEG 实时帧（`everyNthFrame: 1`、交互期 `minIntervalMs: 33ms` ≈ 30fps、连续静默动画自动退避至 `120ms`、高分屏 Retina 质量钳位 `[80, 88]`，同时完整保留静态页 0 帧 0 CPU 不变式）。
  - `backend === 'native-webview'`：渲染透明锚点槽位并通过 `ResizeObserver` + `window.resize` 持续上报逻辑像素矩形 `{ x, y, width, height, visible }` 给 Tauri 壳同步原生子 WebView 几何边界。

### 2. Tauri v2 Child WebView 嵌入方案（Stage 2）

在 Tauri v2 桌面运行时（macOS WKWebView / Windows WebView2），使用 Tauri v2 多 WebView 能力（`tauri::Window::add_child` + `tauri::WebviewBuilder`）将受管网页直接嵌入主窗口右侧工作台槽位：

```text
+-------------------------------------------------------------------+
| Main Tauri Window (Neo React UI Webview: label="main")            |
|  +------------------+-------------------------------------------+ |
|  | Chat Column      | Workbench Chrome (Tabs / URL / Presets)   | |
|  |                  | +---------------------------------------+ | |
|  |                  | | Child Webview ("neo-browser-<tabId>") | | |
|  |                  | |  - Native 60fps scroll / IME / GPU    | | |
|  |                  | |  - Zero Tauri IPC capability          | | |
|  |                  | +---------------------------------------+ | |
|  +------------------+-------------------------------------------+ |
+-------------------------------------------------------------------+
```

#### 2.1 Rust 壳命令契约（仅 Tauri 桌面端新增）

| Tauri Command | 参数 | 语义 |
|---|---|---|
| `workbench_webview_attach` | `{ tabId, url, bounds, profileKey }` | 若不存在则通过 `window.add_child(WebviewBuilder::new(...))` 创建子 WebView，绑定独立持久化数据目录（`data_directory` / `WKWebsiteDataStore`） |
| `workbench_webview_set_bounds` | `{ tabId, x, y, width, height, visible }` | 同步 `LogicalPosition` / `LogicalSize`；当 `visible === false`（右栏收起、切去其他工作台 tab、或主界面弹出模态确认框/菜单）时调用 `hide()`，避免原生视图遮挡 React 弹层 |
| `workbench_webview_navigate` | `{ tabId, url }` | 经 Host URL policy 校验后驱动导航 |
| `workbench_webview_detach` | `{ tabId }` | 关闭标签页或会话回收时销毁子 WebView 释放内存 |

#### 2.2 Z-Order 与弹层协调（核心红线）

原生子 WebView 始终绘制在主 HTML WebView 之上，因此必须遵守三条硬规则：

1. **遮挡即让位（Occlusion Pause）**：当出现 `ConfirmDialog`、审批弹窗、下拉溢出菜单、或进入 `annotateMode`（Pick Element / Select Area / Style Adjuster）时，Renderer 通知 `onNativeBoundsChange({ visible: false })` 临时隐藏子 WebView，并切回最近一帧冻结截图叠加交互层——确保批注框选、高亮框与审批弹窗永远在最上层且可点击。
2. **工作台收起/切 Tab 即隐藏**：`stageVisible === false` 时立即 `hide()`，切换回来时以最新 `getBoundingClientRect()` 恢复。
3. **非桌面端与无头环境自动回落**：Web 模式、Linux 无头云端容器、Playwright E2E、或 `CODE_AGENT_NATIVE_WEBVIEW=0` 时，后端自动选择 `'screencast'`，行为与 Stage 1 完全一致。

### 3. 双引擎与 Agent 自动化协同

- **Agent 驱动主路径（Playwright / CDP）**：当 Neo 执行自动化任务（多步浏览、Jev snapshot、表单填充、反爬 stealth profile）时，继续由 Host 托管 Chromium（CDP）执行，通过自适应 30fps `screencast` 呈现，保证与现有 `ManagedBrowserProviderAdapter`、租赁锁（lease）、账号态 Cookie 导入、以及 `surfaceExecution` 观测链 100% 兼容。
- **用户直操 / 本地预览原生路径（Child WebView）**：对 `http://localhost:*` / `http://127.0.0.1:*` 本地开发预览与用户主动新建的浏览标签页，优先挂载原生 Child WebView（60fps 原生渲染、零帧编码开销）；当用户触发「选元素 / 框选 / 让 Neo 接手」时，通过桥接脚本或切换至同 URL/Cookie 同步的托管会话无缝交接给 Agent。

## 安全边界（红线）

1. **零 Tauri IPC 暴露**：Child WebView 创建时**严禁**加入主应用 Tauri capability/ACL；页面内脚本不可调用任何 `__TAURI__` / `domainAPI` 命令。
2. **白名单 DOM 检视与样式预览**：元素检视（`inspectBrowserElementAtPoint`）与实时样式预览（`applyBrowserStylePreview`）均走 Host 侧固定白名单实现，**禁止**从 Renderer 透传任意 JS 字符串执行；CSS 值严格过滤 `url(` / `expression(` / `;` / `{` / `}` / `javascript:`；React Fiber 组件名检测（`__reactFiber$`）仅在 `localhost` / loopback 来源启用，不读取 props/state。
3. **同会话隔离与 URL Policy**：新建/切换/关闭标签页、导航与输入全部绑定 `conversationId` 与 `ManagedBrowserProviderAdapter` 窗口归属，外会话严格只读。

## 迁移路线与回滚

1. **Stage 1（本分支已完成）**：
   - `BrowserStageSurface` 抽象落地；
   - `pageScreencast.ts` 升级为自适应 ~30fps 活跃突发 + 空闲退避 + Retina 质量钳位；
   - 多标签条、设备视口预设、Split/Full 视图、Element/Area Picker + 实时样式预览与非阻塞滚动透传全部就位。
2. **Stage 2（后续 Tauri 桌面单）**：
   - 在 `src-tauri/` 增加 `workbench_webview_*` 原生命令（仅桌面端编译，`#[cfg(desktop)]`）；
   - 由 Feature Flag `CODE_AGENT_NATIVE_WEBVIEW=1`（默认关闭，灰度验证后开启）控制 `BrowserAgentWindow` 传入 `backend="native-webview"`；
   - 本机 macOS / Windows 实机验收 z-order、DPI 缩放、IME、以及窗口拖动同步。
3. **回滚开关**：
   - 设置 `CODE_AGENT_NATIVE_WEBVIEW=0` 即可瞬间退回 `'screencast'` 后端，上层多标签、设备预设、元素拾取与样式微调功能零影响。
