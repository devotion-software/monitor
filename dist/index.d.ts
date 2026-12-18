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
export declare const FORMAT = "devotion-monitor/1";
export interface Monitor {
    /** Runs (or reuses) the checks and returns the full report. */
    report(): Promise<Report>;
    /** Whether an `Authorization` header value carries the monitor token. */
    isAuthorized(authorization: string | null | undefined): boolean;
    /** The response for a request: `{ status, headers, body }`, for frameworks without Fetch-style handlers. */
    respond(authorization: string | null | undefined): Promise<{
        status: number;
        headers: Record<string, string>;
        body: string;
    }>;
    /** A Fetch-API handler: works with Bun.serve, SvelteKit `+server.ts`, Hono, Deno and others. */
    handler: (request: Request) => Promise<Response>;
}
export declare function createMonitor(options: MonitorOptions): Monitor;
