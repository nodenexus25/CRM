import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { BlockList, isIP } from 'node:net';

/**
 * SSRF protection for outgoing webhooks (Phase 6 / Module 4).
 *
 * A webhook URL is chosen by a workspace admin, so it must never reach the
 * platform's own network: loopback, private ranges, link-local (cloud
 * metadata at 169.254.169.254), carrier-grade NAT, multicast, reserved and
 * documentation ranges are refused. The check runs twice: when the URL is
 * saved (friendly error) and inside the socket's DNS lookup on every delivery,
 * so a hostname re-pointed at an internal address after saving (DNS
 * rebinding) is still refused at connect time. Redirects are never followed.
 */

const blocked = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  blocked.addSubnet(network, prefix, 'ipv6');
}

export class WebhookTargetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WebhookTargetError';
  }
}

/** True for any address a webhook must not be sent to. */
export function isBlockedAddress(address: string): boolean {
  const bare = address.replace(/^\[|\]$/g, '');
  const family = isIP(bare);
  if (family === 4) return blocked.check(bare, 'ipv4');
  if (family === 6) {
    // IPv4-mapped (::ffff:10.0.0.1) and IPv4-compatible forms are judged as IPv4.
    const mapped = /^(?:::ffff:|::)(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(bare);
    if (mapped?.[1]) return blocked.check(mapped[1], 'ipv4');
    const hexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(bare);
    if (hexMapped?.[1] && hexMapped[2]) {
      const high = parseInt(hexMapped[1], 16);
      const low = parseInt(hexMapped[2], 16);
      return blocked.check(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`, 'ipv4');
    }
    return blocked.check(bare, 'ipv6');
  }
  return true;
}

/**
 * Checks the URL's shape: https (http only where private targets are allowed),
 * no embedded credentials, and no literal internal address or localhost name.
 * Returns the parsed URL.
 */
export function parseWebhookUrl(raw: string, allowPrivate: boolean): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new WebhookTargetError('Enter a valid URL.');
  }
  if (url.protocol !== 'https:' && !(allowPrivate && url.protocol === 'http:')) {
    throw new WebhookTargetError('Webhook URLs must use https.');
  }
  if (url.username || url.password) {
    throw new WebhookTargetError('Put credentials in your receiver, not in the webhook URL.');
  }
  if (!allowPrivate) {
    const host = url.hostname.toLowerCase();
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
      throw new WebhookTargetError('Webhook URLs must point to a public address.');
    }
    if (isIP(host.replace(/^\[|\]$/g, '')) && isBlockedAddress(host)) {
      throw new WebhookTargetError('Webhook URLs must point to a public address.');
    }
  }
  return url;
}

/** Resolves the host now and refuses it if any address it resolves to is internal. */
export async function assertPublicHost(url: URL, allowPrivate: boolean): Promise<void> {
  if (allowPrivate) return;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) return; // literal addresses were checked by parseWebhookUrl
  const addresses = await new Promise<LookupAddress[]>((resolve, reject) => {
    dnsLookup(host, { all: true, verbatim: true }, (error, result) => (error ? reject(error) : resolve(result)));
  }).catch(() => {
    throw new WebhookTargetError(`We could not find ${host}. Check the address.`);
  });
  if (addresses.length === 0 || addresses.some((entry) => isBlockedAddress(entry.address))) {
    throw new WebhookTargetError('Webhook URLs must point to a public address.');
  }
}

type LookupCallback = (error: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

/**
 * A `lookup` for `http(s).request` that refuses internal addresses at connect
 * time. Handles both the single-address and the `all: true` (happy eyeballs)
 * calling conventions.
 */
export function safeLookup(allowPrivate: boolean) {
  return (hostname: string, options: { all?: boolean; family?: number } | number, callback: LookupCallback): void => {
    const opts = typeof options === 'number' ? { family: options } : options;
    dnsLookup(hostname, { family: opts.family, all: true, verbatim: true }, (error, addresses) => {
      if (error) return callback(error, opts.all ? [] : '', undefined);
      const list = addresses;
      if (!allowPrivate && (list.length === 0 || list.some((entry) => isBlockedAddress(entry.address)))) {
        const refused = Object.assign(new WebhookTargetError(`Refused to connect to an internal address for ${hostname}.`), {
          code: 'EWEBHOOKBLOCKED',
        }) as NodeJS.ErrnoException;
        return callback(refused, opts.all ? [] : '', undefined);
      }
      if (opts.all) return callback(null, list);
      const first = list[0];
      if (!first) return callback(Object.assign(new Error(`No address for ${hostname}`), { code: 'ENOTFOUND' }), '', undefined);
      return callback(null, first.address, first.family);
    });
  };
}
