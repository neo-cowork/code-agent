import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { WINDOWS_SHELL_ENCODING_PRELUDE } from '../../src/host/tools/shell/platformShell';

const resident = readFileSync('src-tauri/src/resident_host_windows.rs', 'utf8');
const main = readFileSync('src-tauri/src/main.rs', 'utf8');
const daemon = readFileSync('src/host/services/daemon/daemonLock.ts', 'utf8');
const pipe = 'if ([Console]::IsOutputRedirected) { $writer = [IO.StreamWriter]::new([Console]::OpenStandardOutput(), [Text.UTF8Encoding]::new($false)); $writer.AutoFlush = $true } else { ';
const prefix = `${pipe}${WINDOWS_SHELL_ENCODING_PRELUDE}; $writer = [Console]::Out }; $ProgressPreference='SilentlyContinue'; `;

it('shares the shell UTF-8 prelude and silences PowerShell progress', () => {
  expect(resident).toContain(`const WINDOWS_PROBE_PREFIX: &str = "${prefix}";`);
});

it('prefixes the Rust identity probe before the CIM query', () => {
  const body = resident.split('fn windows_identity_probe_script(')[1].split('\n}')[0];
  expect(body).toContain('"{WINDOWS_PROBE_PREFIX}$p = Get-CimInstance');
});

it('prefixes the Rust command-line probe before the CIM query', () => {
  const body = main.split('fn windows_process_command_line(')[1].split('\n}')[0];
  expect(body).toMatch(/format!\(\s*"\{\}\$p = Get-CimInstance[\s\S]*?",\s*resident_host_windows::WINDOWS_PROBE_PREFIX\s*\)/);
});

it('matches the Rust identity test literal to the daemon script for pid 4242', () => {
  const template = daemon.split('function windowsIdentityProbeScript(')[1].split('`')[1];
  const script = template.replace('${WINDOWS_SHELL_ENCODING_PRELUDE}', WINDOWS_SHELL_ENCODING_PRELUDE)
    .replace('${pid}', '4242');
  expect(script.startsWith(prefix)).toBe(true);
  const helper = readFileSync('scripts/acceptance/windows-realrun/invoke-windows-resident-host-helpers.ps1', 'utf8');
  const probe = helper.match(/\$probeScript = '(.*)'/u)?.[1];
  expect(probe?.replace("' + $TargetPid + '", '4242').replaceAll("''", "'")).toBe(script);
  // Join Rust string continuations before comparing the escaped literal.
  const test = resident.split('fn probe_script_matches_daemon_lock_ts()')[1].split('\n    }')[0];
  expect(test.replace(/\\\r?\n\s*/g, '')).toContain(JSON.stringify(script));
});

it('writes redirected probes as BOM-free UTF-8 without setting a console code page', () => {
  expect(resident).toContain(`const WINDOWS_PROBE_PREFIX: &str = "${pipe}${WINDOWS_SHELL_ENCODING_PRELUDE}`);
  expect(daemon).toContain(`return \`${pipe}`);
  expect(daemon).toContain("$writer.WriteLine($p.CreationDate.ToUniversalTime().ToString('o') + ' ' + $p.CommandLine)");
  expect(resident).toContain("$writer.WriteLine($p.CreationDate.ToUniversalTime().ToString('o') + ' ' + $p.CommandLine)");
  expect(main).toContain('$writer.WriteLine($p.CommandLine)');
});
