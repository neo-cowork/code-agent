export const bridgeAndPromptManagerZh = {
  bridgePrompts: {
    settings: "前往设置",
    required: "需要本地桥接服务",
    requiredMessage: "工具 {tool} 需要访问本地文件系统，请先安装并启动桥接服务。",
    outdated: "桥接服务版本过低",
    outdatedMessage: "当前版本 v{current}，需要 v{required} 或更高版本才能使用本地工具。请更新桥接服务。",
  },
  promptManager: {
    unlisted: { category: "其他", name: "其他提示词", description: "" },
    title: "提示词",
    description: "默认提示词、自定义覆盖和远端片段",
    customized: "已自定义",
    loading: "加载中…",
    empty: "暂无已注册的 prompt",
    choose: "选择左侧一个提示词查看",
    default: "默认",
    dirty: "·  未保存",
    active: "当前生效",
    reset: "恢复默认",
    saveLocation: "保存到 {path}，下一轮对话立即生效",
    saveLocationInline: "保存到 {path} · 下一轮对话立即生效",
  },
};

export const bridgeAndPromptManagerEn: typeof bridgeAndPromptManagerZh = {
  bridgePrompts: {
    settings: "Go to settings",
    required: "Local bridge required",
    requiredMessage: "{tool} needs access to local files. Install and start the local bridge first.",
    outdated: "Update the local bridge",
    outdatedMessage: "You have version v{current}. Update to v{required} or later to use local tools.",
  },
  promptManager: {
    unlisted: { category: "Other", name: "Additional prompt", description: "" },
    title: "Prompts",
    description: "Default prompts, custom versions, and remote snippets",
    customized: "Customized",
    loading: "Loading…",
    empty: "No prompts registered",
    choose: "Select a prompt to view it",
    default: "Default",
    dirty: "· Unsaved",
    active: "In use",
    reset: "Restore default",
    saveLocation: "Changes take effect in the next conversation turn.",
    saveLocationInline: "Changes take effect in the next conversation turn.",
  },
};
