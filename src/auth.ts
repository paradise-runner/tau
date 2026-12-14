import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

export function isLoopbackHost(host: string): boolean {
  return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
}

/** Accept localhost and any IP literal in the Host header; reject hostnames that DNS rebinding could forge. */
export function hostAllowed(hostHeader: string | undefined): boolean {
  if (hostHeader === undefined || hostHeader === "") return false;
  const hostname = hostHeader.startsWith("[")
    ? hostHeader.slice(0, hostHeader.indexOf("]") + 1)
    : (hostHeader.split(":")[0] ?? "");
  if (hostname === "localhost" || isIP(hostname.replace(/^\[|\]$/g, "")) !== 0) return true;
  // One extra hostname (e.g. a Tailscale MagicDNS name) may be opted into.
  const extra = process.env["TAU_ALLOWED_HOST"] ?? "";
  return extra !== "" && hostname === extra;
}

/** A present Origin must be our own scheme://host; absent Origin is fine (curl, native clients). */
export function originAllowed(origin: string | undefined, hostHeader: string | undefined): boolean {
  if (origin === undefined) return true;
  try {
    const url = new URL(origin);
    return hostHeader !== undefined && url.host === hostHeader && (url.protocol === "http:" || url.protocol === "https:");
  } catch {
    return false;
  }
}

export function tokenMatches(expected: string, provided: string | undefined): boolean {
  if (expected === "") return true;
  if (provided === undefined) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function tokenFromHeaders(headers: { cookie?: string; authorization?: string }): string | undefined {
  if (typeof headers.authorization === "string") {
    const match = /^Bearer\s+(.+)$/i.exec(headers.authorization);
    if (match !== null) return match[1];
  }
  if (typeof headers.cookie === "string") {
    for (const part of headers.cookie.split(";")) {
      const [name, ...rest] = part.trim().split("=");
      if (name !== "tau_token" || rest.length === 0) continue;
      try {
        return decodeURIComponent(rest.join("="));
      } catch {
        return rest.join("=");
      }
    }
  }
  return undefined;
}
