export const writers = [
  ['Append', '追加到文件', 'Append to file'],
  ['Write', '写入文件', 'Write file'],
  ['Edit', '编辑文件', 'Edit file'],
] as const;

export const workingDirectory = '/Users/fixture-user/Book Club';
export const targets = [
  [workingDirectory + '/notes/daily-log.md', './notes/daily-log.md'],
  [workingDirectory + '/daily-log.md', './daily-log.md'],
  ['archive/daily-log.md', './archive/daily-log.md'],
  ['/Users/fixture-user/Book Club Two/daily-log.md', '~/Book Club Two/daily-log.md'],
  ['C:\\Users\\fixture-user\\other\\daily-log.md', '~/other/daily-log.md'],
  ['daily-log.md', './daily-log.md', 'daily-log.md'],
  ['notes/home/club/daily-log.md', './notes/home/club/daily-log.md', 'notes/home/club/daily-log.md'],
  ['daily-log.md', undefined],
  [undefined, undefined],
] as const;
