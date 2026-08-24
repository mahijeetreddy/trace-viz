/**
 * Round-trip tests for share links (PLAN M6 "done when": a share link
 * round-trips exactly). Node 18+ exposes CompressionStream globally, so
 * these exercise the real gzip path, not just the fallback.
 */

import { describe, expect, it } from 'vitest';
import { buildShareUrl, currentHash, decodeSource, encodeSource } from '../src/lib/shareUrl';

const EXAMPLE = `# viz: nums as array
# viz: lo..hi as window(nums)
def binary_search(nums, target):
    lo, hi = 0, len(nums) - 1
    while lo <= hi:
        mid = (lo + hi) // 2
        if nums[mid] == target:
            return mid
        if nums[mid] < target:
            lo = mid + 1
        else:
            hi = mid - 1
    return -1
`;

describe('shareUrl', () => {
  it('round-trips a typical example exactly, byte for byte', async () => {
    const encoded = await encodeSource(EXAMPLE);
    const decoded = await decodeSource(encoded);
    expect(decoded).toBe(EXAMPLE);
  });

  it('round-trips non-ASCII source (emoji, non-Latin identifiers-in-strings)', async () => {
    const src = 'print("héllo 🎉 世界")\n# a comment with — an em dash\n';
    const encoded = await encodeSource(src);
    const decoded = await decodeSource(encoded);
    expect(decoded).toBe(src);
  });

  it('round-trips empty source', async () => {
    const encoded = await encodeSource('');
    const decoded = await decodeSource(encoded);
    expect(decoded).toBe('');
  });

  it('compresses a realistically repetitive source below its raw byte length', async () => {
    const big = EXAMPLE.repeat(20);
    const encoded = await encodeSource(big);
    // 'z' prefix + base64url of gzip output; base64 inflates by ~4/3, so even
    // after that overhead a real gzip win should still land under raw size.
    expect(encoded[0]).toBe('z');
    expect(encoded.length).toBeLessThan(big.length);
  });

  it('produces a URL whose hash decodes back to the source', async () => {
    const url = await buildShareUrl(EXAMPLE, 'https://example.com/trace/');
    const hashIndex = url.indexOf('#');
    expect(hashIndex).toBeGreaterThan(-1);
    const hash = url.slice(hashIndex + 1);
    const decoded = await decodeSource(hash);
    expect(decoded).toBe(EXAMPLE);
  });

  it('malformed hash decodes to null instead of throwing', async () => {
    await expect(decodeSource('z!!!not-valid-base64!!!')).resolves.toBeNull();
    await expect(decodeSource('q-unknown-prefix')).resolves.toBeNull();
    await expect(decodeSource('')).resolves.toBeNull();
  });

  it('currentHash strips the leading #', () => {
    expect(currentHash('#z-somehash')).toBe('z-somehash');
    expect(currentHash('')).toBe('');
  });
});
