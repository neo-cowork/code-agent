// Live Preview dev server 类型与协议
// V2-A devServerManager 使用，renderer / main 共享

export type Framework = 'vite' | 'next' | 'cra' | 'unknown';

export type PackageManager = 'bun' | 'pnpm' | 'yarn' | 'npm';

export type FrameworkDetectionReason =
  | 'directory-not-found'
  | 'package-json-unavailable'
  | 'next-not-supported'
  | 'unknown-framework'
  | 'missing-start-script';

export type FrameworkDetectionResult = {
  framework: Framework;
  packageManager: PackageManager;
  /** Resolved from package.json scripts.dev or scripts.start. */
  devScript: string | null;
} & ({ supported: true } | { supported: false; reasonCode: FrameworkDetectionReason });

export type DevServerStatus = 'starting' | 'ready' | 'stopped' | 'failed';

export interface DevServerSession {
  sessionId: string;
  projectPath: string;
  framework: Framework;
  packageManager: PackageManager;
  status: DevServerStatus;
  /** ready 后填充；失败/未就绪时为 null */
  url: string | null;
  pid: number | null;
  startedAt: number;
  /** failed 状态时填充 */
  error?: string;
}

export interface DevServerLogEntry {
  ts: number;
  stream: 'stdout' | 'stderr';
  line: string;
}

/** package.json 探测时只读这两个字段，不需要全量类型 */
export interface PackageJsonShape {
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}
