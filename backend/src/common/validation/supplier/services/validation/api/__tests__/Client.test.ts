import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Context } from '../../context/Context';
import { Client, FetchData } from '../Client';
import { ForbiddenDestinationError, LookupAll } from '../DestinationGuard';
import { Result } from '../types';

class TestClient extends Client {
  public callSetResponse = (response: Response): Promise<Result<unknown>> =>
    this.setResponse({ url: 'https://supplier.test/bookings', method: 'POST', body: null, headers: {} }, response);

  public getGuardedFetch = (): ((request: Request) => Promise<Response>) => this.guardedFetch;

  public callFetch = (data: FetchData): Promise<Result<unknown>> => this.fetch(data);
}

const client = new TestClient({ url: 'https://supplier.test', headers: {} });

describe('Client.setResponse', () => {
  it.each([200, 201])('should not set response.error for %i', async (status) => {
    const result = await client.callSetResponse(new Response(JSON.stringify({ uuid: 'u' }), { status }));
    expect(result.response?.status).toBe(status);
    expect(result.response?.error).toBeNull();
    expect(result.data).toEqual({ uuid: 'u' });
  });

  it.each([400, 404, 500])('should set response.error for %i', async (status) => {
    const body = JSON.stringify({ error: 'BAD_REQUEST', errorMessage: 'x' });
    const result = await client.callSetResponse(new Response(body, { status }));
    expect(result.response?.error).toEqual({ status, body });
  });
});

describe('Client.fetch', () => {
  const lookup: LookupAll = async () => [{ address: '93.184.216.34', family: 4 }];
  let server: Server;
  let port: number;
  let paths: string[] = [];

  const createContext = (): Context => {
    const context = new Context();
    context.useRequestContext = false;
    return context;
  };

  beforeAll(async () => {
    server = createServer((req, res) => {
      paths.push(req.url ?? '');
      if (req.url === '/redirect') {
        res.writeHead(302, { Location: '/ok' });
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    paths = [];
  });

  it('should not follow a supplier redirect', async () => {
    const url = `http://127.0.0.1:${port}`;
    const laxClient = new TestClient({ url, headers: {}, policy: { allowPrivate: true, lookup } });

    const result = await laxClient.callFetch({ url: `${url}/redirect`, context: createContext() });

    expect(result.response?.status).toBe(302);
    expect(paths).toEqual(['/redirect']);
  });

  it('should not send a request to a private destination', async () => {
    const url = `https://127.0.0.1:${port}`;
    const strictClient = new TestClient({ url, headers: {}, policy: { allowPrivate: false, lookup } });

    await expect(strictClient.callFetch({ url: `${url}/ok`, context: createContext() })).rejects.toThrow(
      ForbiddenDestinationError,
    );
    expect(paths).toEqual([]);
  });
});

describe('Client fetch implementation', () => {
  it('should share one fetch implementation between clients built without a policy', () => {
    const first = new TestClient({ url: 'https://supplier.test', headers: {} });
    const second = new TestClient({ url: 'https://supplier.test', headers: {} });

    expect(first.getGuardedFetch()).toBe(second.getGuardedFetch());
  });

  it('should use its own fetch implementation when a policy is passed', () => {
    const policy = { allowPrivate: true, lookup: async () => [{ address: '93.184.216.34', family: 4 }] };
    const withPolicy = new TestClient({ url: 'https://supplier.test', headers: {}, policy });

    expect(withPolicy.getGuardedFetch()).not.toBe(client.getGuardedFetch());
  });
});
