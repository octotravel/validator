import { promises as dns } from 'node:dns';
import { BlockList, isIP } from 'node:net';
import config from '../../../../../config/config';

export class ForbiddenDestinationError extends Error {}

export type LookupAll = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

export interface DestinationPolicy {
  allowPrivate: boolean;
  lookup: LookupAll;
}

const BLOCKED_IPV4_RANGES: Array<[string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

const BLOCKED_IPV6_RANGES: Array<[string, number]> = [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
];

const BLOCKED_HEADER_NAME = /^(host|metadata-flavor|x-google-.*|x-aws-.*|x-forwarded-.*|x-metadata-.*)$/i;

const IPV4_MAPPED_PREFIX = '::ffff:';

const blockedIpv4 = new BlockList();
for (const [network, prefix] of BLOCKED_IPV4_RANGES) {
  blockedIpv4.addSubnet(network, prefix, 'ipv4');
}

const blockedIpv6 = new BlockList();
for (const [network, prefix] of BLOCKED_IPV6_RANGES) {
  blockedIpv6.addSubnet(network, prefix, 'ipv6');
}

const canonicalIpv6 = (address: string): string | null => {
  try {
    return new URL(`http://[${address}]/`).hostname.slice(1, -1);
  } catch {
    return null;
  }
};

const embeddedIpv4 = (canonical: string): string | null => {
  if (!canonical.startsWith(IPV4_MAPPED_PREFIX)) {
    return null;
  }
  const hextets = canonical.slice(IPV4_MAPPED_PREFIX.length).split(':');
  if (hextets.length !== 2) {
    return null;
  }
  const [high, low] = hextets.map((hextet) => Number.parseInt(hextet, 16));
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
};

const stripBrackets = (hostname: string): string =>
  hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;

export function defaultPolicy(): DestinationPolicy {
  return {
    allowPrivate: config.APP_ALLOW_PRIVATE_DESTINATIONS,
    lookup: (hostname) => dns.lookup(hostname, { all: true }),
  };
}

export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    return blockedIpv4.check(address, 'ipv4');
  }
  if (family !== 6) {
    return true;
  }
  const canonical = canonicalIpv6(address);
  if (canonical === null) {
    return true;
  }
  const mapped = embeddedIpv4(canonical);
  if (mapped !== null) {
    return blockedIpv4.check(mapped, 'ipv4');
  }
  return blockedIpv6.check(canonical, 'ipv6');
}

export function assertAllowedUrl(raw: string, policy: DestinationPolicy): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ForbiddenDestinationError('endpoint must be a valid absolute URL');
  }
  const allowedProtocols = policy.allowPrivate ? ['https:', 'http:'] : ['https:'];
  if (!allowedProtocols.includes(url.protocol)) {
    throw new ForbiddenDestinationError('endpoint must use https');
  }
  if (url.username !== '' || url.password !== '') {
    throw new ForbiddenDestinationError('endpoint must not contain credentials');
  }
  if (/[?#]/.test(raw) || /[?#]/.test(url.href)) {
    throw new ForbiddenDestinationError('endpoint must not contain a query string or fragment');
  }
  const host = stripBrackets(url.hostname);
  if (!policy.allowPrivate && isIP(host) !== 0 && isBlockedAddress(host)) {
    throw new ForbiddenDestinationError('endpoint must not target a private or reserved address');
  }
  return url;
}

export function assertAllowedHeaders(headers: Record<string, string>): void {
  for (const name of Object.keys(headers)) {
    if (BLOCKED_HEADER_NAME.test(name.trim())) {
      throw new ForbiddenDestinationError(`header ${name.trim()} is not allowed`);
    }
  }
}

export async function assertResolvesPublic(hostname: string, policy: DestinationPolicy): Promise<void> {
  if (policy.allowPrivate) {
    return;
  }
  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await policy.lookup(hostname);
  } catch {
    throw new ForbiddenDestinationError('endpoint host could not be resolved');
  }
  if (addresses.length === 0) {
    throw new ForbiddenDestinationError('endpoint host could not be resolved');
  }
  if (addresses.some(({ address }) => isBlockedAddress(address))) {
    throw new ForbiddenDestinationError('endpoint host must not resolve to a private or reserved address');
  }
}

export async function assertDestinationAllowed(
  endpoint: string,
  headers: Record<string, string>,
  policy: DestinationPolicy,
): Promise<void> {
  const url = assertAllowedUrl(endpoint, policy);
  assertAllowedHeaders(headers);
  await assertResolvesPublic(stripBrackets(url.hostname), policy);
}
