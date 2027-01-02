# ADR-100：Live Voice 实时全模态视觉流与 Gemini Live 接入

- 状态：**已接受**（2027-01-02 拍板：D1=A, D2=A, D3=A, D4=A，全按推荐）
- 单号：N-LIVE-OMNI-VISION-ADR（只定合同，不改执行代码）
- 基线：`origin/main@3553dabe`
- 相关：[docs/architecture/live-voice.md](../live-voice.md)、[ADR-053](./ADR-053-live-voice-permission-follows-session.md)、[ADR-054](./ADR-054-session-as-command-center.md)

## 决策记录（2027-01-02 拍板）

- **D1 = A（按推荐）**：屏幕共享采用混合触发——静止时每 4 秒心跳检查变化、变化超阈值最多 `0.5 FPS` 推帧，且用户开口说话（VAD 触发）立即补采 1 帧当前画面。
- **D2 = A（按推荐）**：首发支持浏览器/应用内摄像头（`getUserMedia`）+ 单窗口或整屏共享（优先走 `getDisplayMedia` 覆盖 macOS 与 Windows）。
- **D3 = A（按推荐）**：同步在 `realtimeVoiceProviders.ts` 与 `realtimeTransport.ts` 新增 `gemini-live` 内置 profile。
- **D4 = A（按推荐）**：已知单价的 provider 将图像帧估算纳入既有语音预算提醒/自动挂断；未知价格的 provider 显式显示“已发送 N 帧（未估价）”，绝不显示伪金额。

## 背景与现状锚点

Neo 的实时语音通话链路在音频工程上已经非常成熟（原生 S2S Omni、`qwen3.5-omni-*-realtime` + `gpt-realtime-2.1`、macOS 原生 AEC、barge-in 打断、声纹识别与播放同步字幕），但在实时多模态感知上仍是“盲人通话”，落后当前市场（Gemini Live / ChatGPT Voice + Vision 边看屏/看摄像头边聊）整整 1 个代际：

| # | 现状事实 | 源码出处 |
|---|---|---|
| 1 | `realtimeTransport.ts` 仅推送 PCM16 音频帧（`input_audio_buffer.append`），无任何图像/视频帧流通道 | `src/host/services/voice/realtimeTransport.ts:1001` |
| 2 | `capture_screen_context` 工具仅支持 macOS 单次 `screencapture`，且提示词明文告知语音模型**「截图不会给你看，你看不见里面是什么」**——只把图片附给下一次后台 `delegate_task` | `src/host/services/voice/voiceTools.ts:58-67`、`src/host/services/voice/voiceScreenContext.ts:41-43,65-119` |
| 3 | 内置实时语音 provider 仅有 `dashscope-qwen-omni` 与 `openai-realtime`（及自定义 OpenAI 兼容 WS），未接入支持原生低延迟音视频双向流的 **Gemini Live API** | `src/shared/constants/realtimeVoiceProviders.ts:11-128` |
| 4 | 语音成本/预算追踪仅按音频输入/输出 Token 计量，尚未把实时视觉帧 Token 纳入预警与挂断护栏 | `docs/architecture/live-voice.md:23-35` |

## 方案对比

- **方案 A（推荐）：在 `RealtimeTransport` 抽象统一可选 `sendVideoFrame(jpegBase64)` 原语，采用「显式开启屏幕共享 / 摄像头 + 变化触发低频采样 + 隐私脱敏 + 计费透明」**
  - **显式开关（绝不静默采集）**：通话栏新增「共享屏幕」「打开摄像头」两个独立开关（默认全关），开启时显示系统/应用内常驻视觉指示灯，随时一键关闭。
  - **变化感知低频抽帧**：屏幕共享默认 `0.5 FPS`（每 2 秒最多 1 帧）且叠加像素差分阈值（画面无明显变化跳过发送），长边压缩至 `1024px` JPEG；仅在用户说话（VAD active）或刚结束说话的窗口内优先推关键帧，大幅控省 Token 费用。
  - **隐私脱敏与黑名单**：复用 `screenshotPrivacyRedactor.ts`，默认遮蔽密码框/钥匙串/配置敏感窗口；开启共享前展示明确提示。
  - **Provider 适配**：
    - `dashscope-qwen-omni`：接入其原生实时图像帧协议（`input_image_buffer.append`）；
    - `gemini-live`：新增内置 Gemini Live WebSocket adapter（原生双向音视频流）；
    - 不支持实时视觉帧的 provider（或纯音频模式）：退回当前“单次截屏交给后台视觉代理”的显式提示，绝不伪装语音模型能看见屏幕。
