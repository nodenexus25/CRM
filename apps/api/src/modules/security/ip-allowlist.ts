import { BlockList, isIP } from 'node:net';

/** `::ffff:203.0.113.7` → `203.0.113.7`; strips a zone id. */
export function normalizeIp(ip: string | null | undefined): string | null {
  if (!ip) return null;
  let value = ip.trim().split('%')[0]!;
  if (value.toLowerCase().startsWith('::ffff:') && isIP(value.slice(7)) === 4) value = value.slice(7);
  return isIP(value) ? value : null;
}

/** Throws on an entry that is neither an address nor a valid CIDR block. */
export function parseRange(entry: string): { address: string; prefix: number; family: 'ipv4' | 'ipv6' } {
  const [address, prefixText] = entry.trim().split('/');
  const version = isIP(address ?? '');
  if (!address || !version) throw new Error(`"${entry}" is not an IP address or CIDR block`);
  const family = version === 4 ? 'ipv4' : 'ipv6';
  const max = version === 4 ? 32 : 128;
  if (prefixText !== undefined && !/^\d{1,3}$/.test(prefixText)) throw new Error(`"${entry}" has an invalid prefix length`);
  const prefix = prefixText === undefined ? max : Number(prefixText);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > max) throw new Error(`"${entry}" has an invalid prefix length`);
  return { address, prefix, family };
}

export function buildBlockList(entries: readonly string[]): BlockList {
  const list = new BlockList();
  for (const entry of entries) {
    const { address, prefix, family } = parseRange(entry);
    list.addSubnet(address, prefix, family);
  }
  return list;
}

/** An empty list allows everything. An unparseable client address is refused. */
export function ipAllowed(entries: readonly string[], ip: string | null | undefined): boolean {
  if (entries.length === 0) return true;
  const address = normalizeIp(ip);
  if (!address) return false;
  return buildBlockList(entries).check(address, isIP(address) === 4 ? 'ipv4' : 'ipv6');
}
