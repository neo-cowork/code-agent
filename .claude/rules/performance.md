---
description: 性能与构建规范
globs: "src/**/*.ts,package.json,vite.config.*,esbuild.*"
---

# 性能规范

- **框架**: Tauri 2.x + React 19 + TypeScript
- 构建入口从 package.json 的 scripts 核对，单独验证 CLI 构建与桌面产物。
- 上下文预算看 MODEL_MAX_OUTPUT_TOKENS 和实际模型配置。改压缩先核 ADR-045、CompressionPipeline、ContextPressureController 和 CompactionService。
- 延迟、缓存、包体积和提取成本用当前实现及可比测量判断。已有基准按需复用，历史数字不作硬阈值。
