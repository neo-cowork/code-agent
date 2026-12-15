import { toolUserLabel } from '../utils/toolUserLabel';

function summary(value: string): string {
  const line = value.trim().replace(/\s+/g, ' ')
    .replace(/(?:[A-Z]:[\\/]Users[\\/]|\/(?:Users|home)\/)[^/\\\s"']+/gi, '~')
    .replace(/policy|permission|development|strict|\bci\b|subagent|策略|子代理/gi, '…');
  const chars = Array.from(line);
  return chars.length > 80 ? chars.slice(0, 79).join('') + '…' : line;
}

export function subagentStepDenial(locale: 'zh' | 'en', tool: string, params: Record<string, unknown>): string {
  const en = locale === 'en';
  const command = typeof params.command === 'string' ? params.command.trim() : '';
  const path = [params.path, params.file_path].find((p): p is string => typeof p === 'string' && !!p.trim());
  const file = path?.trim().split(/[\\/]/).filter(Boolean).at(-1);
  let reason: string;
  if (command) {
    const action = summary(command);
    reason = en
      ? `This background task cannot run this command: ${action}. Commands like this can delete many files or change the system, so Neo does not let background tasks run them.`
      : `后台任务不能运行这条命令：${action}。这类命令可能大范围删除文件或改动系统，Neo 不允许后台任务执行。`;
  } else if (file) {
    reason = en ? `This background task cannot change this file: ${summary(file)}.` : `后台任务不能修改这个文件：${summary(file)}。`;
  } else {
    const label = summary(toolUserLabel(tool, locale));
    reason = en ? `This background task cannot use ${label}.` : `后台任务不能使用「${label}」。`;
  }
  return reason + (en
    ? ' Do not retry or rephrase it. Tell the user plainly what was not done and the next step.'
    : '不要重试，也不要换个说法再试。请直白地告诉用户哪些事没做、下一步该怎么做。');
}
