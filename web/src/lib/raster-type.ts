/** Sniffs magic bytes for supported bitmap formats rather than trusting caller-supplied MIME types or extensions. */
export function rasterType(header: Uint8Array): string | undefined {
  const tag = String.fromCharCode(...header.subarray(0, 12));
  if (tag.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (tag.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (tag.startsWith('RIFF') && tag.slice(8) === 'WEBP') return 'image/webp';
}
