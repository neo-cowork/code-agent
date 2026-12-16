import { killPortHolder } from './portCleanup';

type InjectedPortCleanupOptions = {
  currentPid?: string;
  dataDir?: string;
  exec?: (file: string, args: string[]) => string;
  log?: (message: string) => void;
  wait?: (ms: number) => Promise<void>;
};

/** Run standalone pre-start cleanup unless the verified desktop shell already owns it. */
export async function cleanupPortBeforeStandaloneStart(
  port: number,
  expectedEntry: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
  options: InjectedPortCleanupOptions = {},
): Promise<boolean> {
  if (env.CODE_AGENT_TAURI_BOOT_TOKEN) return false;
  await killPortHolder(port, { ...options, expectedEntry });
  return true;
}
