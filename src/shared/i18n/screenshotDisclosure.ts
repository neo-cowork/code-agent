export type ScreenshotScope = 'window' | 'region' | 'screen';

export const screenshotDisclosure = {
  en: {
    scopes: {
      window: 'window screenshot',
      region: 'region screenshot',
      screen: 'full-screen screenshot',
    } as Record<ScreenshotScope, string>,
    sent: (scope: string, recipient: string, analysis: string) =>
      `With your approval, Neo sent the ${scope} to ${recipient}.\n\n${analysis}`,
    declined: (scope: string) =>
      `You declined sending the ${scope} for analysis. No image was sent.`,
    unverified: 'I couldn’t identify the target window. Leave just one matching window visible on your Mac and try again. No image was sent.',
    unavailable: 'I can’t verify a screenshot recipient. Check your vision model settings before trying again. No image was sent.',
    attempted: (scope: string, recipient: string) =>
      `With your approval, Neo tried to send the ${scope} to ${recipient}, but the analysis failed.`,
    stopped: 'Screenshot analysis could not be completed. No result was verified.',
  },
  zh: {
    scopes: {
      window: '窗口截图',
      region: '区域截图',
      screen: '全屏截图',
    } as Record<ScreenshotScope, string>,
    sent: (scope: string, recipient: string, analysis: string) =>
      `经你确认，Neo 已将${scope}发送给 ${recipient}。\n\n${analysis}`,
    declined: (scope: string) =>
      `你已拒绝发送${scope}进行分析。没有发送图片。`,
    unverified: '无法确定要截取的目标窗口。请在 Mac 上只保留一个对应的可见窗口，然后重试。没有发送图片。',
    unavailable: '无法确认截图接收方。请检查视觉模型设置后重试。没有发送图片。',
    attempted: (scope: string, recipient: string) =>
      `经你确认，Neo 尝试将${scope}发送给 ${recipient}，但分析失败。`,
    stopped: '未能完成截图分析。',
  },
};
