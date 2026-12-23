import { lookup as dnsLookup } from "dns";
import { BlockList, isIP } from "net";
import { Agent, ProxyAgent, fetch as undiciFetch, type Dispatcher } from "undici";

// Agent URLs come from anonymous callers, and this server sits inside the office network. Requests to
// them may only leave for public addresses. The check runs on the address the socket connects to, so
// a name that resolves to a private address, or changes between check and use, is refused as well.
const blocked = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blocked.addSubnet(net, prefix, "ipv4");
// Only global unicast IPv6 is allowed; the ranges below are inside it but reach IPv4 or are reserved.
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
for (const [net, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16]] as const) {
  blocked.addSubnet(net, prefix, "ipv6");
}

const MAX_REDIRECTS = 3;

export class BlockedUrlError extends Error {
  constructor() {
    super("Agent URL must be a public http(s) address");
    this.name = "BlockedUrlError";
  }
}

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, "ipv4");
  if (family === 6) return globalV6.check(address, "ipv6") && !blocked.check(address, "ipv6");
  return false;
}

export function assertPublicUrl(value: string | URL): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new BlockedUrlError();
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!["http:", "https:"].includes(url.protocol) || (isIP(host) && !isPublicAddress(host))) {
    throw new BlockedUrlError();
  }
  return url;
}

// Hosted containers have no direct route out: the platform's proxy is the only exit, and it resolves
// names and refuses private addresses itself. NO_PROXY is ignored on purpose, because it lists
// localhost, which these requests must not reach.
const proxyUrl = process.env.HTTPS_PROXY || process.env.https_proxy;

const dispatcher: Dispatcher = proxyUrl ? new ProxyAgent(proxyUrl) : new Agent({
  connect: {
    lookup: (hostname, options, callback) => {
      dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
        if (err) return callback(err, "", 4);
        if (!addresses.length || !addresses.every(({ address }) => isPublicAddress(address))) {
          return callback(new BlockedUrlError(), "", 4);
        }
        if (options.all) return (callback as any)(null, addresses);
        callback(null, addresses[0].address, addresses[0].family);
      });
    },
  },
});

/** fetch() for caller-supplied URLs: public addresses only, on every redirect. */
export const publicFetch: typeof fetch = async (input, init) => {
  let url = assertPublicUrl(input instanceof Request ? input.url : input);
  const method = (init?.method || "GET").toUpperCase();
  for (let hop = 0; ; hop++) {
    const response = await undiciFetch(url, { ...(init as any), redirect: "manual", dispatcher });
    const location = response.headers.get("location");
    if (response.status < 300 || response.status > 399 || !location) return response as any;
    await response.body?.cancel();
    if (hop >= MAX_REDIRECTS || (method !== "GET" && method !== "HEAD")) throw new BlockedUrlError();
    url = assertPublicUrl(new URL(location, url));
  }
};
