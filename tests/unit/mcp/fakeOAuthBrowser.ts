// 受控假浏览器：把 /authorize 响应、302 跳转与回环 callback 响应拆成可断言的阶段。
// 只记录端点、状态、端口与查询键，不记录 code/state/client 凭据的值。

export type FakeOAuthBrowserBehavior =
  | { kind: 'follow-redirect' }
  | { kind: 'stop-before-callback' }
  | { kind: 'transport-error'; message: string; causeCode: string }
  | { kind: 'stall' };

export interface FakeOAuthBrowserErrorObservation {
  name: string;
  message: string;
  causeName?: string;
  causeMessage?: string;
  causeCode?: string;
}

export interface SanitizedAuthorizationUrl {
  origin: string;
  pathname: string;
  queryKeys: string[];
  scope: string;
  redirectUri?: string;
  redirectUriPort?: number;
  statePresent: boolean;
  clientIdPresent: boolean;
}

export interface SanitizedRedirectUrl {
  origin: string;
  pathname: string;
  port?: number;
  queryKeys: string[];
  matchesAuthorizationRedirectUri: boolean;
}

export interface FakeOAuthBrowserProgress {
  owner: string;
  sequence: number;
  authorizationUrl: SanitizedAuthorizationUrl;
  furthestStage: 'authorization-request' | 'authorization-response' | 'redirect-observed' | 'callback-response';
  authorizationStatus?: number;
  authorizationError?: FakeOAuthBrowserErrorObservation;
  redirect?: SanitizedRedirectUrl;
  callbackReceived: boolean;
  callbackStatus?: number;
  callbackError?: FakeOAuthBrowserErrorObservation;
}

export type FakeOAuthBrowserOutcome =
  | 'callback-success'
  | 'authorization-http-error'
  | 'callback-http-error'
  | 'authorization-transport-error'
  | 'callback-transport-error'
  | 'missing-callback-redirect'
  | 'callback-skipped'
  | 'aborted';

export interface FakeOAuthBrowserCompletion {
  outcome: FakeOAuthBrowserOutcome;
  progress: FakeOAuthBrowserProgress;
}

export interface FakeOAuthBrowserAttempt {
  progress: FakeOAuthBrowserProgress;
  completion: Promise<FakeOAuthBrowserCompletion>;
  abort(): void;
}

interface MutableAttempt extends FakeOAuthBrowserAttempt {
  finish: (completion: FakeOAuthBrowserCompletion) => void;
}

let activeOwner = 'unowned';
let sequence = 0;
let queuedBehaviors: FakeOAuthBrowserBehavior[] = [];
const attempts: MutableAttempt[] = [];

export function beginFakeOAuthBrowserCase(owner: string): void {
  activeOwner = owner;
  queuedBehaviors = [];
}

export function queueFakeOAuthBrowserBehavior(behavior: FakeOAuthBrowserBehavior): void {
  queuedBehaviors.push(behavior);
}

export function fakeOAuthBrowserAttemptsFor(owner: string): FakeOAuthBrowserAttempt[] {
  return attempts.filter((attempt) => attempt.progress.owner === owner);
}

function sanitizeAuthorizationUrl(rawUrl: string): SanitizedAuthorizationUrl {
  const url = new URL(rawUrl);
  const redirectUri = url.searchParams.get('redirect_uri') ?? undefined;
  let redirectUriPort: number | undefined;
  if (redirectUri) {
    try {
      const parsed = new URL(redirectUri);
      redirectUriPort = parsed.port ? Number(parsed.port) : undefined;
    } catch {
      redirectUriPort = undefined;
    }
  }
  return {
    origin: url.origin,
    pathname: url.pathname,
    queryKeys: Array.from(new Set(url.searchParams.keys())).sort(),
    scope: url.searchParams.get('scope') ?? '',
    ...(redirectUri ? { redirectUri } : {}),
    ...(redirectUriPort !== undefined ? { redirectUriPort } : {}),
    statePresent: url.searchParams.has('state'),
    clientIdPresent: url.searchParams.has('client_id'),
  };
}

function sanitizeRedirectUrl(rawLocation: string, authorizationUrl: SanitizedAuthorizationUrl): SanitizedRedirectUrl {
  const url = new URL(rawLocation);
  const redirectUri = authorizationUrl.redirectUri ? new URL(authorizationUrl.redirectUri) : undefined;
  return {
    origin: url.origin,
    pathname: url.pathname,
    ...(url.port ? { port: Number(url.port) } : {}),
    queryKeys: Array.from(new Set(url.searchParams.keys())).sort(),
    matchesAuthorizationRedirectUri: redirectUri
      ? url.origin === redirectUri.origin && url.pathname === redirectUri.pathname
      : false,
  };
}

function describeError(error: unknown): FakeOAuthBrowserErrorObservation {
  if (!(error instanceof Error)) return { name: 'non-error', message: String(error) };
  const cause = error.cause;
  const causeError = cause instanceof Error ? cause : undefined;
  const causeRecord = typeof cause === 'object' && cause !== null ? cause as Record<string, unknown> : undefined;
  return {
    name: error.name,
    message: error.message,
    ...(causeError ? { causeName: causeError.name, causeMessage: causeError.message } : {}),
    ...(typeof causeRecord?.code === 'string' ? { causeCode: causeRecord.code } : {}),
  };
}

