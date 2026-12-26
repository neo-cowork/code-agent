export const chatDialogsZh = {
  directoryPicker: {
    title: "选择工作目录",
    refreshFolders: "刷新目录",
    empty: "(空目录)",
    intro: "首次使用本地工具，请选择一个工作目录。AI 助手将在此目录下读写文件。",
    connecting: "正在连接桥接服务…",
    unavailable: "无法加载目录",
    checkBridge: "请确认桥接服务已启动",
    selected: "选中路径",
  },
  mcpElicitation: {
    title: "MCP 服务器请求输入",
    decline: "拒绝",
    submit: "提交",
  },
  presentationPagePicker: {
    unavailable: "PPT 逐页预览不可用",
    loading: "正在生成逐页预览…",
    outlineFallback: "截图转换失败，已切换为可选文字大纲。",
    emptyPage: "本页没有可读取文字",
  },
  memoFloater: {
    newChat: "新建对话",
    paste: "粘贴剪贴板",
    placeholder: "输入消息或粘贴内容…",
    shortcuts: "Enter 发送 · Shift+Enter 换行 · Esc 关闭",
  },
  voicePaste: {
    recording: "录音中… (Cmd+` 停止)",
    transcribing: "转写中…",
    processing: "后处理中…",
  },
};

export const chatDialogsEn: typeof chatDialogsZh = {
  directoryPicker: {
    title: "Choose a working folder",
    refreshFolders: "Refresh folders",
    empty: "(Empty folder)",
    intro: "Choose a working folder to use local tools. Neo will read and write files in this folder.",
    connecting: "Connecting to the local bridge…",
    unavailable: "Could not load folders",
    checkBridge: "Make sure the local bridge is running",
    selected: "Selected folder",
  },
  mcpElicitation: {
    title: "MCP server requests input",
    decline: "Decline",
    submit: "Submit",
  },
  presentationPagePicker: {
    unavailable: "Slide previews are unavailable",
    loading: "Generating slide previews…",
    outlineFallback: "Could not generate slide images. Showing a selectable text outline instead.",
    emptyPage: "This slide has no readable text",
  },
  memoFloater: {
    newChat: "New conversation",
    paste: "Paste from clipboard",
    placeholder: "Type a message or paste content…",
    shortcuts: "Enter to send · Shift+Enter for a new line · Esc to close",
  },
  voicePaste: {
    recording: "Recording… (Cmd+` to stop)",
    transcribing: "Transcribing…",
    processing: "Processing…",
  },
};
