// 哪些命令的「允许」只能管这一次：删除/丢弃、往外发送、提权。
// 按文件夹记住和按命令前缀记住共用这一份判断，别让一条路挡住、另一条路放行。
import path from 'node:path';
import { parseShellCommand, type ShellExecution } from './commandParse';

const DELETES = new Set(['rm', 'rmdir', 'unlink', 'shred', 'trash', 'truncate', 'rimraf']);
const SENDS = new Set(['sftp', 'ftp', 'nc', 'ncat', 'netcat', 'telnet', 'mail', 'sendmail']);
// 从标准输入读脚本的 shell：管道或 heredoc 喂进来的就是命令，不是数据。
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish', 'source', '.']);
const ELEVATES = new Set(['sudo', 'su', 'doas', 'eval', 'exec', 'launchctl', 'crontab']);
const UPLOAD_FLAG = /^(?:-[a-zA-Z]*[dFT].*|-X.*|--(?:data|form|json|upload-file|post-data|post-file|body-data|body-file|request|method).*)$/;
// 整条命令（含内联脚本和 heredoc 正文）里看得见的删除动作：不按写法逐个认程序，出现就逐次问，宁可多问。
// 写在脚本文件里的看不见，由沙盒把范围限在工作文件夹内。
const VISIBLE_DELETES = [
  /(?<![\w.-])(?:rm|rmdir|unlink|shred|trash|truncate|rimraf|delete|remove)(?![\w.-])/,
  /--(?:remove|delete)\b/,
  /\.\s*(?:rm|unlink|rmdir|delete)\s*\(/,
  /\b(?:rmtree|removedirs|remove_tree|send2trash|rmSync|rmdirSync|unlinkSync)\b/,
  /\bos\.(?:remove|unlink|rmdir)\b|\b(?:File|Dir|Pathname)\.(?:delete|unlink|rmdir)\b|\bFileUtils\.\w*(?:rm|remove)\w*/,
  /\b(?:DELETE\s+FROM|DROP\s+TABLE)\b/i,
];
// 定界符带引号的 heredoc 正文是纯数据，shell 不展开：去掉正文再看命令本身。
const QUOTED_HEREDOC = /^([^\n]*?)<<-?\s*(['"])([\w.-]+)\2([^\n]*)\n[\s\S]*?\n\3[ \t]*(?=\n|$)/;

// 会把本机文件或登录凭据带出去的 curl 参数：@文件、配置文件、cookie、证书、账号。
const CURL_LOCAL_DATA = /^@|^-{1,2}[\w-]+=?@|^-[a-zA-Z]*[KnubE]|^--(?:config|netrc\S*|user|cookie|cert|key|url-query|unix-socket|abstract-unix-socket)(?:=|$)/;

export function curlSendsLocalData(args: readonly string[]): boolean {
  return args.some((arg) => CURL_LOCAL_DATA.test(arg));
}

/** curl / wget 的参数里有没有上传、提交或改请求方法（含 -sT、-XPOST 这类连写）。 */
export function httpArgsSend(args: readonly string[]): boolean {
  return args.some((arg) => UPLOAD_FLAG.test(arg));
}

export function withoutHeredocBody(command: string): string {
  return command.replace(QUOTED_HEREDOC, '$1$4');
}

export function programName(program: string): string {
  return path.posix.basename(program).toLowerCase();
}

function onlyThisOnce({ program, originalProgram, args, wrappers }: ShellExecution): boolean {
  const name = programName(program);
  if ([program, originalProgram, ...wrappers].map(programName)
    .some((word) => DELETES.has(word) || SENDS.has(word) || ELEVATES.has(word))) return true;
  if (SHELLS.has(name) && (!args.some((arg) => !arg.startsWith('-')) || args.some((arg) => arg === '-s' || arg.startsWith('/dev/')))) return true;
  if (name === 'curl' && curlSendsLocalData(args)) return true;
  if (name === 'curl') return httpArgsSend(args);
  // wget 的短参数里没有上传（-T 是超时、-d 是调试）。
  if (name === 'wget') return httpArgsSend(args.filter((arg) => arg.startsWith('--')));
  if (name === 'zip') return args.some((arg) => /^-[a-zA-Z]*m|^--move/.test(arg));
  // 本机之间的 rsync/scp 不算往外发。
  if (name === 'scp' || name === 'rsync') return args.some((arg) => /^[^/.-][^/]*:/.test(arg));
  if (name === 'find') return args.some((arg) => /^-(?:delete|exec|execdir|ok|okdir)$/.test(arg));
  if (name === 'git') {
    return args.some((arg) => ['push', 'clean', 'reset', 'restore', 'rm'].includes(arg))
      || (args.includes('checkout') && args.some((arg) => arg === '--' || arg === '.' || arg === '-f'));
  }
  return args.some((arg) => /^(?:publish|deploy|upload)(?::|$)/.test(arg));
}

/** 拆不出执行段的命令也只管这一次。 */
export function allowOnlyOnce(command: string): boolean {
  if (VISIBLE_DELETES.some((pattern) => pattern.test(command))) return true;
  const { executions } = parseShellCommand(withoutHeredocBody(command));
  return executions.length === 0 || executions.some(onlyThisOnce);
}