function injectedTransportError(behavior: { message: string; causeCode: string }): TypeError {
  const cause = Object.assign(new Error(`injected ${behavior.causeCode}`), { code: behavior.causeCode });
  return new TypeError(behavior.message, { cause });
}

function waitUntilAborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    signal.addEventListener('abort', () => {
      const error = new Error('fake browser fetch aborted');
      error.name = 'AbortError';
      reject(error);
    }, { once: true });
  });
}

export async function openFakeOAuthAuthorizationPage(rawUrl: string): Promise<void> {
  const behavior = queuedBehaviors.shift() ?? { kind: 'follow-redirect' as const };
  const controller = new AbortController();
  let finish!: (completion: FakeOAuthBrowserCompletion) => void;
  const completion = new Promise<FakeOAuthBrowserCompletion>((resolve) => { finish = resolve; });
  const progress: FakeOAuthBrowserProgress = {
    owner: activeOwner,
    sequence: ++sequence,
    authorizationUrl: sanitizeAuthorizationUrl(rawUrl),
    furthestStage: 'authorization-request',
    callbackReceived: false,
  };
  const attempt: MutableAttempt = {
    progress,
    completion,
    abort: () => controller.abort(),
    finish,
  };
  attempts.push(attempt);
  void runFakeBrowserFetch(attempt, behavior, rawUrl, controller.signal);
}

async function runFakeBrowserFetch(
  attempt: MutableAttempt,
  behavior: FakeOAuthBrowserBehavior,
  rawUrl: string,
  signal: AbortSignal,
): Promise<void> {
  const complete = (outcome: FakeOAuthBrowserOutcome) => {
    attempt.finish({ outcome, progress: { ...attempt.progress } });
  };
  try {
    if (behavior.kind === 'transport-error') throw injectedTransportError(behavior);
    if (behavior.kind === 'stall') await waitUntilAborted(signal);

    const authorizationResponse = await fetch(rawUrl, { redirect: 'manual', signal });
    attempt.progress.authorizationStatus = authorizationResponse.status;
    attempt.progress.furthestStage = 'authorization-response';
    if (authorizationResponse.status < 200 || authorizationResponse.status >= 400) {
      complete('authorization-http-error');
      return;
    }
    if (authorizationResponse.status < 300) {
      complete('missing-callback-redirect');
      return;
    }

    const location = authorizationResponse.headers.get('location');
    if (!location) {
      complete('missing-callback-redirect');
      return;
    }
    const redirectUrl = new URL(location, rawUrl).toString();
    attempt.progress.redirect = sanitizeRedirectUrl(redirectUrl, attempt.progress.authorizationUrl);
    attempt.progress.furthestStage = 'redirect-observed';
    if (behavior.kind === 'stop-before-callback') {
      complete('callback-skipped');
      return;
    }

    const callbackResponse = await fetch(redirectUrl, { redirect: 'manual', signal });
    attempt.progress.callbackReceived = true;
    attempt.progress.callbackStatus = callbackResponse.status;
    attempt.progress.furthestStage = 'callback-response';
    complete(callbackResponse.status >= 200 && callbackResponse.status < 300 ? 'callback-success' : 'callback-http-error');
  } catch (error) {
    const observation = describeError(error);
    if (observation.name === 'AbortError') {
      complete('aborted');
      return;
    }
    if (attempt.progress.authorizationStatus === undefined) {
      attempt.progress.authorizationError = observation;
      complete('authorization-transport-error');
      return;
    }
    attempt.progress.callbackError = observation;
    complete('callback-transport-error');
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitForFakeOAuthBrowserOpen(
  owner: string,
  attemptIndex: number,
  boundMs: number,
): Promise<FakeOAuthBrowserAttempt> {
  const deadline = Date.now() + boundMs;
  for (;;) {
    const owned = fakeOAuthBrowserAttemptsFor(owner);
    const attempt = owned[attemptIndex];
    if (attempt) return attempt;
    if (Date.now() >= deadline) {
      throw new Error(
        `fake browser authorization open was not observed within ${boundMs}ms `
        + `(owner=${owner} attemptIndex=${attemptIndex} ownedAttempts=${owned.length})`,
      );
    }
    await delay(5);
  }
}

export async function waitForFakeOAuthBrowserCompletion(
  attempt: FakeOAuthBrowserAttempt,
  boundMs: number,
): Promise<FakeOAuthBrowserCompletion> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      attempt.completion,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error('fake browser completion bound exceeded')), boundMs);
      }),
    ]);
  } catch (error) {
    attempt.abort();
    await attempt.completion.catch(() => undefined);
    const progress = attempt.progress;
    throw new Error(
      `fake browser authorization stalled within ${boundMs}ms bound `
      + `(stage=${progress.furthestStage} authorizationStatus=${progress.authorizationStatus ?? 'none'} `
      + `callbackReceived=${progress.callbackReceived} callbackStatus=${progress.callbackStatus ?? 'none'}): `
      + `${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}
