/**
 * @devotion/monitor: a status endpoint for Devotion apps, read by the
 * monitoring page in the devotion.software admin.
 *
 * Anyone gets `{ ok, status }`. A request with `Authorization: Bearer <token>`
 * also gets the app's version, commit, uptime and each check's result.
 */

/** A check passes unless it throws, rejects or returns `false`. A string it returns is shown as a note. */
export type CheckFn = () => unknown | Promise<unknown>;

export interface CheckOptions {
  run: CheckFn;
  /** When false, a failure makes the app `degraded` (still HTTP 200) instead of `down`. Default true. */
  critical?: boolean;
}

export interface MonitorOptions {
  /** Short app id, e.g. `wrappy`. */
  app: string;
  /** Release version, e.g. from package.json. */
  version?: string;
  /** Git commit the build came from. Defaults to common CI and Coolify variables. */
  commit?: string;
  /** Token that unlocks the detailed response. Defaults to `process.env.MONITOR_TOKEN`. Unset: details are never shown. */
  token?: string;
  checks?: Record<string, CheckFn | CheckOptions>;
  /** A check that takes longer than this fails. Default 5000 ms. */
  timeoutMs?: number;
  /** Results are reused for this long, so a flood of requests can't flood the database. Default 5000 ms. */
  cacheMs?: number;
}

export type Status = 'ok' | 'degraded' | 'down';

export interface CheckResult {
  ok: boolean;
  critical: boolean;
  ms: number;
  note?: string;
  error?: string;
}

export interface PublicReport {
  ok: boolean;
  status: Status;
}

export interface Report extends PublicReport {
  app: string;
  version: string | null;
  commit: string | null;
  startedAt: string;
  uptimeSeconds: number;
  runtime: string;
  checkedAt: string;
  checks: Record<string, CheckResult>;
}

/** The format version, so the dashboard can tell this response apart from a plain `{ ok: true }`. */
export const FORMAT = 'devotion-monitor/1';

const startedAt = new Date();

// Read through globalThis so the library needs no Node types and runs anywhere.
const proc = (globalThis as { process?: { env?: Record<string, string | undefined>; versions?: { node?: string } } }).process;
const env = (name: string): string | undefined => proc?.env?.[name] || undefined;

function runtimeName(): string {
  const g = globalThis as { Bun?: { version: string }; Deno?: { version: { deno: string } } };
  if (g.Bun) return `bun ${g.Bun.version}`;
  if (g.Deno) return `deno ${g.Deno.version.deno}`;
  if (proc?.versions?.node) return `node ${proc.versions.node}`;
  return 'unknown';
}

function errorMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.slice(0, 300);
}

async function runCheck(fn: CheckFn, critical: boolean, timeoutMs: number): Promise<CheckResult> {
  const start = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out after ${timeoutMs} ms`)), timeoutMs);
    });
    const value = await Promise.race([Promise.resolve().then(fn), timeout]);
    const ms = Math.round(performance.now() - start);
    if (value === false) return { ok: false, critical, ms, error: 'Check returned false' };
    return typeof value === 'string' ? { ok: true, critical, ms, note: value.slice(0, 300) } : { ok: true, critical, ms };
  } catch (err) {
    return { ok: false, critical, ms: Math.round(performance.now() - start), error: errorMessage(err) };
  } finally {
    clearTimeout(timer);
  }
}

function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export interface Monitor {
  /** Runs (or reuses) the checks and returns the full report. */
  report(): Promise<Report>;
  /** Whether an `Authorization` header value carries the monitor token. */
  isAuthorized(authorization: string | null | undefined): boolean;
  /** The response for a request: `{ status, headers, body }`, for frameworks without Fetch-style handlers. */
  respond(authorization: string | null | undefined): Promise<{ status: number; headers: Record<string, string>; body: string }>;
  /** A Fetch-API handler: works with Bun.serve, SvelteKit `+server.ts`, Hono, Deno and others. */
  handler: (request: Request) => Promise<Response>;
}

export function createMonitor(options: MonitorOptions): Monitor {
  const timeoutMs = options.timeoutMs ?? 5000;
  const cacheMs = options.cacheMs ?? 5000;
  const checks = Object.entries(options.checks ?? {}).map(([name, c]) =>
    typeof c === 'function' ? { name, run: c, critical: true } : { name, run: c.run, critical: c.critical !== false }
  );
  const commit =
    options.commit ?? env('SOURCE_COMMIT') ?? env('GIT_COMMIT') ?? env('GITHUB_SHA') ?? env('COMMIT_SHA') ?? null;

  let cached: { at: number; report: Promise<Report> } | null = null;

  async function build(): Promise<Report> {
    const results = await Promise.all(checks.map((c) => runCheck(c.run, c.critical, timeoutMs)));
    const out: Record<string, CheckResult> = {};
    checks.forEach((c, i) => (out[c.name] = results[i]!));
    const down = results.some((r) => !r.ok && r.critical);
    const status: Status = down ? 'down' : results.some((r) => !r.ok) ? 'degraded' : 'ok';
    const now = new Date();
    return {
      ok: !down,
      status,
      app: options.app,
      version: options.version ?? null,
      commit,
      startedAt: startedAt.toISOString(),
      uptimeSeconds: Math.round((now.getTime() - startedAt.getTime()) / 1000),
      runtime: runtimeName(),
      checkedAt: now.toISOString(),
      checks: out
    };
  }

  function report(): Promise<Report> {
    const now = Date.now();
    if (!cached || now - cached.at >= cacheMs) {
      const pending = build();
      cached = { at: now, report: pending };
      // A failed build shouldn't be reused.
      pending.catch(() => (cached = null));
    }
    return cached.report;
  }

  function isAuthorized(authorization: string | null | undefined): boolean {
    const token = options.token ?? env('MONITOR_TOKEN');
    if (!token || !authorization) return false;
    const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
    return !!match && timingSafeEqual(match[1]!, token);
  }

  async function respond(authorization: string | null | undefined) {
    const full = await report();
    const body = isAuthorized(authorization)
      ? { format: FORMAT, ...full }
      : ({ ok: full.ok, status: full.status } satisfies PublicReport);
    return {
      status: full.ok ? 200 : 503,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'x-robots-tag': 'noindex'
      },
      body: JSON.stringify(body)
    };
  }

  async function handler(request: Request): Promise<Response> {
    const r = await respond(request.headers.get('authorization'));
    return new Response(request.method === 'HEAD' ? null : r.body, { status: r.status, headers: r.headers });
  }

  return { report, isAuthorized, respond, handler };
}
