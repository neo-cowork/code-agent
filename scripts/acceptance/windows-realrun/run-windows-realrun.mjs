#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { request as httpRequest } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { clearTimeout, setTimeout } from 'node:timers';
import { fileURLToPath } from 'node:url';
import { isChildGone } from '../childProcessState.ts';
import { assembleTsxChildArgv } from '../tsxChildArgv.ts';
import {
  buildEvidenceKey,
  checkDriverRuntimeCompatibility,
  parseBrowserBuildVersion,
  readUtf8StripBom,
  SCENARIO_SPEC,
  sha256File,
  validateEvidenceBundle,
} from './contract.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..', '..', '..');
const tsxPreflight = path.join(repoRoot, 'node_modules', 'tsx', 'dist', 'preflight.cjs');
const tsxLoader = path.join(repoRoot, 'node_modules', 'tsx', 'dist', 'loader.mjs');
const seedScript = path.join(scriptDir, 'seed-meeting-notes-session.ts');
const loopbackStubScript = path.join(scriptDir, 'loopback-model-stub.mjs');
const psScenarioScript = path.join(scriptDir, 'invoke-windows-gui-scenario.ps1');

function requireArgValue(flag, value) {
  if (typeof value !== 'string' || !value.trim() || value.startsWith('--')) {
    throw new Error(`${flag} requires a non-empty value`);
  }
  return value;
}

