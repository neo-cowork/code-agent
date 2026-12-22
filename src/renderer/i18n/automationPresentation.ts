import { toolUserLabel } from '@shared/utils/toolUserLabel';
// Display-only copy for automation sessions; stored titles and tool arguments stay intact.
export const automationPresentationZh = {
  automationPresentation: {
    channel: '渠道',
    feishu: '飞书',
    lark: 'Lark',
    telegram: 'Telegram',
    groupChat: '群聊',
    directChat: '私聊',
    browseFiles: '查看了文件夹里的文件',
    findFile: '查找了 {name}',
    findExtension: '查找了 .{extension} 文件',
    runCommand: toolUserLabel('bash', 'zh'),
    showCommand: '查看命令',
    hideCommand: '收起命令',
  },
};

export const automationPresentationEn = {
  automationPresentation: {
    channel: 'Channel',
    feishu: 'Feishu',
    lark: 'Lark',
    telegram: 'Telegram',
    groupChat: 'Group chat',
    directChat: 'Direct chat',
    browseFiles: 'Viewed files in the folder',
    findFile: 'Looked for {name}',
    findExtension: 'Looked for .{extension} files',
    runCommand: toolUserLabel('bash', 'en'),
    showCommand: 'View command',
    hideCommand: 'Hide command',
  },
};
