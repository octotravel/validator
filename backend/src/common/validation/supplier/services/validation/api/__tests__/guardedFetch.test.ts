import { createServer, IncomingHttpHeaders, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DestinationPolicy, ForbiddenDestinationError } from '../DestinationGuard';
import { createGuardedFetch, defaultGuardedFetch } from '../guardedFetch';

interface SeenRequest {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}

const lookup = async (): Promise<Array<{ address: string; family: number }>> => [
  { address: '93.184.216.34', family: 4 },
];
const strict: DestinationPolicy = { allowPrivate: false, lookup };
const lax: DestinationPolicy = { allowPrivate: true, lookup };

describe('createGuardedFetch', () => {
  let server: Server;
  let port: number;
  let seen: SeenRequest[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        seen.push({
          method: req.method ?? '',
          path: req.url ?? '',
          headers: req.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
        if (req.url === '/redirect') {
          res.writeHead(302, { Location: '/ok' });
          res.end();
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    seen = [];
  });

  it('blocks at connect time', async () => {
    const guardedFetch = createGuardedFetch(strict);

    await expect(guardedFetch(new Request(`https://localhost:${port}/ok`))).rejects.toThrow(ForbiddenDestinationError);
    expect(seen).toHaveLength(0);
  });

  it('blocks an IP literal', async () => {
    const guardedFetch = createGuardedFetch(strict);

    await expect(guardedFetch(new Request(`https://127.0.0.1:${port}/ok`))).rejects.toThrow(ForbiddenDestinationError);
    expect(seen).toHaveLength(0);
  });

  it('rejects http when strict', async () => {
    const guardedFetch = createGuardedFetch(strict);

    await expect(guardedFetch(new Request(`http://127.0.0.1:${port}/ok`))).rejects.toThrow(ForbiddenDestinationError);
    expect(seen).toHaveLength(0);
  });

  it('reaches a local server when allowed', async () => {
    const guardedFetch = createGuardedFetch(lax);

    const res = await guardedFetch(new Request(`http://127.0.0.1:${port}/ok`));

    expect(res).toBeInstanceOf(Response);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('reaches a local server by hostname when allowed', async () => {
    const guardedFetch = createGuardedFetch(lax);

    const res = await guardedFetch(new Request(`http://localhost:${port}/ok`));

    expect(res.status).toBe(200);
  });

  it('allows a query string on a request built by the client', async () => {
    const guardedFetch = createGuardedFetch(lax);

    const res = await guardedFetch(new Request(`http://127.0.0.1:${port}/bookings?resellerReference=r`));

    expect(res.status).toBe(200);
    expect(seen.map(({ path }) => path)).toEqual(['/bookings?resellerReference=r']);
  });

  it('blocks an IP literal when the request has a query string', async () => {
    const guardedFetch = createGuardedFetch(strict);

    await expect(guardedFetch(new Request(`https://127.0.0.1:${port}/bookings?resellerReference=r`))).rejects.toThrow(
      'endpoint must not target a private or reserved address',
    );
    expect(seen).toHaveLength(0);
  });

  it('does not follow redirects', async () => {
    const guardedFetch = createGuardedFetch(lax);

    const res = await guardedFetch(new Request(`http://127.0.0.1:${port}/redirect`));

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/ok');
    expect(seen.map(({ path }) => path)).toEqual(['/redirect']);
  });

  it('forwards method, headers and body', async () => {
    const guardedFetch = createGuardedFetch(lax);

    await guardedFetch(
      new Request(`http://127.0.0.1:${port}/ok`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'X-Api-Key': 'k' },
        body: '{"a":1}',
      }),
    );

    expect(seen).toHaveLength(1);
    expect(seen[0].method).toBe('POST');
    expect(seen[0].headers['content-type']).toBe('application/json');
    expect(seen[0].headers['x-api-key']).toBe('k');
    expect(seen[0].body).toBe('{"a":1}');
  });
});

describe('defaultGuardedFetch', () => {
  it('returns the same fetch implementation on every call', () => {
    expect(defaultGuardedFetch()).toBe(defaultGuardedFetch());
  });
});
