import { describe, expect, it } from 'vitest';
import {
  assertAllowedHeaders,
  assertAllowedUrl,
  assertDestinationAllowed,
  assertResolvesPublic,
  DestinationPolicy,
  ForbiddenDestinationError,
  isBlockedAddress,
  LookupAll,
} from '../DestinationGuard';

const lookupTo =
  (...addresses: string[]): LookupAll =>
  async () =>
    addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));

const strict: DestinationPolicy = { allowPrivate: false, lookup: lookupTo('93.184.216.34') };

describe('isBlockedAddress', () => {
  it.each([
    '0.0.0.0',
    '10.0.0.1',
    '100.64.0.1',
    '127.0.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.255',
    '192.0.0.1',
    '192.168.1.1',
    '198.18.0.1',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    'fc00::1',
    'fd12::1',
    'fe80::1',
    'ff02::1',
    '64:ff9b::7f00:1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    '::ffff:7f00:1',
    'not-an-address',
  ])('blocks %s', (address) => expect(isBlockedAddress(address)).toBe(true));

  it.each(['93.184.216.34', '8.8.8.8', '172.32.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8'])(
    'allows %s',
    (address) => expect(isBlockedAddress(address)).toBe(false),
  );
});

describe('assertAllowedUrl', () => {
  it.each([
    'http://api.supplier.example/octo',
    'ftp://api.supplier.example',
    'file:///etc/passwd',
    'not a url',
    '',
    'https://user:pass@api.supplier.example/octo',
    'https://api.supplier.example/octo?x=',
    'https://api.supplier.example/octo?',
    'https://api.supplier.example/octo#x',
    'https://api.supplier.example/octo#',
    'https://127.0.0.1/',
    'https://2130706433/',
    'https://0x7f.1/',
    'https://127.1/',
    'https://[::1]/',
    'https://[::ffff:127.0.0.1]/',
    'https://[::ffff:7f00:1]/',
    'https://169.254.169.254/computeMetadata/v1',
  ])('assertAllowedUrl rejects %s', (raw) =>
    expect(() => assertAllowedUrl(raw, strict)).toThrow(ForbiddenDestinationError),
  );

  it('accepts a public https endpoint with a path', () =>
    expect(assertAllowedUrl('https://api.supplier.example/octo/v1', strict).pathname).toBe('/octo/v1'));

  it('accepts a public IP literal', () =>
    expect(() => assertAllowedUrl('https://93.184.216.34/octo', strict)).not.toThrow());

  it('allowPrivate permits http and loopback but still rejects query, fragment and userinfo', () => {
    const lax = { ...strict, allowPrivate: true };
    expect(() => assertAllowedUrl('http://localhost:8080/octo', lax)).not.toThrow();
    expect(() => assertAllowedUrl('http://127.0.0.1:8080/octo', lax)).not.toThrow();
    expect(() => assertAllowedUrl('ftp://localhost/octo', lax)).toThrow(ForbiddenDestinationError);
    expect(() => assertAllowedUrl('http://localhost:8080/octo?x=', lax)).toThrow(ForbiddenDestinationError);
    expect(() => assertAllowedUrl('http://localhost:8080/octo#x', lax)).toThrow(ForbiddenDestinationError);
    expect(() => assertAllowedUrl('http://u:p@localhost:8080/octo', lax)).toThrow(ForbiddenDestinationError);
  });
});

describe('assertAllowedHeaders', () => {
  it.each([
    'Host',
    'metadata-flavor',
    'Metadata-Flavor',
    'X-Google-Metadata-Request',
    'x-aws-ec2-metadata-token',
    'X-Forwarded-For',
    'X-Metadata-Token',
  ])('assertAllowedHeaders rejects %s', (name) =>
    expect(() => assertAllowedHeaders({ [name]: 'v' })).toThrow(ForbiddenDestinationError),
  );

  it('assertAllowedHeaders accepts Authorization and custom supplier headers', () =>
    expect(() =>
      assertAllowedHeaders({ Authorization: 'Bearer x', 'X-Api-Key': 'k', 'Octo-Env': 'test' }),
    ).not.toThrow());
});

describe('assertResolvesPublic', () => {
  it('assertResolvesPublic rejects a host resolving to a private address', async () =>
    await expect(
      assertResolvesPublic('rebind.example', { allowPrivate: false, lookup: lookupTo('10.0.0.1') }),
    ).rejects.toThrow(ForbiddenDestinationError));

  it('assertResolvesPublic rejects when any of several addresses is private', async () =>
    await expect(
      assertResolvesPublic('mixed.example', { allowPrivate: false, lookup: lookupTo('93.184.216.34', '127.0.0.1') }),
    ).rejects.toThrow(ForbiddenDestinationError));

  it('assertResolvesPublic rejects when the lookup fails or is empty', async () => {
    await expect(
      assertResolvesPublic('nx.example', {
        allowPrivate: false,
        lookup: async () => {
          throw new Error('ENOTFOUND');
        },
      }),
    ).rejects.toThrow(ForbiddenDestinationError);
    await expect(assertResolvesPublic('empty.example', { allowPrivate: false, lookup: lookupTo() })).rejects.toThrow(
      ForbiddenDestinationError,
    );
  });

  it('assertResolvesPublic accepts a public host', async () =>
    await expect(assertResolvesPublic('api.supplier.example', strict)).resolves.toBeUndefined());

  it('assertResolvesPublic does not look up when allowPrivate', async () => {
    let calls = 0;
    const lookup: LookupAll = async () => {
      calls++;
      return [{ address: '127.0.0.1', family: 4 }];
    };
    await expect(assertResolvesPublic('localhost', { allowPrivate: true, lookup })).resolves.toBeUndefined();
    expect(calls).toBe(0);
  });

  it('does not echo the resolved address in the error message', async () => {
    const error = await assertResolvesPublic('rebind.example', {
      allowPrivate: false,
      lookup: lookupTo('10.1.2.3'),
    }).catch((e: Error) => e);
    expect((error as Error).message).not.toContain('10.1.2.3');
  });
});

describe('assertDestinationAllowed', () => {
  it('accepts a public https endpoint with allowed headers', async () =>
    await expect(
      assertDestinationAllowed('https://api.supplier.example/octo', { Authorization: 'Bearer x' }, strict),
    ).resolves.toBeUndefined());

  it('rejects a blocked header on an otherwise valid endpoint', async () =>
    await expect(
      assertDestinationAllowed('https://api.supplier.example/octo', { 'Metadata-Flavor': 'Google' }, strict),
    ).rejects.toThrow(ForbiddenDestinationError));

  it('rejects a host resolving to a private address', async () =>
    await expect(
      assertDestinationAllowed(
        'https://rebind.example/octo',
        {},
        { allowPrivate: false, lookup: lookupTo('10.0.0.1') },
      ),
    ).rejects.toThrow(ForbiddenDestinationError));
});
