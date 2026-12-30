/** Walk every JPEG scan, including progressive scans. Never interpret stuffed FF or restart markers as metadata. */
export function* jpegSegments(bytes: Uint8Array) {
  let pos = 2;
  let scanned = false;
  while (pos < bytes.length && bytes[pos] === 0xff) {
    while (bytes[pos] === 0xff) pos++;
    const start = pos - 1;
    const marker = bytes[pos++];
    if (!marker) return;
    if (marker === 0xd9) {
      if (scanned) yield { start, marker, end: pos };
      return;
    }
    if (marker === 0xd8) return;
    if (marker === 1 || (marker >= 0xd0 && marker <= 0xd7)) {
      yield { start, marker, end: pos };
      continue;
    }
    const length = bytes[pos] * 256 + bytes[pos + 1];
    if (!(length >= 2 && pos + length <= bytes.length)) return;
    pos += length;
    if (marker === 0xda) {
      scanned = true;
      while (pos < bytes.length) {
        const next = bytes.indexOf(0xff, pos);
        if (next < 0) return;
        pos = next + 1;
        while (bytes[pos] === 0xff) pos++;
        if (bytes[pos] !== 0 && !(bytes[pos] >= 0xd0 && bytes[pos] <= 0xd7)) {
          pos = next;
          break;
        }
        pos++;
      }
    }
    yield { start, marker, end: pos };
  }
}
