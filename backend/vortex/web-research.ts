import { lookup } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";

const MAX_RESPONSE_BYTES = 1_000_000;
const MAX_PAGE_TEXT = 12_000;
const REQUEST_TIMEOUT_MS = 8_000;
type ResolvedAddress = { address: string; family: number };

function privateIpv4(address: string) {
  const octets = address.split(".").map(Number);
  if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [a, b, c] = octets;
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || (b === 0 && c === 0) || (b === 0 && c === 2) || (b === 88 && c === 99) || (b === 168 && c === 0))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113);
}

function expandedIpv6(address: string) {
  const normalized = address.toLowerCase().split("%", 1)[0];
  const halves = normalized.split("::");
  if (halves.length > 2) return [];
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - left.length - right.length;
  if (missing < 0 || (halves.length === 1 && missing !== 0)) return [];
  return [...left, ...Array(Math.max(0, missing)).fill("0"), ...right];
}

function privateIpv6(address: string) {
  const normalized = address.toLowerCase().split("%", 1)[0];
  const mappedDottedIpv4 = normalized.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mappedDottedIpv4) return privateIpv4(mappedDottedIpv4[1]);
  const groups = expandedIpv6(normalized);
  if (groups.length === 8 && groups.slice(0, 5).every((group) => group === "0") && groups[5] === "ffff") {
    const high = Number.parseInt(groups[6], 16);
    const low = Number.parseInt(groups[7], 16);
    return privateIpv4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }
  const firstGroup = Number.parseInt(groups[0] ?? "0", 16);
  const globalUnicast = groups.length === 8 && firstGroup >= 0x2000 && firstGroup <= 0x3fff;
  const reserved = normalized.startsWith("2001:0:") || normalized.startsWith("2001:20:") ||
    normalized.startsWith("2001:db8:") || normalized.startsWith("3fff:") ||
    normalized.startsWith("64:ff9b:") || normalized.startsWith("2002:");
  return !globalUnicast || reserved || normalized === "::" || normalized === "::1" ||
    normalized.startsWith("fc") || normalized.startsWith("fd") || /^fe[89a-f]/.test(normalized) ||
    normalized.startsWith("ff");
}

function isPublicAddress(address: string) {
  const family = isIP(address);
  if (family === 4) return !privateIpv4(address);
  if (family === 6) return !privateIpv6(address);
  return false;
}

async function validatePublicUrl(input: string) {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new Error("Provide a valid absolute HTTP or HTTPS URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Only HTTP and HTTPS URLs can be researched.");
  const standardPort = url.protocol === "https:" ? "443" : "80";
  if (url.username || url.password || url.port && url.port !== standardPort) {
    throw new Error("URL credentials and non-standard ports are not allowed.");
  }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!hostname || hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local") || hostname.endsWith(".internal")) {
    throw new Error("Local and internal hosts are outside the web research boundary.");
  }

  let addresses: ResolvedAddress[];
  const literalFamily = isIP(hostname);
  if (literalFamily) {
    if (!isPublicAddress(hostname)) throw new Error("Private and reserved IP addresses are outside the web research boundary.");
    addresses = [{ address: hostname, family: literalFamily }];
  } else {
    addresses = await lookup(hostname, { all: true, verbatim: true }).catch(() => []);
    if (addresses.length === 0 || addresses.some((entry) => !isPublicAddress(entry.address))) {
      throw new Error("The URL host does not resolve exclusively to public IP addresses.");
    }
  }
  url.hash = "";
  return { url, addresses };
}

