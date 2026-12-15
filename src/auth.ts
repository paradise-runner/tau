import { isIP } from "node:net";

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

