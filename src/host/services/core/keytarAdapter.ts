import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * 延迟加载 keytar，处理 native 模块版本不匹配的情况。
 * 纯 CLI 模式下 keytar 为 Electron headers 编译，系统 Node.js 加载会 segfault，
 * 必须在 require 前直接跳过。桌面 Web 后端也会设置 CODE_AGENT_CLI_MODE，
 * 但随包 Node 已携带可用的 keytar，须由 CODE_AGENT_WEB_MODE 区分并正常加载。
 * 加载失败时仍由 secure store 兜底。
 *
 * macOS 上 $HOME 没有默认登录钥匙串时（无头/隔离验证环境把 HOME 指到 scratch 目录）
 * 必须整体放弃 keytar：SecKeychainAddGenericPassword 会走 defaultKeychainUI →
 * AuthorizationCopyRights，无 UI 会话的进程里 XPC 永久阻塞，且 KeychainCore 全局
 * 互斥锁被占住，后续 keytar 调用全部排在锁上——这些都跑在 libuv 线程池（默认 4 线程），
 * 几次调用就把线程池吃满，连带 fs（express.static）与 dns（Supabase 出站）一起饿死，
 * webServer 表现为 `/`、`/assets/*` 零字节与 signInEmail 悬死（N-APPROVAL-LANE-CLICK-DROP-FU1）。
 * 跳过后 session/设置落回按数据目录隔离的文件态 secure store（无槽验证本就依赖它）。
 */
function hasDarwinLoginKeychain(): boolean {
  if (process.platform !== 'darwin') return true;
  const home = process.env.HOME || os.homedir();
  if (!home) return false;
  return existsSync(path.join(home, 'Library', 'Keychains', 'login.keychain-db'));
}

let warnedMissingBundleId = false;

export function loadKeytar(
  loader: () => typeof import('keytar') = () => require('keytar') as typeof import('keytar')
): typeof import('keytar') | null {
  if (process.env.CODE_AGENT_CLI_MODE && process.env.CODE_AGENT_WEB_MODE !== 'true') return null;
  // 打包前的启动检查（scripts/verify-webserver-boot.mjs）只验服务能起来、用不到密钥；它用开发机自己的
  // node（Homebrew 版是 adhoc 签名、没有团队号），读钥匙串里 code-agent 那项每次都弹框要登录密码。
  if (process.env.CODE_AGENT_BOOT_SMOKE === '1') return null;
  // 单测总开关（tests/setup.ts 打开）：任何测试都不碰真登录钥匙串。打开网页模式的测试（webEnvInit/webServer）会绕过
  // 上面的 CLI 判断去读 code-agent 条目；跑测试的 Homebrew node 是 adhoc 签名，钥匙串按程序指纹认人，
  // 「始终允许」也留不住——mini 每跑一次门就弹几十个框（12-03）。
  if (process.env.CODE_AGENT_KEYCHAIN_DISABLED === '1') return null;
  // 手动启动的 webServer 没有桌面壳注入的身份，不能用默认生产账户。
  if (process.platform === 'darwin' && !process.env.CODE_AGENT_BUNDLE_ID?.trim()) {
    if (!warnedMissingBundleId) {
      warnedMissingBundleId = true;
      console.warn('[SecureStorage] keytar skipped: CODE_AGENT_BUNDLE_ID is unset on macOS; falling back to the file-backed secure store');
    }
    return null;
  }
  if (!hasDarwinLoginKeychain()) {
    console.warn(
      '[SecureStorage] keytar skipped: no default login keychain under $HOME'
      + ' (headless/scratch HOME would wedge the Keychain and starve the libuv threadpool);'
      + ' falling back to the file-backed secure store',
    );
    return null;
  }
  try {
    return loader();
  } catch (error) {
    console.warn('[SecureStorage] keytar not available:', (error as Error).message?.split('\n')[0]);
    return null;
  }
}
