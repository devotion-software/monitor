# @devotion/monitor

A small status endpoint for Devotion Software apps. The monitoring page in the
[devotion.software](https://github.com/devotion-software/website) admin checks it
every minute, shows each app's health, and alerts when one goes down.

No dependencies. It works in Bun, Node and Deno, and with any framework.

## What it returns

Anyone who calls the endpoint gets only:

```json
{ "ok": true, "status": "ok" }
```

A request with `Authorization: Bearer <MONITOR_TOKEN>` also gets the details:

```json
{
  "format": "devotion-monitor/1",
  "ok": true,
  "status": "degraded",
  "app": "availabliss",
  "version": "1.4.0",
  "commit": "9f2c1e0",
  "startedAt": "2026-12-18T09:00:00.000Z",
  "uptimeSeconds": 3600,
  "runtime": "bun 1.4.2",
  "checkedAt": "2026-12-18T10:00:00.000Z",
  "checks": {
    "db": { "ok": true, "critical": true, "ms": 3 },
    "redis": { "ok": false, "critical": false, "ms": 5000, "error": "Timed out after 5000 ms" }
  }
}
```

- **`ok`** (HTTP 200) when every critical check passes, otherwise HTTP 503.
- **`status`**: `ok`, `degraded` (a non-critical check failed) or `down`.
- A check fails if it throws, rejects, returns `false`, or takes longer than
  `timeoutMs` (5 s). A string it returns is shown as a note.
- Results are reused for 5 seconds, so hammering the endpoint can't hammer the database.

## Install

It's installed straight from GitHub, so there's nothing to publish:

```sh
bun add github:devotion-software/monitor#v1.0.0
```

Set `MONITOR_TOKEN` in the app's environment to a long random string
(`openssl rand -hex 32`). Put the same token on the project in the admin
monitor. Without it, the endpoint still answers but never shows details.

## Use

```ts
import { createMonitor } from '@devotion/monitor';
import pkg from '../package.json';

export const monitor = createMonitor({
  app: 'wrappy',
  version: pkg.version,
  checks: {
    db: () => db.execute(sql`select 1`),
    // Not critical: if it fails the app is "degraded", still HTTP 200.
    redis: { run: () => redis.ping(), critical: false }
  }
});
```

The commit is read from `SOURCE_COMMIT` (Coolify), `GIT_COMMIT`, `GITHUB_SHA` or
`COMMIT_SHA`, or pass `commit`. In Coolify, turn on **Include Source Commit in
Build** and pass `SOURCE_COMMIT` through to the running container.

### Bun.serve

```ts
Bun.serve({
  fetch(req) {
    if (new URL(req.url).pathname === '/health') return monitor.handler(req);
    // ...
  }
});
```

### SvelteKit

```ts
// src/routes/health/+server.ts
import { monitor } from '$lib/server/monitor';
export const GET = ({ request }) => monitor.handler(request);
```

### Hono

```ts
app.get('/health', (c) => monitor.handler(c.req.raw));
```

### Fastify, Express and other Node frameworks

```ts
app.get('/health', async (req, reply) => {
  const r = await monitor.respond(req.headers.authorization);
  reply.code(r.status).headers(r.headers).send(r.body);
});
```

## Develop

```sh
bun install
bun test
bun run check
bun run build   # writes dist/, which is committed so git installs need no build step
```

To release, bump `version` in `package.json`, run `bun run build`, commit, and tag
`vX.Y.Z`.
