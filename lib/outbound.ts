import { lookup } from 'node:dns';
import { request as http } from 'node:http';
import { request as https } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { Readable } from 'node:stream';

const blocked = new BlockList();
blocked.addSubnet('169.254.0.0', 16, 'ipv4');
blocked.addSubnet('fe80::', 10, 'ipv6');
blocked.addSubnet('ff00::', 8, 'ipv6');
blocked.addSubnet('224.0.0.0', 4, 'ipv4');
blocked.addAddress('0.0.0.0', 'ipv4');
blocked.addAddress('::', 'ipv6');
// Known cloud platform endpoints outside link-local.
for (const ip of ['100.100.100.200', '192.0.0.192', '168.63.129.16']) blocked.addAddress(ip, 'ipv4');
blocked.addAddress('fd00:ec2::254', 'ipv6');

function blockedAddress(address: string): boolean {
  const ip = isIP(address);
  return ip !== 0 && blocked.check(address, ip === 6 ? 'ipv6' : 'ipv4');
}

export function outboundUrl(raw: string): URL {
  if (raw.length > 2048) throw new Error('URL is too long.');
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('Enter a valid http(s) URL.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) {
    throw new Error('Use an http(s) URL without credentials or a fragment.');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (host === 'metadata.google.internal' || host.endsWith('.metadata.google.internal') || blockedAddress(host)) {
    throw new Error('Link-local and cloud metadata destinations are not allowed.');
  }
  return url;
}

// Resolve at connection time. The HTTP client receives only the checked addresses, so there
// is no second DNS resolution between validation and connect (DNS rebinding).
const checkedLookup: LookupFunction = (host, options, callback) => {
  lookup(host, { all: true, family: options.family, hints: options.hints }, (error, addresses) => {
    if (error || !addresses.length) return callback(error ?? new Error('Host has no addresses.'), '', 0);
    if (addresses.some(a => blockedAddress(a.address))) return callback(new Error('Host resolves to a blocked address.'), '', 0);
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  });
};

export function outboundFetch(raw: string, init?: RequestInit, timeoutMs = 5000): Promise<Response> {
  return new Promise((resolve, reject) => {
    const url = outboundUrl(raw);
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    if (init?.body != null && typeof init.body !== 'string') throw new Error('Unsupported connector request body.');
    const headers = new Headers(init?.headers);
    if (typeof init?.body === 'string') headers.set('Content-Length', String(Buffer.byteLength(init.body)));
    const send = url.protocol === 'https:' ? https : http;
    const req = send(url, {
      method: init?.method ?? 'GET', headers: Object.fromEntries(headers), signal, agent: false, lookup: checkedLookup,
    }, res => {
      const status = res.statusCode ?? 502;
      if (status >= 300 && status < 400 && init?.redirect !== 'manual') {
        res.destroy();
        reject(new Error('Redirects are not allowed.'));
        return;
      }
      const empty = [204, 205, 304].includes(status) || init?.method === 'HEAD';
      if (empty) res.resume();
      resolve(new Response(empty ? null : Readable.toWeb(res) as ReadableStream<Uint8Array>, { status }));
    });
    req.on('error', reject);
    req.on('upgrade', (_response, socket) => { socket.destroy(); reject(new Error('Protocol upgrades are not allowed.')); });
    req.end(init?.body ?? undefined);
  });
}
