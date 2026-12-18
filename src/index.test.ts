import { describe, expect, test } from 'bun:test';
import { FORMAT, createMonitor } from './index.ts';

const auth = 'Bearer secret-token';

async function call(m: ReturnType<typeof createMonitor>, authorization?: string) {
  const res = await m.handler(new Request('http://x/health', { headers: authorization ? { authorization } : {} }));
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

describe('createMonitor', () => {
  test('with no checks it is ok', async () => {
    const { status, body } = await call(createMonitor({ app: 'test', token: 'secret-token' }));
    expect(status).toBe(200);
    expect(body).toEqual({ ok: true, status: 'ok' });
  });

  test('details are only shown with the right token', async () => {
    const m = createMonitor({ app: 'test', version: '1.2.3', commit: 'abc', token: 'secret-token', checks: { db: () => true } });
    expect(Object.keys((await call(m)).body)).toEqual(['ok', 'status']);
    expect(Object.keys((await call(m, 'Bearer wrong')).body)).toEqual(['ok', 'status']);

    const { body } = await call(m, auth);
    expect(body.format).toBe(FORMAT);
    expect(body.app).toBe('test');
    expect(body.version).toBe('1.2.3');
    expect(body.commit).toBe('abc');
    expect(body.checks.db.ok).toBe(true);
    expect(typeof body.uptimeSeconds).toBe('number');
  });

  test('without a token configured, details are never shown', async () => {
    const saved = process.env.MONITOR_TOKEN;
    delete process.env.MONITOR_TOKEN;
    try {
      const m = createMonitor({ app: 'test' });
      expect(m.isAuthorized('Bearer ')).toBe(false);
      expect(m.isAuthorized('Bearer anything')).toBe(false);
    } finally {
      if (saved !== undefined) process.env.MONITOR_TOKEN = saved;
    }
  });

  test('a failing critical check is down with a 503', async () => {
    const m = createMonitor({
      app: 'test',
      token: 'secret-token',
      checks: {
        db: () => {
          throw new Error('connection refused');
        }
      }
    });
    const { status, body } = await call(m, auth);
    expect(status).toBe(503);
    expect(body.ok).toBe(false);
    expect(body.status).toBe('down');
    expect(body.checks.db.error).toBe('connection refused');
  });

  test('a failing non-critical check is degraded but still 200', async () => {
    const m = createMonitor({
      app: 'test',
      token: 'secret-token',
      checks: { db: () => 'fine', redis: { run: async () => false, critical: false } }
    });
    const { status, body } = await call(m, auth);
    expect(status).toBe(200);
    expect(body.status).toBe('degraded');
    expect(body.checks.db.note).toBe('fine');
    expect(body.checks.redis.ok).toBe(false);
  });

  test('slow checks time out', async () => {
    const m = createMonitor({
      app: 'test',
      token: 'secret-token',
      timeoutMs: 20,
      checks: { slow: () => new Promise((r) => setTimeout(r, 500)) }
    });
    const { body } = await call(m, auth);
    expect(body.checks.slow.ok).toBe(false);
    expect(body.checks.slow.error).toContain('Timed out');
  });

  test('results are cached', async () => {
    let runs = 0;
    const m = createMonitor({ app: 'test', cacheMs: 1000, checks: { count: () => void runs++ } });
    await Promise.all([m.report(), m.report(), m.report()]);
    expect(runs).toBe(1);
  });

  test('respond() works for frameworks without Fetch handlers', async () => {
    const m = createMonitor({ app: 'test', token: 'secret-token' });
    const r = await m.respond('bearer secret-token');
    expect(r.status).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(JSON.parse(r.body).app).toBe('test');
  });
});
