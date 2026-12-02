/**
 * Test-only network guard.
 *
 * The unit and local-integration suites must not depend on an external
 * service. A test that reaches one is either missing an injected client or is
 * testing the wrong thing: it will be slow, flaky and may fail in an offline
 * environment. This guard makes that mistake immediate and visible instead of
 * turning it into a timeout.
 *
 * Loopback traffic stays real, so tests may start their own HTTP server and
 * call it through `fetch` or `node:http`/`node:https`. Everything else is
 * refused, and the refusal is recorded so the test fails from the `afterEach`
 * hook even when production code catches the error (the Inspector client
 * deliberately converts every transport failure into an `unavailable`
 * assessment).
 *
 * Explicit live smoke tests opt in with both:
 *
 *   TLP_ALLOW_LIVE_NETWORK=1
 *   TLP_ALLOWED_NETWORK_HOSTS=trust-inspector.credimi.io
 *
 * The allowlist is exact host names, comma separated. Setting the flag without
 * naming a host allows nothing: the guard fails closed.
 */
/* The default import is the mutable CommonJS module object; the ESM namespace
   exported by `node:http` is read-only, so its `request` cannot be replaced. */
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { afterEach, beforeEach } from "vitest";

const GUARD_MARKER = Symbol.for("tlp.test.network-guard");
const LIVE_NETWORK_ENV = "TLP_ALLOW_LIVE_NETWORK";
const ALLOWED_HOSTS_ENV = "TLP_ALLOWED_NETWORK_HOSTS";

/** Values are URL plus the first frames that led to the attempt. */
const attempts: string[] = [];

function normaliseHostname(hostname: string): string {
  return hostname
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/, "$1");
}

export function isLoopbackHost(hostname: string): boolean {
  const host = normaliseHostname(hostname);
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "::1" ||
    /^127(?:\.\d{1,3}){3}$/.test(host)
  );
}

function allowedExternalHosts(): ReadonlySet<string> {
  return new Set(
    (process.env[ALLOWED_HOSTS_ENV] ?? "")
      .split(",")
      .map((entry) => normaliseHostname(entry))
      .filter((entry) => entry !== ""),
  );
}

/**
 * Whether this URL may leave the machine. Non-HTTP protocols are not network
 * access and are left to the caller; loopback is always real.
 */
export function isNetworkTargetAllowed(target: URL): boolean {
  if (target.protocol !== "http:" && target.protocol !== "https:") return true;
  if (isLoopbackHost(target.hostname)) return true;
  if (process.env[LIVE_NETWORK_ENV] !== "1") return false;
  return allowedExternalHosts().has(normaliseHostname(target.hostname));
}

export function networkGuardMessage(target: URL): string {
  return [
    `Unexpected external network access in a test: ${target.href}`,
    "Unit and local integration tests must inject a client or a controlled fetch implementation.",
    `For an explicit live smoke test set ${LIVE_NETWORK_ENV}=1 and name this host`,
    `(comma separated) in ${ALLOWED_HOSTS_ENV}.`,
  ].join(" ");
}

function recordAttempt(target: URL): void {
  const stack = new Error(networkGuardMessage(target)).stack ?? "";
  const frames = stack.split("\n").slice(2, 5).join("\n");
  attempts.push(`${target.href}\n${frames}`);
}

/** Throws, and records the attempt so the enclosing test fails even if caught. */
export function assertNetworkTargetAllowed(target: URL): void {
  if (isNetworkTargetAllowed(target)) return;
  recordAttempt(target);
  throw new Error(networkGuardMessage(target));
}

function targetFromHostPort(host: string, port: unknown): URL | null {
  const trimmed = host.trim();
  const bracketed =
    trimmed.includes(":") && !trimmed.startsWith("[")
      ? `[${trimmed}]`
      : trimmed;
  const suffix =
    port === undefined || port === null || port === ""
      ? ""
      : `:${String(port)}`;
  try {
    return new URL(`http://${bracketed}${suffix}`);
  } catch {
    return null;
  }
}

function targetFromUrlLike(value: unknown): URL | null {
  if (value instanceof URL) return value;
  if (typeof value === "string") {
    try {
      return new URL(value);
    } catch {
      return null;
    }
  }
  return null;
}

