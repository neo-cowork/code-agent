// Shared by the model-facing result and the localized tool timeline.
export const PHOTO_ARCHIVE_FAILURE_COPY = {
  zh: {
    awaiting_permission: '正在等待你允许访问照片。尚未读取数据。请回答 macOS 的授权提示，然后再问一次。',
    not_authorized: '照片访问未获授权。请在「系统设置 > 隐私与安全性 > 自动化」中允许 Neo 控制照片，然后重试。',
    not_found: '在“照片”中找不到指定的相册。请检查相册名称，然后再试一次。',
    timeout: '照片没有及时响应。请检查 macOS 是否还有待处理的授权提示，然后试试较小的相册。',
    ARCHIVE_FAILED: '暂时无法读取照片，请稍后重试。',
    PHOTOS_DISABLED: '请在能力中心的连接器中启用照片，然后再试一次。',
    PHOTO_ARCHIVE_UNAVAILABLE: '当前安装的版本无法整理照片。',
  },
  en: {
    awaiting_permission: 'Waiting for you to allow Photos. The data was not read yet. Answer the macOS dialog, then ask again.',
    not_authorized: 'Photos access was denied. Allow Neo under System Settings > Privacy & Security > Automation, then try again.',
    not_found: 'The album wasn’t found in Photos. Check the album name and try again.',
    timeout: 'Photos did not respond in time. Check for a pending macOS permission dialog, then try a smaller album.',
    ARCHIVE_FAILED: 'Could not read photos. Please try again later.',
    PHOTOS_DISABLED: 'Enable Photos in Capability Hub > Connectors, then try again.',
    PHOTO_ARCHIVE_UNAVAILABLE: 'Photo organizing is unavailable in this installation.',
  },
};
