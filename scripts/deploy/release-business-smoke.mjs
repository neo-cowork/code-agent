// Read-only checks. Never run a downloaded executable or log raw GUI / database output.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const oss = 'https://agent-neo-releases.oss-cn-shanghai.aliyuncs.com';
const digest = data => createHash('sha256').update(data).digest('hex');
const run = (cmd, args, input) => execFileSync(cmd, args, {
  timeout: 30000, input, maxBuffer: 32 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'],
});
function requireCheck(ok, code) {
  if (!ok) throw new Error(code);
}

async function download(url, limit) {
  const runId = process.env.NEO_DEPLOY_SMOKE_RUN;
  const headers = runId && /^\d+$/.test(runId) ? { 'User-Agent': 'NeoDeploySmoke/' + runId } : {};
  const response = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(60000) });
  requireCheck(response.ok, 'HTTP');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    requireCheck(size <= limit, 'oversize');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function inspectArchive(data, arch) {
  const dir = mkdtempSync(join(tmpdir(), 'neo-smoke-'));
  try {
    const binary = join(dir, 'whisper-cli');
    const member = './bin/whisper-cli';
    const files = run('/usr/bin/tar', ['-tzf', '-'], data).toString().split('\n');
    requireCheck(files.filter(name => name === member).length === 1, 'archive');
    writeFileSync(binary, run('/usr/bin/tar', ['-xzOf', '-', member], data), { mode: 0o600 });
    run('/usr/bin/lipo', [binary, '-verify_arch', arch === 'x64' ? 'x86_64' : arch]);
    run('/usr/bin/codesign', ['--verify', '--strict', '-R=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists', binary]);
    const result = spawnSync('/usr/bin/codesign', ['-d', '--verbose=4', binary], { encoding: 'utf8', timeout: 10000 });
    const team = result.stderr?.match(/^TeamIdentifier=([A-Z0-9]{10})$/m)?.[1];
    requireCheck(result.status === 0 && team && /^Authority=Developer ID Application:/m.test(result.stderr)
      && /flags=.*runtime/.test(result.stderr) && /^Timestamp=.+/m.test(result.stderr), 'signature');
    return team;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function whisper(version, arch, get = download, inspect = inspectArchive) {
  requireCheck(/^\d+\.\d+\.\d+$/.test(version) && ['arm64', 'x64'].includes(arch), 'target');
  const root = `${oss}/v${version}/runtime-assets`;
  const platform = 'darwin-' + arch;
  const url = `${root}/runtime-assets-manifest-${platform}.json`;
  const update = JSON.parse(await get('https://agentneo.vercel.app/api/update?action=check&platform=darwin&channel=stable&version=0.0.0&arch=' + arch, 1024 * 1024));
  requireCheck(update.success === true && update.latestVersion === version && update.runtimeAssets?.manifestUrl === url, 'wrong_release');
  const raw = await get(url, 1024 * 1024);
  requireCheck(digest(raw) === update.runtimeAssets.manifestSha256, 'manifest_integrity');
  const { payload } = JSON.parse(raw);
  requireCheck(payload.kind === 'agent_neo_runtime_assets' && payload.appVersion === version && payload.platform === platform, 'wrong_manifest');
  const matches = payload.assets.filter(a => a.id === 'whisper-cli');
  const archive = `${root}/whisper-cli-${platform}-${version}.tar.gz`;
  requireCheck(matches.length === 1 && matches[0].archiveFile === archive && matches[0].platform === platform, 'wrong_asset');
  const data = await get(archive, 64 * 1024 * 1024);
  requireCheck(matches[0].archiveBytes === data.length && matches[0].archiveSha256 === digest(data), 'asset_integrity');
  const team = inspect(data, arch);
  return { platform, team, sha256: digest(data) };
}

// Read only the Chinese usage section of an already open, authorized production window.
export function compareCard(tree, rows, today) {
  const section = tree.split('heading 云端评估用量');
  requireCheck(section.length === 2 && /text 管理员/.test(section[0]), 'wrong_screen');
  const body = section[1].split(/\d+ heading /)[0];
  requireCheck(!body.includes('重试'), 'unavailable');
  const empty = body.includes('近 14 天没有云端评估调用。');
  const rendered = [...body.matchAll(/\brow (\d{4}-\d\d-\d\d) ([\d,]+) \$(\d+\.\d{4}) \d[\d,]*\s*$/gm)];
  // AX can expose the table header as a row too. Only date-bearing rows are data.
  requireCheck((body.match(/\brow [^\n]*\d{4}-\d{2}-\d{2}/g) || []).length === rendered.length, 'row_format');
  requireCheck(rows.length <= 14 && rows.length === rendered.length && empty === !rows.length, 'row_count');
  if (empty) {
    requireCheck(!body.includes('今天调用') && !body.includes('每日用量'), 'stale_totals');
    return;
  }
  const first = new Date(Date.parse(today) - 13 * 86400000).toISOString().slice(0, 10);
  requireCheck(body.includes('近 14 天每日用量（UTC）'), 'window');
  for (const [i, [day, calls, cost]] of rows.entries()) {
    requireCheck(day >= first && day <= today && (!i || day < rows[i-1][0])
      && /^\d+$/.test(calls) && /^\d+(\.\d+)?$/.test(cost)
      && rendered[i][1] === day && rendered[i][2].replaceAll(',', '') === calls
      && rendered[i][3] === Number(cost).toFixed(4), 'daily_mismatch');
  }
  const [, calls, cost] = rows[0][0] === today ? rows[0] : [today, '0', '0'];
  const totals = body.match(/今天调用（UTC）\s+\d+ text ([\d,]+)\s+\d+ text 今天预估费用\s+\d+ text \$(\d+\.\d{4})\s/);
  requireCheck(totals && totals[1].replaceAll(',', '') === calls && totals[2] === Number(cost).toFixed(4), 'subtotal');
}

function usage(version) {
  const app = '/Applications/Agent Neo.app';
  const installed = run('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', app + '/Contents/Info.plist']).toString().trim();
  requireCheck(installed === version, 'wrong_app_version');
  const snapshot = JSON.parse(run('orca', ['computer','get-app-state','--app','com.linchen.code-agent','--no-screenshot','--json']));
  requireCheck(snapshot.ok && !snapshot.result.snapshot.truncation?.truncated, 'incomplete_window');
  const tree = snapshot.result.snapshot.treeText;
  const pid = tree.match(/^App=com\.linchen\.code-agent \(pid (\d+)\)/)?.[1];
  requireCheck(pid, 'missing_pid');
  const identity = run('/usr/bin/osascript', ['-l', 'JavaScript', '-e',
    `ObjC.import("AppKit"); const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}); app.bundleURL.path.js`,
  ]).toString().trim();
  requireCheck(identity === app, 'wrong_process');
  const sql = "begin read only; set local role neo_usage_reader; select day,calls,est_cost_usd from neo_acceptance.jev_daily order by day desc; rollback;";
  const data = run('psql', ['-X','-w','-qAt','-v','ON_ERROR_STOP=1','-d','service=neo_usage_reader','-c',sql]).toString().trim();
  const rows = data ? data.split('\n').map(line => line.split('|')) : [];
  compareCard(tree, rows, new Date().toISOString().slice(0,10));
  return { days: rows.length };
}

export async function smoke(version, scope, probe = whisper, readCard = usage) {
  requireCheck(/^\d+\.\d+\.\d+$/.test(version) && ['assets','usage'].includes(scope), 'target');
  const report = { version, scope, at: new Date().toISOString(), status: 'FAIL', checks: {} };
  if (scope === 'usage') {
    report.status = 'BLOCKED';
    try {
      report.checks['jev-usage'] = readCard(version);
      report.status = 'PASS';
    } catch (error) {
      if (['unavailable','row_format','row_count','stale_totals','window','daily_mismatch','subtotal'].includes(error.message)) {
        report.status = 'FAIL';
        report.reason = error.message;
      } else report.reason = 'verified_window_or_restricted_report_missing';
    }
    return report;
  }
  for (const arch of ['arm64','x64']) {
    try {
      report.checks[arch] = await probe(version, arch);
    } catch (error) {
      const codes = ['HTTP','oversize','wrong_release','manifest_integrity','wrong_manifest','wrong_asset','asset_integrity','archive','signature'];
      report.checks[arch] = { failed: true, reason: codes.includes(error.message) ? error.message : 'download_or_native_check' };
    }
  }
  const { arm64, x64 } = report.checks;
  if (arm64.team && arm64.team === x64.team) report.status = 'PASS';
  report.pending = ['jev-usage', 'whisper-install-and-transcribe'];
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.env.GITHUB_ACTIONS === 'true') {
    requireCheck(process.env.GITHUB_EVENT_NAME === 'workflow_run' && process.argv[3] === 'assets'
      && /^\d+$/.test(process.env.GITHUB_RUN_ID || '')
      && process.env.NEO_DEPLOY_SMOKE_RUN === process.env.GITHUB_RUN_ID, 'not_release_smoke');
  }
  const result = await smoke(process.argv[2], process.argv[3]);
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.status === 'PASS' ? 0 : result.status === 'BLOCKED' ? 2 : 1;
}
