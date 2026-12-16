export const screenshotDisclosure = {
  en: {
    task: 'Read the Agent Neo window title',
    short: 'Window title',
    preview: (recipient: string) => `The window screenshot would go to ${recipient} for analysis. Neo will ask before sending it.`,
    sent: (recipient: string, title: string) => `With your approval, Neo sent the window screenshot to ${recipient}. The window title is “${title}”.`,
    unverified: 'I couldn’t identify the window. Leave just one Agent Neo window visible on your Mac and try again. No image was sent.',
    unavailable: 'I can’t verify a screenshot recipient. Check your vision model settings before trying again.',
    attempted: (recipient: string) => `With your approval, Neo tried to send the window screenshot to ${recipient}. The analysis failed, so I couldn’t verify the title.`,
    stopped: 'I couldn’t complete the window analysis. No title was verified.',
  },
  zh: {
    task: '读取 Agent Neo 窗口标题',
    short: '窗口标题',
    preview: (recipient: string) => `窗口截图将发送给 ${recipient} 分析。Neo 会在发送前请你确认。`,
    sent: (recipient: string, title: string) => `经你确认，Neo 已将窗口截图发送给 ${recipient}。窗口标题是「${title}」。`,
    unverified: '无法确定要截取哪个窗口。请在 Mac 上只保留一个可见的 Agent Neo 窗口，然后重试。没有发送图片。',
    unavailable: '无法确认截图接收方。请检查视觉模型设置后重试。',
    attempted: (recipient: string) => `经你确认，Neo 尝试将窗口截图发送给 ${recipient}。分析失败，无法确认标题。`,
    stopped: '未能完成窗口分析，无法确认标题。',
  },
};
