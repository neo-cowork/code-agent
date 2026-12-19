// ============================================================================
// Did Mac Mail hear from an account's mail server while the read waited after the sync commands?
// ----------------------------------------------------------------------------
// Mail answers `synchronize` / `check for new mail` with "ok" even when it cannot reach the server
// (offline, connection cut), and its scripting has no last-sync time, so a recent message in the inbox
// cannot tell a refresh that happened from one that did not. The outside evidence used here is Mail's
// own network sockets: `nettop` lists each of Mail's TCP connections with the bytes it has received.
// Sampled before the sync commands and again after the wait, an account has heard from its server when
// a connection to that server received bytes in between (or opened in between and received bytes).
// Attribution: by the account's port (from Mail's account settings); when another enabled account uses
// the same port, the remote address must also be one the account's server name resolves to. Mail traffic
// through a local proxy (a connection to this Mac itself) is only attributed when one account is enabled.
// Anything that cannot be sampled or attributed counts as no evidence: the read stays unconfirmed.
// ============================================================================

import { execFile } from 'child_process';
import { lookup } from 'dns/promises';
import { promisify } from 'util';
import { MAIL_APP_SYNC } from '../../../shared/constants';

const execFileAsync = promisify(execFile);

interface MailConnection {
  remoteAddress: string;
  remotePort: number;
  bytesIn: number;
}

/** Mail's TCP connections at one moment, keyed by nettop's connection line (protocol + local + remote). */
type MailConnectionSample = Map<string, MailConnection>;

/** An enabled Mail account's incoming server, as Mail's account settings name it. */
export interface MailAccountServer {
  name: string;
  server: string;
  port: number;
}

const LOOPBACK = /^(?:127\.|::1$|::ffff:127\.)/;

function withTimeout<T>(work: Promise<T>, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), MAIL_APP_SYNC.CONNECTION_SAMPLE_TIMEOUT_MS);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** "198.18.0.12:993" or "2a00:1450::6d.993": nettop puts the port after the last ':' or '.'. */
function splitEndpoint(endpoint: string): { address: string; port: number } | undefined {
  const match = endpoint.trim().match(/^\[?(.+?)\]?[.:](\d+)$/);
  return match ? { address: match[1].toLowerCase(), port: Number(match[2]) } : undefined;
}

function parseSample(output: string): MailConnectionSample {
  const sample: MailConnectionSample = new Map();
  const lines = output.split('\n').map((line) => line.trim()).filter(Boolean);
  const header = (lines.shift() ?? '').split(',');
  const bytesColumn = header.indexOf('bytes_in');
  if (bytesColumn < 0) return sample;
  for (const line of lines) {
    const columns = line.split(',');
    if (!/^tcp[46]\s/.test(columns[0] ?? '')) continue;
    const remote = splitEndpoint(columns[0].split('<->')[1] ?? '');
    const bytesIn = Number(columns[bytesColumn]);
    if (remote && Number.isFinite(bytesIn)) sample.set(columns[0], { remoteAddress: remote.address, remotePort: remote.port, bytesIn });
  }
  return sample;
}

/** Mail's TCP connections right now; an empty map when Mail is not running, undefined when nettop failed. */
export async function sampleMailConnections(): Promise<MailConnectionSample | undefined> {
  try {
    const { stdout } = await execFileAsync('nettop', ['-L', '1', '-n', '-m', 'tcp', '-p', 'Mail', '-J', 'bytes_in', '-x'], {
      timeout: MAIL_APP_SYNC.CONNECTION_SAMPLE_TIMEOUT_MS,
    });
    return parseSample(String(stdout));
  } catch {
    return undefined;
  }
}

async function serverAddresses(server: string): Promise<Set<string>> {
  const resolved = await withTimeout(lookup(server, { all: true }).catch(() => []), []);
  return new Set(resolved.map((entry) => entry.address.toLowerCase()));
}

/**
 * The target accounts that heard from their own server between the two samples. Without both samples
 * no account has evidence. `enabled` is every enabled account, so a shared port can be told apart.
 */
export async function accountsHeardFromServer(
  before: MailConnectionSample | undefined,
  after: MailConnectionSample | undefined,
  targets: readonly string[],
  enabled: readonly MailAccountServer[],
): Promise<Set<string>> {
  const heard = new Set<string>();
  if (!before || !after) return heard;
  const received = [...after].filter(([key, connection]) => connection.bytesIn > (before.get(key)?.bytesIn ?? 0)).map(([, connection]) => connection);
  for (const name of targets) {
    const account = enabled.find((item) => item.name === name);
    if (!account?.server || !account.port) continue;
    const sharedPort = enabled.some((other) => other.name !== name && other.port === account.port);
    const addresses = sharedPort ? await serverAddresses(account.server) : undefined;
    const fromServer = received.some((connection) => (
      connection.remotePort === account.port ? !addresses || addresses.has(connection.remoteAddress)
        : LOOPBACK.test(connection.remoteAddress) && enabled.length === 1
    ));
    if (fromServer) heard.add(name);
  }
  return heard;
}
