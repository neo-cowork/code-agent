export const NETWORK_COMMANDS = [
  'curl',
  'wget',
  'npm',
  'pnpm',
  'yarn',
  'npx',
  'bun',
  'git',
  'gh',
  'pip',
  'pip3',
  'uv',
  'uvx',
  'brew',
  'cargo',
  'go',
  'gem',
  'bundle',
  'mvn',
  'gradle',
  'docker',
  'podman',
  'ssh',
  'scp',
  'rsync',
] as const;

export interface SandboxNetworkPolicyInput {
  command: string;
  redline?: boolean;
}

const NAMES = NETWORK_COMMANDS.map((cmd) => cmd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
// 带路径的工具只认系统目录和虚拟环境里的；文件夹里随便一个叫 curl 的脚本照旧断网。
const TOOL_DIR = '(?:/(?:usr/|usr/local/|opt/homebrew/)?bin/|(?:\\.\\.?/)*\\.?v?env/bin/)';
const TOOL_PATH = new RegExp(`^${TOOL_DIR}[^/]+$`);
export const isKnownToolPath = (program: string): boolean => !program.includes('/') || TOOL_PATH.test(program);
const NETWORK_COMMAND_PATTERN = new RegExp(
  `(?:^|[\\s;&|()])(?:sudo\\s+|command\\s+|env\\s+)?(?:${NAMES})(?=$|[\\s;&|()])`
  + `|(?:^|[\\n;&|(])\\s*${TOOL_DIR}(?:${NAMES})(?=$|[\\s;&|()])`,
);

export function resolveSandboxNetworkPolicy(input: SandboxNetworkPolicyInput): boolean {
  if (input.redline) return false;
  return NETWORK_COMMAND_PATTERN.test(input.command);
}
