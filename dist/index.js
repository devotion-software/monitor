/**
 * @devotion/monitor: a status endpoint for Devotion apps, read by the
 * monitoring page in the devotion.software admin.
 *
 * Anyone gets `{ ok, status }`. A request with `Authorization: Bearer <token>`
 * also gets the app's version, commit, uptime and each check's result.
 */
/** The format version, so the dashboard can tell this response apart from a plain `{ ok: true }`. */
export const FORMAT = 'devotion-monitor/1';
const startedAt = new Date();
// Read through globalThis so the library needs no Node types and runs anywhere.
const proc = globalThis.process;
const env = (name) => proc?.env?.[name] || undefined;
function runtimeName() {
    const g = globalThis;
    if (g.Bun)
        return `bun ${g.Bun.version}`;
    if (g.Deno)
        return `deno ${g.Deno.version.deno}`;
    if (proc?.versions?.node)
        return `node ${proc.versions.node}`;
    return 'unknown';
}
function errorMessage(err) {
    const msg = err instanceof Error ? err.message : String(err);
    return msg.slice(0, 300);
}
async function runCheck(fn, critical, timeoutMs) {
    const start = performance.now();
    let timer;
    try {
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(`Timed out after ${timeoutMs} ms`)), timeoutMs);
        });
        const value = await Promise.race([Promise.resolve().then(fn), timeout]);
        const ms = Math.round(performance.now() - start);
        if (value === false)
            return { ok: false, critical, ms, error: 'Check returned false' };
        return typeof value === 'string' ? { ok: true, critical, ms, note: value.slice(0, 300) } : { ok: true, critical, ms };
    }
    catch (err) {
        return { ok: false, critical, ms: Math.round(performance.now() - start), error: errorMessage(err) };
    }
    finally {
        clearTimeout(timer);
    }
}
function timingSafeEqual(a, b) {
    const enc = new TextEncoder();
    const x = enc.encode(a);
    const y = enc.encode(b);
    let diff = x.length ^ y.length;
    for (let i = 0; i < Math.max(x.length, y.length); i++)
        diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
    return diff === 0;
}
export function createMonitor(options) {
    const timeoutMs = options.timeoutMs ?? 5000;
    const cacheMs = options.cacheMs ?? 5000;
    const checks = Object.entries(options.checks ?? {}).map(([name, c]) => typeof c === 'function' ? { name, run: c, critical: true } : { name, run: c.run, critical: c.critical !== false });
    const commit = options.commit ?? env('SOURCE_COMMIT') ?? env('GIT_COMMIT') ?? env('GITHUB_SHA') ?? env('COMMIT_SHA') ?? null;
    let cached = null;
    async function build() {
        const results = await Promise.all(checks.map((c) => runCheck(c.run, c.critical, timeoutMs)));
        const out = {};
        checks.forEach((c, i) => (out[c.name] = results[i]));
        const down = results.some((r) => !r.ok && r.critical);
        const status = down ? 'down' : results.some((r) => !r.ok) ? 'degraded' : 'ok';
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
    function report() {
        const now = Date.now();
        if (!cached || now - cached.at >= cacheMs) {
            const pending = build();
            cached = { at: now, report: pending };
            // A failed build shouldn't be reused.
            pending.catch(() => (cached = null));
        }
        return cached.report;
    }
    function isAuthorized(authorization) {
        const token = options.token ?? env('MONITOR_TOKEN');
        if (!token || !authorization)
            return false;
        const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
        return !!match && timingSafeEqual(match[1], token);
    }
    async function respond(authorization) {
        const full = await report();
        const body = isAuthorized(authorization)
            ? { format: FORMAT, ...full }
            : { ok: full.ok, status: full.status };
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
    async function handler(request) {
        const r = await respond(request.headers.get('authorization'));
        return new Response(request.method === 'HEAD' ? null : r.body, { status: r.status, headers: r.headers });
    }
    return { report, isAuthorized, respond, handler };
}
