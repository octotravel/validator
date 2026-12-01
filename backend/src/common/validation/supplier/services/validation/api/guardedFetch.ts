import { lookup as dnsLookup } from 'node:dns';
import { LookupFunction } from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';
import {
  assertAllowedUrl,
  DestinationPolicy,
  defaultPolicy,
  ForbiddenDestinationError,
  isBlockedAddress,
} from './DestinationGuard';

const BODYLESS_METHODS = ['GET', 'HEAD'];

const createLookup =
  (policy: DestinationPolicy): LookupFunction =>
  (hostname, options, callback) => {
    dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) {
        callback(err, '', 0);
        return;
      }
      if (addresses.length === 0) {
        callback(new ForbiddenDestinationError('endpoint host could not be resolved'), '', 0);
        return;
      }
      if (!policy.allowPrivate && addresses.some(({ address }) => isBlockedAddress(address))) {
        callback(
          new ForbiddenDestinationError('endpoint host must not resolve to a private or reserved address'),
          '',
          0,
        );
        return;
      }
      if (options.all) {
        callback(null, addresses);
        return;
      }
      callback(null, addresses[0].address, addresses[0].family);
    });
  };

const findForbidden = (err: unknown): ForbiddenDestinationError | null => {
  let current: unknown = err;
  for (let depth = 0; depth < 5 && current instanceof Error; depth++) {
    if (current instanceof ForbiddenDestinationError) {
      return current;
    }
    if (current instanceof AggregateError) {
      const nested = current.errors.map(findForbidden).find((found) => found !== null);
      if (nested) {
        return nested;
      }
    }
    current = current.cause;
  }
  return null;
};

const withoutQueryAndFragment = (raw: string): string => {
  const url = new URL(raw);
  url.search = '';
  url.hash = '';
  return url.href;
};

export function createGuardedFetch(policy: DestinationPolicy): (request: Request) => Promise<Response> {
  const dispatcher = new Agent({ connect: { lookup: createLookup(policy) } });

  return async (request: Request): Promise<Response> => {
    assertAllowedUrl(withoutQueryAndFragment(request.url), policy);

    const method = request.method.toUpperCase();
    const body = BODYLESS_METHODS.includes(method) ? undefined : await request.arrayBuffer();

    try {
      const res = await undiciFetch(request.url, {
        method,
        headers: [...request.headers.entries()],
        body: body && body.byteLength > 0 ? body : undefined,
        redirect: 'manual',
        signal: request.signal,
        dispatcher,
      });

      const headers = new Headers();
      res.headers.forEach((value, name) => {
        headers.append(name, value);
      });

      return new Response(res.body as ReadableStream<Uint8Array> | null, {
        status: res.status,
        statusText: res.statusText,
        headers,
      });
    } catch (err) {
      throw findForbidden(err) ?? err;
    }
  };
}

let sharedGuardedFetch: ((request: Request) => Promise<Response>) | null = null;

export function defaultGuardedFetch(): (request: Request) => Promise<Response> {
  sharedGuardedFetch ??= createGuardedFetch(defaultPolicy());
  return sharedGuardedFetch;
}
