/**
 * Dependency-free MD5 implementation for matching existing description
 * evidence hashes in both Node.js and browser builds.
 * MD5 is used only for legacy integrity comparison, never for security.
 */
/** @param {string} value */
export function md5(value) {
  const input = new TextEncoder().encode(String(value));
  const bitLength = input.length * 8;
  const paddedLength = Math.ceil((input.length + 9) / 64) * 64;
  const bytes = new Uint8Array(paddedLength);
  bytes.set(input);
  bytes[input.length] = 0x80;
  const view = new DataView(bytes.buffer);
  view.setUint32(paddedLength - 8, bitLength >>> 0, true);
  view.setUint32(paddedLength - 4, Math.floor(bitLength / 0x100000000), true);

  const shifts = [
    7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,
    5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,
    4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,
    6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21
  ];
  const constants = Array.from({ length: 64 }, (_, i) =>
    Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) | 0
  );
  let a0 = 0x67452301 | 0;
  let b0 = 0xefcdab89 | 0;
  let c0 = 0x98badcfe | 0;
  let d0 = 0x10325476 | 0;
  /** @param {number} n @param {number} s */
  const rotateLeft = (n, s) => (n << s) | (n >>> (32 - s));

  for (let offset = 0; offset < paddedLength; offset += 64) {
    const words = new Int32Array(16);
    for (let i = 0; i < 16; i += 1) words[i] = view.getInt32(offset + i * 4, true);
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 64; i += 1) {
      let mix, wordIndex;
      if (i < 16) { mix = (b & c) | (~b & d); wordIndex = i; }
      else if (i < 32) { mix = (d & b) | (~d & c); wordIndex = (5 * i + 1) % 16; }
      else if (i < 48) { mix = b ^ c ^ d; wordIndex = (3 * i + 5) % 16; }
      else { mix = c ^ (b | ~d); wordIndex = (7 * i) % 16; }
      const previousD = d;
      d = c;
      c = b;
      b = (b + rotateLeft((a + mix + constants[i] + words[wordIndex]) | 0, shifts[i])) | 0;
      a = previousD;
    }
    a0 = (a0 + a) | 0;
    b0 = (b0 + b) | 0;
    c0 = (c0 + c) | 0;
    d0 = (d0 + d) | 0;
  }

  return [a0, b0, c0, d0].map((word) => {
    let hex = "";
    for (let i = 0; i < 4; i += 1) {
      hex += ((word >>> (i * 8)) & 0xff).toString(16).padStart(2, "0");
    }
    return hex;
  }).join("");
}
