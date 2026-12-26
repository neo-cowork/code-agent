// Engine manifest summaries and recommendations shared by the host and renderer.
export const ENGINE_MANIFEST_COPY = {
  native: {
    summary: {
      zh: 'Neo 原生执行引擎，使用现有 Provider、工具、权限、Trace 与 Review。',
      en: "Neo's built-in engine. Uses your configured providers, tools, permissions, trace and review.",
    },
  },
  codex_cli: {
    summary: {
      zh: '复用本机 Codex 登录态，在受控工作区中执行并归一化事件流。',
      en: 'Uses the Codex sign-in on this computer and runs in a controlled workspace.',
    },
  },
  claude_code: {
    summary: {
      zh: '复用本机 Claude Code 登录态，以只读工具和流式事件执行。',
      en: 'Uses the Claude Code sign-in on this computer, with read-only tools and streamed events.',
    },
  },
  mimo_code: {
    summary: {
      zh: '复用本机 MiMo-Code 登录态，通过受控 JSON 事件流执行。',
      en: 'Uses the MiMo-Code sign-in on this computer through a controlled event stream.',
    },
  },
  kimi_code: {
    summary: {
      zh: '复用本机 Kimi Code 登录态，通过归一化 stream-json 执行。',
      en: 'Uses the Kimi Code sign-in on this computer through a normalized event stream.',
    },
  },
  kimi_code_acp: {
    summary: {
      zh: '以 Agent Client Protocol 驱动本机 Kimi Code：结构化事件流 + 可续接会话，工具副作用回 Neo 审批。',
      en: 'Drives Kimi Code on this computer over Agent Client Protocol: structured events, resumable sessions, and tool actions approved in Neo.',
    },
  },
  codebuddy_code: {
    summary: {
      zh: '复用本机 WorkBuddy / CodeBuddy 官方账号，以禁用工具的流式会话执行。',
      en: 'Uses your WorkBuddy / CodeBuddy account on this computer in a streamed session with tools disabled.',
    },
  },
  grok_cli: {
    summary: {
      zh: '复用本机 Grok 官方登录态，以禁用工具和联网搜索的流式会话执行。',
      en: 'Uses the Grok sign-in on this computer in a streamed session with tools and web search disabled.',
    },
  },
  dsh_cli: {
    summary: {
      zh: '把一条任务交给本机 DeepSeek Harness 的一次性 headless 会话执行，回答由 dsh 自己的凭据与模型产生。',
      en: 'Hands one task to a one-off headless DeepSeek Harness session on this computer; answers come from its own credentials and models.',
    },
  },
  qoder_work: {
    summary: {
      zh: '已检测本机 Qoder Work CLI；当前 CLI 尚未登录，执行与模型能力保持关闭。',
      en: 'Qoder Work CLI was found on this computer but is not signed in, so running and model selection stay off.',
    },
    recommendation: {
      zh: { label: '需要登录', reason: '请先在 Qoder Work CLI 完成官方登录，再验证模型目录和真实事件流。' },
      en: { label: 'Sign in required', reason: 'Sign in with Qoder Work CLI first to verify its models and live events.' },
    },
  },
  comate_zulu: {
    summary: {
      zh: '已发现本机 CLI/HTTP/SSE 能力证据；生产 Adapter 尚未开放。',
      en: 'Local CLI/HTTP/SSE support was found; it is not open for use in Neo yet.',
    },
    recommendation: {
      zh: { label: '可探测', reason: '适合后续通过通用 Manifest + Zulu codec 接入。' },
      en: { label: 'Detectable', reason: 'Planned for future integration once local support is verified.' },
    },
  },
  cursor_cli: {
    summary: {
      zh: '推荐项；尚无本仓实机协议证据，不会伪装成可执行引擎。',
      en: 'Suggestion only. Not verified on a real machine yet, so it is not offered as a runnable engine.',
    },
    recommendation: {
      zh: { label: '推荐了解', reason: '需要完成官方协议与实机验证后才能在 Neo 中选择。' },
      en: { label: 'Recommended', reason: 'Requires official protocol verification before it can be selected in Neo.' },
    },
  },
} as const;
