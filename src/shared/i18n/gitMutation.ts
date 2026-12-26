export const gitMutationCopy = {
  zh: {
    push: 'git push 会写入远端，需要用户确认',
    remote: '修改 git 远端配置，需要用户确认',
    credentials: '修改 git 远端或凭据配置，需要用户确认',
    forceDelete: '强制删除 Git 分支，需要用户确认',
    executionConfig: '修改可让 Git 运行外部程序的配置，需要用户确认',
  },
  en: {
    push: 'Confirm pushing changes to a Git remote.',
    remote: 'Confirm changing a Git remote.',
    credentials: 'Confirm changing Git remote or credential settings.',
    forceDelete: 'Confirm force-deleting a Git branch.',
    executionConfig: 'Confirm changing settings that can make Git run external programs.',
  },
} as const;
