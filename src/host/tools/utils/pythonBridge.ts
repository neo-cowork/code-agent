// ============================================================================
// Python Bridge - 共享 Python 脚本执行抽象
// ============================================================================
// 从 xlwingsExecute.ts 提取，供多个工具复用（Excel/PDF/DOCX 等）
// ============================================================================

import { pythonBridgeNotice } from '../../../shared/i18n/pythonBridgeNotice';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { spawn } from 'child_process';
import * as path from 'path';
import * as fs from 'fs';
import { applyManagedPython } from '../modules/shell/managedPythonEnv';
import { app } from '../../platform';

const PYTHON_SCRIPT_TIMEOUT = 120_000; // 2 分钟默认超时

type ProcessWithResourcesPath = NodeJS.Process & {
  resourcesPath?: string;
};

export interface PythonResult {
  success: boolean;
  error?: string;
  userMessage?: string;
  code?: string;
  [key: string]: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parsePythonResult(raw: string): PythonResult | null {
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed) || typeof parsed.success !== 'boolean') {
    return null;
  }

  const result: PythonResult = { success: parsed.success };
  for (const [key, value] of Object.entries(parsed)) {
    if (key === 'success' || key === 'userMessage') continue;
    result[key] = value;
  }
  const { code } = result;
  if (!result.success && (code === 'EXCEL_NO_OPEN_WORKBOOK' || code === 'PDF_INPUT_NOT_FOUND' || code === 'PDF_PAGE_RANGE_INVALID')) {
    result.userMessage = pythonBridgeNotice(code, getHostUiLocale());
  }
  return result;
}

/**
 * 解析 Python 脚本路径（2 级降级）
 */
export function resolveScriptPath(scriptName: string): string {
  // 1. 开发/打包环境同基准：app.getAppPath()（原 __dirname 写法在 ESM 执行态会炸）
  const appPath = path.join(app.getAppPath(), 'scripts', scriptName);
  if (fs.existsSync(appPath)) return appPath;

  // 2. 资源目录
  const resourcePath = path.join((process as ProcessWithResourcesPath).resourcesPath || '', 'scripts/', scriptName);
  if (fs.existsSync(resourcePath)) return resourcePath;

  throw new Error(`Python script not found: ${scriptName}`);
}

/**
 * 执行 Python 脚本并返回 JSON 结果
 */
export async function executePythonScript(
  scriptName: string,
  args: string[],
  timeout: number = PYTHON_SCRIPT_TIMEOUT
): Promise<PythonResult> {
  const env: Record<string, string> = {};
  const blocked = applyManagedPython(env, '$NEO_PYTHON');
  if (blocked) {
    return { success: false, code: blocked.code, error: blocked.error };
  }

  function failure(error: string, reason: 'timeout' | 'missing' | 'failure' = 'failure'): PythonResult {
    return { success: false, error, userMessage: pythonBridgeNotice(reason, getHostUiLocale()) };
  }

  let scriptPath: string;
  try {
    scriptPath = resolveScriptPath(scriptName);
  } catch (err) {
    return failure(err instanceof Error ? err.message : String(err), 'missing');
  }

  return new Promise<PythonResult>((resolve) => {
    const python = spawn(env.NEO_PYTHON, [scriptPath, ...args]);

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      python.kill('SIGTERM');
      resolve(failure(`${scriptName} did not finish within ${timeout / 1000}s and was stopped`, 'timeout'));
    }, timeout);

    python.stdout.on('data', (data: Buffer | string) => {
      stdout += data.toString();
    });

    python.stderr.on('data', (data: Buffer | string) => {
      stderr += data.toString();
    });

    python.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) return;

      if (code !== 0) {
        resolve(failure(`${scriptName} exited with code ${code}: ${stderr || stdout}`));
        return;
      }

      try {
        const result = parsePythonResult(stdout.trim());
        resolve(result ?? failure(`${scriptName} JSON lacks a boolean success field: ${stdout}`));
      } catch {
        resolve(failure(`${scriptName} returned invalid JSON: ${stdout}`));
      }
    });

    python.on('error', (err) => {
      clearTimeout(timer);
      if (!timedOut) resolve(failure(`Could not run ${scriptName}: ${err.message}`));
    });
  }).catch((err: unknown) => failure(`Could not run ${scriptName}: ${err instanceof Error ? err.message : String(err)}`));
}