function parseArgs(argv) {
  const opts = {
    scenario: SCENARIO_SPEC.defaultScenario,
    testedSha: '',
    installerPath: '',
    installerSha256: '',
    installedExePath: '',
    dataDir: '',
    outDir: '',
    edgeDriverPath: '',
    webview2Version: process.env.WEBVIEW2_RUNTIME_VERSION ?? '',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    switch (arg) {
      case '--scenario':
        opts.scenario = requireArgValue(arg, next);
        i += 1;
        break;
      case '--sha':
        opts.testedSha = requireArgValue(arg, next);
        i += 1;
        break;
      case '--installer':
        opts.installerPath = requireArgValue(arg, next);
        i += 1;
        break;
      case '--installer-sha256':
        opts.installerSha256 = requireArgValue(arg, next);
        i += 1;
        break;
      case '--installed-exe':
        opts.installedExePath = requireArgValue(arg, next);
        i += 1;
        break;
      case '--data-dir':
        opts.dataDir = requireArgValue(arg, next);
        i += 1;
        break;
      case '--out-dir':
        opts.outDir = requireArgValue(arg, next);
        i += 1;
        break;
      case '--edgedriver':
        opts.edgeDriverPath = requireArgValue(arg, next);
        i += 1;
        break;
      case '--webview2-version':
        opts.webview2Version = requireArgValue(arg, next);
        i += 1;
        break;
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }
  if (!opts.outDir.trim()) {
    throw new Error('--out-dir is required');
  }
  return opts;
}

function appendScenarioLog(outDir, message) {
  const logPath = path.join(outDir, 'diagnostics', 'scenario.log');
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  const line = `[${new Date().toISOString()}] ${message}\n`;
  fs.appendFileSync(logPath, line, 'utf8');
  process.stdout.write(line);
}

function writeDiagnosticResult(outDir, params) {
  const resultPath = path.join(outDir, 'result.json');
  const testedSha = (params.testedSha || '').toLowerCase();
  const installerSha256 = (params.installerSha256 || '').toLowerCase();
  const payload = {
    schemaVersion: 1,
    key: buildEvidenceKey(testedSha, installerSha256, params.scenario),
    testedSha,
    installerSha256,
    scenario: params.scenario,
    status: 'failed',
    failureStage: params.failureStage,
    errorCode: params.errorCode,
    errorMessage: params.errorMessage,
    versions: {
      webview2Runtime: params.webview2Runtime ?? null,
      edgeDriver: params.edgeDriver ?? null,
      appVersion: null,
      osVersion: os.release(),
    },
    seededConversation: {
      sessionId: SCENARIO_SPEC.seededConversation.sessionId,
      title: SCENARIO_SPEC.seededConversation.title,
      knownPhrase: SCENARIO_SPEC.seededConversation.knownPhrase,
    },
    steps: params.steps ?? [],
    artifacts: {
      screenshots: [],
      scenarioLog: 'diagnostics/scenario.log',
      tasklist: 'diagnostics/tasklist.txt',
      nativeWindows: 'diagnostics/native-windows.json',
      appLogsDir: 'diagnostics/app-logs',
      appLogFiles: [],
    },
    completedAt: new Date().toISOString(),
  };
  fs.writeFileSync(resultPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

function probeEdgeDriverVersion(edgeDriverPath) {
  if (!edgeDriverPath) return null;
  if (!fs.existsSync(edgeDriverPath)) {
    return { ok: false, errorCode: 'EDGEDRIVER_MISSING', raw: `EdgeDriver not found at ${edgeDriverPath}` };
  }
  const proc = spawnSync(edgeDriverPath, ['--version'], { encoding: 'utf8', timeout: 10_000 });
  const raw = `${proc.stdout ?? ''}\n${proc.stderr ?? ''}`.trim();
  if (proc.status !== 0) {
    return { ok: false, errorCode: 'EDGEDRIVER_PROBE_FAILED', raw: raw || `exit ${String(proc.status)}` };
  }
  const parsed = parseBrowserBuildVersion(raw);
  if (!parsed) {
    return { ok: false, errorCode: 'EDGEDRIVER_VERSION_INVALID', raw };
  }
  return { ok: true, version: parsed.full, raw };
}

async function startLoopbackStubChild(dataDir, outDir, flags) {
  const child = spawn(
    process.execPath,
    [loopbackStubScript, '--data-dir', dataDir, '--out-dir', outDir, ...flags],
    {
      cwd: repoRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      // Keep Windows networking and command lookup available without inheriting credentials.
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        ComSpec: process.env.ComSpec,
        PATHEXT: process.env.PATHEXT,
      },
    },
  );
  let stdoutBuf = '';
  let stderrBuf = '';
  const startupInfo = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out starting loopback-model-stub (${stderrBuf.trim() || 'no output'})`));
    }, 15_000);
    child.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      reject(
        new Error(
          `loopback-model-stub exited before ready (code=${String(code)}, signal=${String(signal)}): ${stderrBuf.trim()}`,
        ),
      );
    });
    child.stderr?.setEncoding('utf8').on('data', (chunk) => {
      stderrBuf += chunk;
    });
    child.stdout?.setEncoding('utf8').on('data', (chunk) => {
      stdoutBuf += chunk;
      const newlineIndex = stdoutBuf.indexOf('\n');
      if (newlineIndex === -1) return;
      const firstLine = stdoutBuf.slice(0, newlineIndex).trim();
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(firstLine);
        if (!parsed?.baseUrl) {
          reject(new Error(`Invalid startup payload from loopback-model-stub: ${firstLine}`));
          return;
        }
        resolve(parsed);
      } catch (err) {
        reject(new Error(`Failed parsing loopback-model-stub startup JSON: ${err.message}`));
      }
    });
  });

  return {
    baseUrl: String(startupInfo.baseUrl),
    port: Number(startupInfo.port),
    async stop() {
      if (isChildGone(child)) return;
      const exited = new Promise((resolve) => {
        child.once('exit', () => resolve());
      });
      try {
        await new Promise((resolve) => {
          const req = httpRequest(
            `${startupInfo.baseUrl}/__stub/shutdown`,
            { method: 'POST', timeout: 2_000 },
            (res) => {
              res.resume();
              res.once('end', () => resolve());
            },
          );
          req.once('error', () => resolve());
          req.once('timeout', () => {
            req.destroy();
            resolve();
          });
          req.end();
        });
      } catch {
        // Best-effort HTTP shutdown before SIGTERM fallback.
      }
      if (!isChildGone(child) && !child.killed) {
        try {
          child.kill();
        } catch {
          // Process already exited.
        }
      }
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 3_000))]);
    },
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const outDir = path.resolve(opts.outDir);
  fs.mkdirSync(path.join(outDir, 'screenshots'), { recursive: true });
  fs.mkdirSync(path.join(outDir, 'diagnostics', 'app-logs'), { recursive: true });

  appendScenarioLog(
    outDir,
    `preflight scenario=${opts.scenario} sha=${opts.testedSha} installerSha256=${opts.installerSha256}`,
  );

  if (!SCENARIO_SPEC.allowedScenarios.includes(opts.scenario)) {
    const msg = `Unknown scenario "${opts.scenario}". Allowed scenarios: ${SCENARIO_SPEC.allowedScenarios.join(', ')}`;
    appendScenarioLog(outDir, `ERROR UNKNOWN_SCENARIO: ${msg}`);
    writeDiagnosticResult(outDir, {
      ...opts,
      failureStage: 'scenario-validation',
      errorCode: 'UNKNOWN_SCENARIO',
      errorMessage: msg,
    });
    process.exit(1);
  }

  if (!/^[0-9a-f]{40}$/i.test(opts.testedSha)) {
    const msg = `Invalid --sha "${opts.testedSha}" (expected 40-char git commit SHA)`;
    appendScenarioLog(outDir, `ERROR INVALID_SHA: ${msg}`);
    writeDiagnosticResult(outDir, {
      ...opts,
      failureStage: 'installer-verification',
      errorCode: 'INVALID_TESTED_SHA',
      errorMessage: msg,
    });
    process.exit(1);
  }

  if (!opts.installerPath || !fs.existsSync(opts.installerPath)) {
    const msg = `Verified local NSIS installer not found at "${opts.installerPath}"`;
    appendScenarioLog(outDir, `ERROR INSTALLER_MISSING: ${msg}`);
    writeDiagnosticResult(outDir, {
      ...opts,
      failureStage: 'installer-verification',
      errorCode: 'INSTALLER_MISSING',
      errorMessage: msg,
    });
    process.exit(1);
  }

  const actualInstallerSha = sha256File(opts.installerPath);
  if (actualInstallerSha.toLowerCase() !== opts.installerSha256.toLowerCase()) {
    const msg = `Installer SHA-256 mismatch: expected ${opts.installerSha256}, actual ${actualInstallerSha}`;
    appendScenarioLog(outDir, `ERROR INSTALLER_HASH_MISMATCH: ${msg}`);
    writeDiagnosticResult(outDir, {
      ...opts,
      installerSha256: actualInstallerSha,
      failureStage: 'installer-verification',
      errorCode: 'INSTALLER_HASH_MISMATCH',
      errorMessage: msg,
    });
    process.exit(1);
  }

  let probedDriverVersion = null;
  if (opts.edgeDriverPath) {
    const driverProbe = probeEdgeDriverVersion(opts.edgeDriverPath);
    if (!driverProbe.ok) {
      appendScenarioLog(outDir, `ERROR ${driverProbe.errorCode}: ${driverProbe.raw}`);
      writeDiagnosticResult(outDir, {
        ...opts,
        failureStage: 'driver-preflight',
        errorCode: driverProbe.errorCode,
        errorMessage: driverProbe.raw,
        webview2Runtime: opts.webview2Version || null,
      });
      process.exit(1);
    }
    probedDriverVersion = driverProbe.version;
    appendScenarioLog(outDir, `probed edgeDriver=${probedDriverVersion} from ${opts.edgeDriverPath}`);
  }

  if (opts.webview2Version && probedDriverVersion) {
    appendScenarioLog(
      outDir,
      `checking compatibility webview2Runtime=${opts.webview2Version} edgeDriver=${probedDriverVersion}`,
    );
    const compat = checkDriverRuntimeCompatibility(opts.webview2Version, probedDriverVersion);
    if (!compat.compatible) {
      appendScenarioLog(outDir, `ERROR ${compat.errorCode}: ${compat.reason}`);
      writeDiagnosticResult(outDir, {
        ...opts,
        failureStage: 'driver-preflight',
        errorCode: compat.errorCode,
        errorMessage: compat.reason,
        webview2Runtime: compat.runtimeVersion ?? opts.webview2Version,
        edgeDriver: compat.driverVersion ?? probedDriverVersion,
      });
      process.exit(1);
    }
  }

  if (!opts.dataDir.trim()) {
    const msg = '--data-dir is required for isolated runner-temp session state';
    appendScenarioLog(outDir, `ERROR DATA_DIR_MISSING: ${msg}`);
    writeDiagnosticResult(outDir, {
      ...opts,
      failureStage: 'seed-session',
      errorCode: 'DATA_DIR_MISSING',
      errorMessage: msg,
    });
    process.exit(1);
  }

  const dataDir = path.resolve(opts.dataDir);
  const scenarioConfig = SCENARIO_SPEC.scenarios[opts.scenario];
  if (scenarioConfig.installDir && (
    path.win32.dirname(opts.installedExePath) !== scenarioConfig.installDir
    || !fs.existsSync(opts.installedExePath)
    || path.basename(dataDir) !== scenarioConfig.dataLeaf
    || fs.existsSync(dataDir)
  )) {
    const msg = 'Unicode install requires --installed-exe under the NSIS target and a fresh Unicode data directory';
    appendScenarioLog(outDir, msg);
    writeDiagnosticResult(outDir, {
      ...opts, failureStage: 'installer-verification', errorCode: 'INVALID_INSTALL_LAYOUT', errorMessage: msg,
    });
    process.exit(1);
  }
  fs.mkdirSync(dataDir, { recursive: true });
  const scenarioFlags = scenarioConfig?.phase === 'stop-resume' ? ['--stop-resume'] : [];
  let loopbackStub = null;
  let exitCode = 0;

  try {
    if (scenarioConfig?.usesLoopbackModelStub === true) {
      try {
        loopbackStub = await startLoopbackStubChild(dataDir, outDir, scenarioFlags);
        appendScenarioLog(outDir, `started isolated loopback model stub at ${loopbackStub.baseUrl}`);
      } catch (err) {
        const msg = `Failed starting isolated loopback model stub: ${err instanceof Error ? err.message : String(err)}`;
        appendScenarioLog(outDir, `ERROR LOOPBACK_STUB_FAILED: ${msg}`);
        writeDiagnosticResult(outDir, {
          ...opts,
          failureStage: 'seed-session',
          errorCode: 'LOOPBACK_STUB_FAILED',
          errorMessage: msg,
          webview2Runtime: opts.webview2Version || null,
          edgeDriver: probedDriverVersion,
        });
        exitCode = 1;
        return;
      }
    }

    const seedEnv = {
      ...process.env,
      CODE_AGENT_DATA_DIR: dataDir,
      CODE_AGENT_WEB_MODE: 'true',
      TSX_TSCONFIG_PATH: path.join(repoRoot, 'tsconfig.json'),
    };
    delete seedEnv.CODE_AGENT_CLI_MODE;
    delete seedEnv.NODE_OPTIONS;
    const seedCliArgs = ['--data-dir', dataDir, ...scenarioFlags];
    if (loopbackStub) {
      seedCliArgs.push('--loopback-base-url', loopbackStub.baseUrl);
    }
    const seedArgs = assembleTsxChildArgv(
      {
        preflightPath: tsxPreflight,
        loaderPath: tsxLoader,
        childEntry: seedScript,
      },
      seedCliArgs,
      process.platform === 'win32',
    );
    const seedProc = spawnSync(
      process.execPath,
      seedArgs,
      {
        cwd: repoRoot,
        encoding: 'utf8',
        env: seedEnv,
        timeout: 90_000,
      },
    );
    if (seedProc.status !== 0) {
      const msg = `Failed seeding isolated meeting-notes conversation: ${(seedProc.stderr || seedProc.stdout || '').trim()}`;
      appendScenarioLog(outDir, `ERROR SEED_SESSION_FAILED: ${msg}`);
      writeDiagnosticResult(outDir, {
        ...opts,
        failureStage: 'seed-session',
        errorCode: 'SEED_SESSION_FAILED',
        errorMessage: msg,
      });
      exitCode = 1;
      return;
    }
    appendScenarioLog(outDir, `seeded isolated session: ${(seedProc.stdout ?? '').trim()}`);

    if (process.platform !== 'win32') {
      const msg = `Windows GUI execution requires win32 host (current platform: ${process.platform})`;
      appendScenarioLog(outDir, `ERROR WINDOWS_HOST_REQUIRED: ${msg}`);
      writeDiagnosticResult(outDir, {
        ...opts,
        failureStage: 'gui-preflight',
        errorCode: 'WINDOWS_HOST_REQUIRED',
        errorMessage: msg,
        webview2Runtime: opts.webview2Version || null,
        edgeDriver: probedDriverVersion,
      });
      exitCode = 1;
      return;
    }

    const psArgs = [
      '-NoProfile',
      '-Sta',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      psScenarioScript,
      '-Scenario',
      opts.scenario,
      '-TestedSha',
      opts.testedSha,
      '-InstallerPath',
      path.resolve(opts.installerPath),
      '-InstallerSha256',
      opts.installerSha256,
      '-DataDir',
      dataDir,
      '-OutDir',
      outDir,
    ];
    if (opts.installedExePath) {
      psArgs.push('-InstalledExePath', path.resolve(opts.installedExePath));
    }
    if (opts.edgeDriverPath) {
      psArgs.push('-EdgeDriverPath', path.resolve(opts.edgeDriverPath));
    }
    if (opts.webview2Version) {
      psArgs.push('-WebView2VersionOverride', opts.webview2Version);
    }
    if (loopbackStub) {
      psArgs.push('-LoopbackStubUrl', loopbackStub.baseUrl);
    }

    const psProc = spawnSync('powershell.exe', psArgs, {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: 'inherit',
      timeout: 15 * 60 * 1000,
    });

    const validation = await validateEvidenceBundle(outDir, {
      expectedSha: opts.testedSha,
      expectedInstallerSha256: opts.installerSha256,
      expectedScenario: opts.scenario,
    });
    if (psProc.status !== 0 || !validation.ok) {
      const reason = validation.errors.join('; ') || `PowerShell scenario exited with status ${String(psProc.status)}`;
      appendScenarioLog(outDir, `ERROR EVIDENCE_CONTRACT_FAILED: ${reason}`);
      const resultPath = path.join(outDir, 'result.json');
      if (fs.existsSync(resultPath)) {
        try {
          const current = JSON.parse(readUtf8StripBom(resultPath));
          if (current.status === 'passed') {
            current.status = 'failed';
            current.failureStage = 'evidence-validation';
            current.errorCode = 'INCOMPLETE_EVIDENCE_BUNDLE';
            current.errorMessage = reason;
            fs.writeFileSync(resultPath, `${JSON.stringify(current, null, 2)}\n`, 'utf8');
          }
        } catch {
          writeDiagnosticResult(outDir, {
            ...opts,
            failureStage: 'evidence-validation',
            errorCode: 'INVALID_RESULT_JSON',
            errorMessage: reason,
          });
        }
      } else {
        writeDiagnosticResult(outDir, {
          ...opts,
          failureStage: 'evidence-validation',
          errorCode: 'MISSING_RESULT_JSON',
          errorMessage: reason,
        });
      }
      exitCode = 1;
      return;
    }

    appendScenarioLog(outDir, `PASS complete Windows GUI evidence validated at ${outDir}`);
  } finally {
    if (loopbackStub) {
      await loopbackStub.stop();
    }
    if (exitCode !== 0) {
      process.exitCode = exitCode;
    }
  }
}

await main();
