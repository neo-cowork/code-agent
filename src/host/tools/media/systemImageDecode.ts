import { execFile } from 'child_process';
import { promisify } from 'util';

const SIPS_TIMEOUT_MS = 30_000;
const execFileAsync = promisify(execFile);

type ImageExecFile = (
  file: string,
  args: string[],
  options: { timeout: number },
) => Promise<unknown>;

export async function decodeHeic(
  inputPath: string,
  outputPath: string,
  format: 'jpeg' | 'png',
  run: ImageExecFile = execFileAsync,
): Promise<void> {
  await run('sips', ['-s', 'format', format, inputPath, '--out', outputPath], { timeout: SIPS_TIMEOUT_MS });
}