function decodeEntities(value: string) {
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function extractPage(html: string, pageUrl: URL) {
  const title = decodeEntities(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.replace(/<[^>]+>/g, " ") ?? "").trim().slice(0, 240);
  const links = [...html.matchAll(/\bhref\s*=\s*["']([^"']+)["']/gi)]
    .flatMap((match) => {
      try {
        const url = new URL(decodeEntities(match[1]), pageUrl);
        if (url.origin !== pageUrl.origin || !["http:", "https:"].includes(url.protocol)) return [];
        url.hash = "";
        return [url.toString()];
      } catch {
        return [];
      }
    });
  const text = decodeEntities(html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|svg|noscript|template|head)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(nav|footer|header)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(?:p|div|li|h[1-6]|article|section|br|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()).slice(0, MAX_PAGE_TEXT);
  return { title, text, links };
}

async function requestPinnedPage(url: URL, addresses: ResolvedAddress[]) {
  const targetAddress = addresses[0];
  if (!targetAddress) throw new Error("The URL host has no validated public address.");
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const pinnedLookup = ((_host: string, options: unknown, callback: unknown) => {
    const complete = callback as (...args: unknown[]) => void;
    if (options && typeof options === "object" && "all" in options && options.all === true) {
      complete(null, [targetAddress]);
    } else {
      complete(null, targetAddress.address, targetAddress.family);
    }
  }) as never;

  return new Promise<{ status: number; contentType: string; body: string }>((resolve, reject) => {
    const onResponse = (response: IncomingMessage) => {
      const status = response.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        response.destroy();
        reject(new Error("Redirects are not followed by web research."));
        return;
      }
      if (status < 200 || status >= 300) {
        response.resume();
        reject(new Error(`Web page returned HTTP ${status}.`));
        return;
      }
      const contentType = String(response.headers["content-type"] ?? "").toLowerCase();
      if (!contentType.includes("text/html") && !contentType.includes("text/plain")) {
        response.destroy();
        reject(new Error("Only HTML and plain-text pages are supported."));
        return;
      }
      if (Number(response.headers["content-length"] ?? "0") > MAX_RESPONSE_BYTES) {
        response.destroy();
        reject(new Error("Page response exceeds the 1 MB limit."));
        return;
      }

      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer | string) => {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += bytes.byteLength;
        if (size > MAX_RESPONSE_BYTES) {
          response.destroy(new Error("Page response exceeds the 1 MB limit."));
          return;
        }
        chunks.push(bytes);
      });
      response.on("end", () => resolve({ status, contentType, body: Buffer.concat(chunks).toString("utf8") }));
      response.on("error", reject);
    };
    const options = {
      hostname,
      port: url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80,
      method: "GET",
      path: `${url.pathname}${url.search}`,
      headers: {
        Accept: "text/html, text/plain;q=0.9",
        "User-Agent": "VORTEX-Research/1.0 (+bounded read-only fetch)",
        Host: url.host,
      },
      servername: isIP(hostname) ? undefined : hostname,
      lookup: pinnedLookup,
    };
    const request = url.protocol === "https:" ? httpsRequest(options, onResponse) : httpRequest(options, onResponse);
    request.setTimeout(REQUEST_TIMEOUT_MS, () => request.destroy(new Error("Web page request timed out.")));
    request.on("error", reject);
    request.end();
  });
}

async function fetchPage(url: URL, addresses: ResolvedAddress[]) {
  const response = await requestPinnedPage(url, addresses);
  return response.contentType.includes("text/plain")
    ? { title: url.hostname, text: response.body.slice(0, MAX_PAGE_TEXT), links: [] as string[] }
    : extractPage(response.body, url);
}

export async function crawlPublicPages(startUrl: string, maxPages = 3) {
  const start = await validatePublicUrl(startUrl);
  const boundedPageCount = Math.max(1, Math.min(maxPages, 5));
  const queue = [start.url.toString()];
  const visited = new Set<string>();
  const pages: Array<{ url: string; title: string; text: string }> = [];
  const errors: Array<{ url: string; error: string }> = [];

  while (queue.length > 0 && pages.length + errors.length < boundedPageCount) {
    const candidate = queue.shift() as string;
    if (visited.has(candidate)) continue;
    visited.add(candidate);
    try {
      const validated = await validatePublicUrl(candidate);
      const page = await fetchPage(validated.url, validated.addresses);
      pages.push({ url: validated.url.toString(), title: page.title, text: page.text });
      for (const link of page.links) {
        if (!visited.has(link) && queue.length < 20) queue.push(link);
      }
    } catch (error) {
      errors.push({ url: candidate, error: error instanceof Error ? error.message : "Page could not be read." });
    }
    if (queue.length > 0) await new Promise((resolve) => setTimeout(resolve, 200));
  }

  return { startUrl: start.url.toString(), pages, errors, pageLimit: boundedPageCount };
}