function targetFromOptions(value: unknown): URL | null {
  if (typeof value !== "object" || value === null) return null;
  const options = value as {
    0?: unknown;
    path?: unknown;
    socketPath?: unknown;
    hostname?: unknown;
    host?: unknown;
    port?: unknown;
  };
  /*
    Node's socket connect path may hand over the URL options as an array-like
    first element. Recurse before treating the wrapper as the options object.
  */
  if (
    !("socketPath" in options) &&
    !("path" in options) &&
    !("hostname" in options) &&
    !("host" in options) &&
    options[0] !== undefined
  )
    return targetFromOptions(options[0]);
  const host =
    typeof options.hostname === "string"
      ? options.hostname
      : typeof options.host === "string"
        ? options.host
        : null;
  /*
    No host means an IPC path or Node's default, which is loopback. A `path`
    may also be an HTTP request path, so it must not hide an explicit host.
  */
  if (host === null) return null;
  return targetFromHostPort(host, options.port);
}

function targetFromNetConnectArgs(args: readonly unknown[]): URL | null {
  const [first, second] = args;
  if (typeof first === "object" && first !== null)
    return targetFromOptions(first);
  if (typeof first === "number") {
    const host = typeof second === "string" ? second : "localhost";
    return targetFromHostPort(host, first);
  }
  /* A string first argument is a pipe path, not a host. */
  return null;
}

function targetFromRequestArgs(args: readonly unknown[]): URL | null {
  const [input, options] = args;
  const fromOptions = options === undefined ? null : targetFromOptions(options);
  if (fromOptions) return fromOptions;
  return targetFromUrlLike(input) ?? targetFromOptions(input);
}

type NodeRequest = (this: unknown, ...args: unknown[]) => http.ClientRequest;

function guardNodeRequest(original: NodeRequest): NodeRequest {
  return function guardedNodeRequest(
    this: unknown,
    ...args: unknown[]
  ): http.ClientRequest {
    const target = targetFromRequestArgs(args);
    if (target) assertNetworkTargetAllowed(target);
    return original.apply(this, args);
  };
}

type MarkedModule = { [GUARD_MARKER]?: true };

function installNodeGuard(module: typeof http | typeof https): void {
  const target = module as unknown as {
    request: NodeRequest;
    get: NodeRequest;
  };
  if ((target.request as unknown as MarkedModule)[GUARD_MARKER]) return;
  target.request = guardNodeRequest(target.request);
  target.get = guardNodeRequest(target.get);
  (target.request as unknown as MarkedModule)[GUARD_MARKER] = true;
}

type SocketConnect = (this: unknown, ...args: unknown[]) => unknown;

function installSocketGuard(): void {
  const prototype = net.Socket.prototype as unknown as {
    connect: SocketConnect;
  } & MarkedModule;
  if (prototype[GUARD_MARKER]) return;
  const original = prototype.connect;
  prototype.connect = function guardedSocketConnect(
    this: unknown,
    ...args: unknown[]
  ): unknown {
    const target = targetFromNetConnectArgs(args);
    if (target) assertNetworkTargetAllowed(target);
    return original.apply(this, args);
  };
  prototype[GUARD_MARKER] = true;
}

function installFetchGuard(): void {
  const current = globalThis.fetch;
  const marked = current as unknown as MarkedModule;
  if (marked[GUARD_MARKER]) return;
  const guarded = function guardedFetch(
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ): Promise<Response> {
    const target = targetFromUrlLike(input);
    if (target) assertNetworkTargetAllowed(target);
    return current(input, init);
  } as typeof fetch;
  (guarded as unknown as MarkedModule)[GUARD_MARKER] = true;
  globalThis.fetch = guarded;
}

installFetchGuard();
installNodeGuard(http);
installNodeGuard(https);
installSocketGuard();

beforeEach(() => {
  attempts.length = 0;
});

afterEach(() => {
  if (attempts.length === 0) return;
  const recorded = attempts.splice(0).join("\n\n");
  throw new Error(
    `Unexpected external network access in tests.\n\n${recorded}`,
  );
});
