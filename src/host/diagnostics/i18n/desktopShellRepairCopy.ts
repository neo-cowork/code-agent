import { readUiLanguage } from '../../session/sessionTitleHostPrompt';

const REPAIR_COPY = {
  zh: {
    inspect: {
      label: '查看启动报告',
      reason: '需要查看桌面应用的启动情况。',
      previousFailure: (stage: string) => `上次启动停在 ${stage} 阶段。`,
    },
    clearPort: {
      label: '退出占用端口的程序',
      reason: (port: number | undefined) => port === undefined
        ? '无法确认桌面应用的本地连接。'
        : `无法确认端口 ${port} 是否由桌面应用使用。`,
    },
    disableHotRenderer: {
      label: '使用安装包自带的界面',
      reason: '最近下载的界面更新可能影响了启动。可用安装包自带的界面再试一次。',
    },
    rebuildRendererCache: {
      label: '重新下载界面更新',
      reason: '已下载的界面文件可能与当前应用版本不匹配。',
    },
    rebuildDesktopBundle: {
      label: '重新安装 Agent Neo',
      reason: '启动所需的文件缺失或无法运行。',
    },
  },
  en: {
    inspect: {
      label: 'Review the startup report',
      reason: 'The desktop app startup needs to be checked.',
      previousFailure: (stage: string) => `The last startup stopped at the ${stage} stage.`,
    },
    clearPort: {
      label: 'Quit the program using the port',
      reason: (port: number | undefined) => port === undefined
        ? 'The desktop app’s local connection could not be confirmed.'
        : `Could not confirm that the desktop app is using port ${port}.`,
    },
    disableHotRenderer: {
      label: 'Use the interface included with the app',
      reason: 'A downloaded interface update may have affected startup. Try the interface included with the app.',
    },
    rebuildRendererCache: {
      label: 'Download the interface update again',
      reason: 'The downloaded interface files may not match this version of the app.',
    },
    rebuildDesktopBundle: {
      label: 'Reinstall Agent Neo',
      reason: 'Files needed to start the app are missing or cannot run.',
    },
  },
};

export function desktopShellRepairCopy() {
  return REPAIR_COPY[readUiLanguage()];
}
