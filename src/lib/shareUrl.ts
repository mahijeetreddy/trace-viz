/**
 * Share links, per PLAN §6/M6: source (directives live inline in the source
 * as `# viz:` comments, so there's nothing extra to carry) gzip-compressed
 * into the URL hash. No backend, so the code never touches a server log —
 * the whole link is the payload.
 *
 * Compression uses the browser's native CompressionStream/DecompressionStream
 * rather than a library: CLAUDE.md's dependency list is closed, and these
 * APIs (Baseline-available since 2023 in every evergreen browser this app
 * already requires for Pyodide/wasm) do exactly what a small LZ library
 * would, for zero added bundle weight. Falls back to uncompressed base64url
 * when the API is missing — the link is longer but still round-trips exactly,
 * which is the actual acceptance bar (PLAN M6 "done when").
 */

const GZIP_PREFIX = 'z'; // gzip-compressed payload follows
const PLAIN_PREFIX = 'p'; // uncompressed fallback payload follows

function hasCompressionStream(): boolean {
  return typeof CompressionStream === 'function' && typeof DecompressionStream === 'function';
}

function base64UrlEncode(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(s: string): Uint8Array {
  const padded = s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=');
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('gzip');
  const writer = cs.writable.getWriter();
  // Fire-and-forget: writer.write/close resolve once queued, not once fully
  // drained, and the reader below is what actually pulls the stream through.
  void writer.write(bytes.slice());
  void writer.close();
  const buf = await new Response(cs.readable).arrayBuffer();
  return new Uint8Array(buf);
}

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  void writer.write(bytes.slice());
  void writer.close();
  const buf = await new Response(ds.readable).arrayBuffer();
  return new Uint8Array(buf);
}

/** Builds just the hash payload (no leading `#`) — pass through
 *  `buildShareUrl` for a full URL, or use this directly against a router. */
export async function encodeSource(source: string): Promise<string> {
  const bytes = new TextEncoder().encode(source);
  if (hasCompressionStream()) {
    return GZIP_PREFIX + base64UrlEncode(await gzip(bytes));
  }
  return PLAIN_PREFIX + base64UrlEncode(bytes);
}

/** Inverse of `encodeSource`. Returns null for empty/malformed input rather
 *  than throwing — a broken or hand-edited hash should fall through to the
 *  default source, not crash the app on load. */
export async function decodeSource(hash: string): Promise<string | null> {
  if (!hash || hash.length < 2) return null;
  const kind = hash[0];
  const payload = hash.slice(1);
  try {
    const bytes = base64UrlDecode(payload);
    if (kind === GZIP_PREFIX) {
      if (!hasCompressionStream()) return null; // can't decode on this browser
      return new TextDecoder().decode(await gunzip(bytes));
    }
    if (kind === PLAIN_PREFIX) {
      return new TextDecoder().decode(bytes);
    }
    return null;
  } catch {
    return null; // malformed base64 or corrupt gzip stream — not our problem to crash over
  }
}

/** `base` defaults to the live page URL; overridable so this is testable
 *  without a DOM (Node's test environment has no `window`). */
export async function buildShareUrl(
  source: string,
  base: string = window.location.href,
): Promise<string> {
  const hash = await encodeSource(source);
  const url = new URL(base);
  url.hash = hash;
  return url.toString();
}

/** Reads the current page's hash, if any. Doesn't touch history — callers
 *  decide whether/when to clear or replace it. `raw` defaults to the live
 *  page's hash; overridable for the same reason as `buildShareUrl`. */
export function currentHash(raw: string = window.location.hash): string {
  return raw.replace(/^#/, '');
}