- **方案 B：持续高频（5–15 FPS）全屏推流**
  - 不采纳：画面冗余极高，Token 成本呈数量级飙升且桌面端 CPU/编码开销过大。

## Decision needed

### 1. [采集策略] 屏幕共享默认采样节奏
- 选项 A（推荐）：**混合触发**——屏幕共享开启后，静止时每 4 秒心跳检查变化、变化超阈值最多 `0.5 FPS` 推帧，且用户开口说话（VAD 触发）立即补采 1 帧当前画面（保证“指着屏幕问”零延迟同时控制成本）。
- 选项 B：固定 `1 FPS` 定时推帧（实现更简单，但静态读文档时白烧图像 Token）。

### 2. [共享粒度] 首发支持「整屏」还是「选窗口 / 摄像头」？
- 选项 A（推荐）：首发支持「浏览器/应用内摄像头（WebRTC `getUserMedia` 跨平台通用）」+「单窗口或整屏共享（Web/Tauri `getDisplayMedia` 或原生采集）」，优先走浏览器标准 `getDisplayMedia` 以一次覆盖 macOS 与 Windows，避免重复造平台专用截屏桥。
- 选项 B：仅先在 macOS 复用 `screencapture` 轮询做整屏，Windows 延后。

### 3. [Provider 范围] 是否在本单同步接入 Gemini Live API？
- 选项 A（推荐）：同步在 `realtimeVoiceProviders.ts` 与 `realtimeTransport.ts` 新增 `gemini-live` 内置 profile（与 `dashscope-qwen-omni` / `openai-realtime` 并列），让用户有原生音视频低延迟首选。
- 选项 B：先只在现有 `dashscope-qwen-omni` 上接图像帧，Gemini Live 另开单。

### 4. [成本与预算护栏] 图像帧计费展示口径
- 选项 A（推荐）：遵循 `docs/ARCHITECTURE.md` §3 铁律——已知单价的 provider 将图像帧估算纳入既有语音预算提醒/自动挂断；未知价格的 provider 显式显示“已发送 N 帧（未估价）”，绝不显示伪金额。

## 不变量与边界

1. **状态不说谎**：语音模型看不见画面时（未开共享或 provider 不支持实时视觉），instructions 必须如实告知模型“当前没有画面”，绝不编造屏幕内容。
2. **默认全关 + 可见指示**：任何新通话默认不共享屏幕也不开摄像头；共享期间必须有显著视觉状态与一键停止按钮。
3. **权限与隐私不放宽**：屏幕录制 / 摄像头系统权限被拒时走 `envAssist` 人话提示与 fail-closed；敏感窗口/密码管理器命中脱敏或暂停推帧。
4. **不在云端做真机验收结论**：本 ADR 涉及摄像头、屏幕采集、AEC 与真实实时 WebSocket 音视频流，施工单代码与协议单测可在云端完成，**真机音视频终验必须在 macOS / Windows 桌面端完成**（`AGENTS.md` §8）。

## 后续施工刀拆分（拍板后放行）

1. **`N-LIVE-VISION-S1`**：扩展 `RealtimeTransport` 与 `realtimeVoiceProviders.ts` 支持 `sendVideoFrame`（含 `dashscope-qwen-omni` 与 `gemini-live` 适配 + 预算计量 + 协议单测）。
2. **`N-LIVE-VISION-S2`**：在 `voiceCallBridge.ts` 与通话 UI 接入显式屏幕共享 / 摄像头开关、变化触发低频采样、脱敏守卫与常驻指示灯，并完成真机双端验收。
