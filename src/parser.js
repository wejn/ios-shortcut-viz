/**
 * Pure-JS iOS .shortcut / .wflow parser.
 * Zero dependencies; runs identically in modern browsers and Node.js 22+.
 *
 * Supports:
 * - Signed iOS 15+ .shortcut files (AEA1 profile 0 -> LZFSE/LZVN -> AA01 -> bplist00)
 * - Unsigned binary plist .shortcut / .wflow files (bplist00)
 * - Unsigned XML plist .shortcut / .wflow / .plist files
 * - Already-decoded JSON shortcut objects
 *
 * LZFSE/LZVN decoder ported from Apple's BSD-3-Clause reference implementation:
 * https://github.com/lzfse/lzfse
 */

const LZFSE_NO_BLOCK_MAGIC = 0x00000000;
const LZFSE_ENDOFSTREAM_BLOCK_MAGIC = 0x24787662; // bvx$
const LZFSE_UNCOMPRESSED_BLOCK_MAGIC = 0x2d787662; // bvx-
const LZFSE_COMPRESSEDV1_BLOCK_MAGIC = 0x31787662; // bvx1
const LZFSE_COMPRESSEDV2_BLOCK_MAGIC = 0x32787662; // bvx2
const LZFSE_COMPRESSEDLZVN_BLOCK_MAGIC = 0x6e787662; // bvxn

const LZFSE_ENCODE_L_SYMBOLS = 20;
const LZFSE_ENCODE_M_SYMBOLS = 20;
const LZFSE_ENCODE_D_SYMBOLS = 64;
const LZFSE_ENCODE_LITERAL_SYMBOLS = 256;
const LZFSE_ENCODE_L_STATES = 64;
const LZFSE_ENCODE_M_STATES = 64;
const LZFSE_ENCODE_D_STATES = 256;
const LZFSE_ENCODE_LITERAL_STATES = 1024;
const LZFSE_MATCHES_PER_BLOCK = 10000;
const LZFSE_LITERALS_PER_BLOCK = 4 * LZFSE_MATCHES_PER_BLOCK;

const L_EXTRA_BITS = new Uint8Array([
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 3, 5, 8,
]);
const L_BASE_VALUE = new Int32Array([
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 20, 28, 60,
]);
const M_EXTRA_BITS = new Uint8Array([
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 5, 8, 11,
]);
const M_BASE_VALUE = new Int32Array([
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 24, 56, 312,
]);
const D_EXTRA_BITS = new Uint8Array([
  0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3,
  4, 4, 4, 4, 5, 5, 5, 5, 6, 6, 6, 6, 7, 7, 7, 7,
  8, 8, 8, 8, 9, 9, 9, 9, 10, 10, 10, 10, 11, 11, 11, 11,
  12, 12, 12, 12, 13, 13, 13, 13, 14, 14, 14, 14, 15, 15, 15, 15,
]);
const D_BASE_VALUE = new Int32Array([
  0, 1, 2, 3, 4, 6, 8, 10, 12, 16,
  20, 24, 28, 36, 44, 52, 60, 76, 92, 108,
  124, 156, 188, 220, 252, 316, 380, 444, 508, 636,
  764, 892, 1020, 1276, 1532, 1788, 2044, 2556, 3068, 3580,
  4092, 5116, 6140, 7164, 8188, 10236, 12284, 14332, 16380, 20476,
  24572, 28668, 32764, 40956, 49148, 57340, 65532, 81916, 98300, 114684,
  131068, 163836, 196604, 229372,
]);

const FREQ_NBITS_TABLE = new Int8Array([
  2, 3, 2, 5, 2, 3, 2, 8, 2, 3, 2, 5, 2, 3, 2, 14,
  2, 3, 2, 5, 2, 3, 2, 8, 2, 3, 2, 5, 2, 3, 2, 14,
]);
const FREQ_VALUE_TABLE = new Int8Array([
  0, 2, 1, 4, 0, 3, 1, -1, 0, 2, 1, 5, 0, 3, 1, -1,
  0, 2, 1, 6, 0, 3, 1, -1, 0, 2, 1, 7, 0, 3, 1, -1,
]);

const textDecoderUtf8 = new TextDecoder('utf-8');
const textDecoderLatin1 = new TextDecoder('latin1');
const textDecoderUtf16be = new TextDecoder('utf-16be', { ignoreBOM: true });

function ascii(bytes, at, len) {
  let s = '';
  for (let i = 0; i < len; i++) s += String.fromCharCode(bytes[at + i]);
  return s;
}

function viewOf(bytes) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function readU64LE(bytes, at) {
  const dv = viewOf(bytes);
  return dv.getBigUint64(at, true);
}

function fseCheckFreq(freq, nsymbols, nstates) {
  let sum = 0;
  for (let i = 0; i < nsymbols; i++) sum += freq[i];
  return sum <= nstates;
}

function fseInitDecoderTable(nstates, nsymbols, freq, out) {
  const nClz = Math.clz32(nstates);
  let sum = 0;
  let idx = 0;
  for (let i = 0; i < nsymbols; i++) {
    const f = freq[i];
    if (f === 0) continue;
    sum += f;
    if (sum > nstates) throw new Error('LZFSE: invalid FSE frequency table sum');
    const k = Math.clz32(f) - nClz;
    const j0 = ((2 * nstates) >> k) - f;
    for (let j = 0; j < f; j++) {
      let ek, delta;
      if (j < j0) {
        ek = k;
        delta = ((f + j) << k) - nstates;
      } else {
        ek = k - 1;
        delta = (j - j0) << (k - 1);
      }
      out[idx++] = ((delta << 16) | ((i & 0xff) << 8) | (ek & 0xff)) | 0;
    }
  }
}

function fseInitValueDecoderTable(nstates, nsymbols, freq, vbits, vbase, totalBitsOut, valueBitsOut, deltaOut, vbaseOut) {
  const nClz = Math.clz32(nstates);
  let idx = 0;
  for (let i = 0; i < nsymbols; i++) {
    const f = freq[i];
    if (f === 0) continue;
    const k = Math.clz32(f) - nClz;
    const j0 = ((2 * nstates) >> k) - f;
    const vb = vbits[i];
    const base = vbase[i];
    for (let j = 0; j < f; j++) {
      valueBitsOut[idx] = vb;
      vbaseOut[idx] = base;
      if (j < j0) {
        totalBitsOut[idx] = k + vb;
        deltaOut[idx] = ((f + j) << k) - nstates;
      } else {
        totalBitsOut[idx] = (k - 1) + vb;
        deltaOut[idx] = (j - j0) << (k - 1);
      }
      idx++;
    }
  }
}

function fseInInit64(src, n, pbuf, bufStart) {
  let accum = 0n;
  let accumNbits;
  if (n !== 0) {
    if (pbuf < bufStart + 8) throw new Error('LZFSE: FSE stream underflow on init (8)');
    pbuf -= 8;
    for (let i = 0; i < 8; i++) {
      accum |= BigInt(src[pbuf + i]) << BigInt(i * 8);
    }
    accumNbits = n + 64;
  } else {
    if (pbuf < bufStart + 7) throw new Error('LZFSE: FSE stream underflow on init (7)');
    pbuf -= 7;
    for (let i = 0; i < 7; i++) {
      accum |= BigInt(src[pbuf + i]) << BigInt(i * 8);
    }
    accumNbits = 56;
  }
  if (accumNbits < 56 || accumNbits >= 64 || (accum >> BigInt(accumNbits)) !== 0n) {
    throw new Error('LZFSE: invalid initial FSE bit stream state');
  }
  return { accum, accumNbits, pbuf };
}

function fseInFlush64(src, stream, bufStart) {
  const nbits = (63 - stream.accumNbits) & -8;
  if (nbits > 0) {
    const nbytes = nbits >> 3;
    const next = stream.pbuf - nbytes;
    if (next < bufStart) throw new Error('LZFSE: FSE stream underflow on flush');
    let incoming = 0n;
    for (let i = 0; i < nbytes; i++) {
      incoming |= BigInt(src[next + i]) << BigInt(i * 8);
    }
    stream.pbuf = next;
    stream.accum = (stream.accum << BigInt(nbits)) | incoming;
    stream.accumNbits += nbits;
  }
}

function fseInPull64(stream, n) {
  if (n < 0 || n > stream.accumNbits) {
    throw new Error('LZFSE: FSE bit pull out of range');
  }
  if (n === 0) return 0;
  stream.accumNbits -= n;
  const shift = BigInt(stream.accumNbits);
  const result = Number(stream.accum >> shift);
  stream.accum &= (1n << shift) - 1n;
  return result;
}

function decodeV1FreqValue(bits) {
  const b = bits & 31;
  const n = FREQ_NBITS_TABLE[b];
  if (n === 8) return { value: 8 + ((bits >>> 4) & 0xf), nbits: n };
  if (n === 14) return { value: 24 + ((bits >>> 4) & 0x3ff), nbits: n };
  return { value: FREQ_VALUE_TABLE[b], nbits: n };
}

function decodeLzfseV2Header(bytes, pos, end) {
  if (pos + 32 > end) throw new Error('LZFSE: truncated bvx2 header');
  const dv = viewOf(bytes);
  const nRawBytes = dv.getUint32(pos + 4, true);
  const v0 = dv.getBigUint64(pos + 8, true);
  const v1 = dv.getBigUint64(pos + 16, true);
  const v2 = dv.getBigUint64(pos + 24, true);

  const nLiterals = Number(v0 & 0xfffffn);
  const nLiteralPayloadBytes = Number((v0 >> 20n) & 0xfffffn);
  const nMatches = Number((v0 >> 40n) & 0xfffffn);
  const literalBits = Number((v0 >> 60n) & 7n) - 7;

  const literalState = [
    Number(v1 & 0x3ffn),
    Number((v1 >> 10n) & 0x3ffn),
    Number((v1 >> 20n) & 0x3ffn),
    Number((v1 >> 30n) & 0x3ffn),
  ];
  const nLmdPayloadBytes = Number((v1 >> 40n) & 0xfffffn);
  const lmdBits = Number((v1 >> 60n) & 7n) - 7;

  const headerSize = Number(v2 & 0xffffffffn);
  const lState = Number((v2 >> 32n) & 0x3ffn);
  const mState = Number((v2 >> 42n) & 0x3ffn);
  const dState = Number((v2 >> 52n) & 0x3ffn);

  if (headerSize < 32 || pos + headerSize > end) {
    throw new Error('LZFSE: invalid bvx2 header size');
  }

  const totalSyms =
    LZFSE_ENCODE_L_SYMBOLS +
    LZFSE_ENCODE_M_SYMBOLS +
    LZFSE_ENCODE_D_SYMBOLS +
    LZFSE_ENCODE_LITERAL_SYMBOLS;
  const freqs = new Uint16Array(totalSyms);

  let src = pos + 32;
  const srcEnd = pos + headerSize;
  if (src !== srcEnd) {
    let accum = 0;
    let accumNbits = 0;
    for (let i = 0; i < totalSyms; i++) {
      while (src < srcEnd && accumNbits + 8 <= 32) {
        accum |= bytes[src] << accumNbits;
        accumNbits += 8;
        src++;
      }
      const { value, nbits } = decodeV1FreqValue(accum);
      if (nbits > accumNbits) throw new Error('LZFSE: truncated frequency table');
      freqs[i] = value;
      accum >>>= nbits;
      accumNbits -= nbits;
    }
    if (accumNbits >= 8 || src !== srcEnd) {
      throw new Error('LZFSE: trailing bytes in bvx2 frequency table');
    }
  }

  return {
    headerSize,
    nRawBytes,
    nLiterals,
    nMatches,
    nLiteralPayloadBytes,
    nLmdPayloadBytes,
    literalBits,
    literalState,
    lmdBits,
    lState,
    mState,
    dState,
    lFreq: freqs.subarray(0, 20),
    mFreq: freqs.subarray(20, 40),
    dFreq: freqs.subarray(40, 104),
    literalFreq: freqs.subarray(104, 360),
  };
}

function decodeLzfseV1Header(bytes, pos, end) {
  const headerSize = 760; // 7*4 + 4 + 4*2 + 4 + 3*2 + 2*(20+20+64+256)
  if (pos + headerSize > end) throw new Error('LZFSE: truncated bvx1 header');
  const dv = viewOf(bytes);
  const nRawBytes = dv.getUint32(pos + 4, true);
  // pos + 8: nPayloadBytes
  const nLiterals = dv.getUint32(pos + 12, true);
  const nMatches = dv.getUint32(pos + 16, true);
  const nLiteralPayloadBytes = dv.getUint32(pos + 20, true);
  const nLmdPayloadBytes = dv.getUint32(pos + 24, true);
  const literalBits = dv.getInt32(pos + 28, true);
  const literalState = [
    dv.getUint16(pos + 32, true),
    dv.getUint16(pos + 34, true),
    dv.getUint16(pos + 36, true),
    dv.getUint16(pos + 38, true),
  ];
  const lmdBits = dv.getInt32(pos + 40, true);
  const lState = dv.getUint16(pos + 44, true);
  const mState = dv.getUint16(pos + 46, true);
  const dState = dv.getUint16(pos + 48, true);
  const readU16Arr = (off, count) => {
    const arr = new Uint16Array(count);
    for (let i = 0; i < count; i++) arr[i] = dv.getUint16(pos + off + i * 2, true);
    return arr;
  };
  return {
    headerSize,
    nRawBytes,
    nLiterals,
    nMatches,
    nLiteralPayloadBytes,
    nLmdPayloadBytes,
    literalBits,
    literalState,
    lmdBits,
    lState,
    mState,
    dState,
    lFreq: readU16Arr(50, 20),
    mFreq: readU16Arr(90, 20),
    dFreq: readU16Arr(130, 64),
    literalFreq: readU16Arr(258, 256),
  };
}

function validateLzfseHeader(h) {
  if (h.nLiterals > LZFSE_LITERALS_PER_BLOCK) throw new Error('LZFSE: nLiterals out of range');
  if (h.nMatches > LZFSE_MATCHES_PER_BLOCK) throw new Error('LZFSE: nMatches out of range');
  if (h.nLiterals % 4 !== 0) throw new Error('LZFSE: nLiterals not multiple of 4');
  for (let i = 0; i < 4; i++) {
    if (h.literalState[i] >= LZFSE_ENCODE_LITERAL_STATES) {
      throw new Error('LZFSE: invalid literal state');
    }
  }
  if (h.lState >= LZFSE_ENCODE_L_STATES) throw new Error('LZFSE: invalid L state');
  if (h.mState >= LZFSE_ENCODE_M_STATES) throw new Error('LZFSE: invalid M state');
  if (h.dState >= LZFSE_ENCODE_D_STATES) throw new Error('LZFSE: invalid D state');
  if (!fseCheckFreq(h.lFreq, LZFSE_ENCODE_L_SYMBOLS, LZFSE_ENCODE_L_STATES)) {
    throw new Error('LZFSE: invalid L frequency table');
  }
  if (!fseCheckFreq(h.mFreq, LZFSE_ENCODE_M_SYMBOLS, LZFSE_ENCODE_M_STATES)) {
    throw new Error('LZFSE: invalid M frequency table');
  }
  if (!fseCheckFreq(h.dFreq, LZFSE_ENCODE_D_SYMBOLS, LZFSE_ENCODE_D_STATES)) {
    throw new Error('LZFSE: invalid D frequency table');
  }
  if (!fseCheckFreq(h.literalFreq, LZFSE_ENCODE_LITERAL_SYMBOLS, LZFSE_ENCODE_LITERAL_STATES)) {
    throw new Error('LZFSE: invalid literal frequency table');
  }
}

function decodeLzvn(src, srcStart, srcEnd, dst, dstStart, dstEnd) {
  let sp = srcStart;
  let dp = dstStart;
  let dPrev = 0;

  while (sp < srcEnd) {
    const opc = src[sp];
    const srcLen = srcEnd - sp;
    const dstLen = dstEnd - dp;

    // eos: 0x06
    if (opc === 0x06) {
      if (srcLen < 8) throw new Error('LZVN: truncated EOS opcode');
      return { srcPos: sp + 8, dstPos: dp, eos: true };
    }
    // nop: 0x0e, 0x16
    if (opc === 0x0e || opc === 0x16) {
      sp += 1;
      continue;
    }

    let L = 0;
    let M = 0;
    let D = dPrev;
    let opcLen = 0;
    let hasLiteral = false;
    let hasMatch = false;

    // sml_l: 0xe1..0xef, lrg_l: 0xe0
    if (opc >= 0xe0 && opc <= 0xef) {
      hasLiteral = true;
      if (opc === 0xe0) {
        if (srcLen <= 2) throw new Error('LZVN: truncated lrg_l');
        opcLen = 2;
        L = src[sp + 1] + 16;
      } else {
        opcLen = 1;
        L = opc & 0x0f;
      }
    }
    // sml_m: 0xf1..0xff, lrg_m: 0xf0
    else if (opc >= 0xf0) {
      hasMatch = true;
      if (opc === 0xf0) {
        if (srcLen <= 2) throw new Error('LZVN: truncated lrg_m');
        opcLen = 2;
        M = src[sp + 1] + 16;
      } else {
        opcLen = 1;
        M = opc & 0x0f;
      }
    }
    // med_d: 0xa0..0xbf
    else if (opc >= 0xa0 && opc <= 0xbf) {
      hasLiteral = true;
      hasMatch = true;
      opcLen = 3;
      L = (opc >>> 3) & 0x03;
      if (srcLen <= opcLen + L) throw new Error('LZVN: truncated med_d');
      const opc23 = src[sp + 1] | (src[sp + 2] << 8);
      M = (((opc & 0x07) << 2) | (opc23 & 0x03)) + 3;
      D = (opc23 >>> 2) & 0x3fff;
    }
    // undefined ranges
    else if (
      (opc >= 0x70 && opc <= 0x7f) ||
      (opc >= 0xd0 && opc <= 0xdf) ||
      (opc & 0x07) === 6 && (opc === 0x1e || opc === 0x26 || opc === 0x2e || opc === 0x36 || opc === 0x3e)
    ) {
      throw new Error(`LZVN: undefined opcode 0x${opc.toString(16)}`);
    }
    // sml_d, lrg_d, pre_d
    else {
      const low3 = opc & 0x07;
      if (low3 === 6) {
        // pre_d (valid only for 0x46,0x4e,0x56,0x5e,0x66,0x6e,0x86,0x8e,0x96,0x9e,0xc6,0xce)
        if (opc < 0x40 || (opc >= 0x70 && opc <= 0x7f) || (opc >= 0xd0 && opc <= 0xdf)) {
          throw new Error(`LZVN: undefined opcode 0x${opc.toString(16)}`);
        }
        hasLiteral = true;
        hasMatch = true;
        opcLen = 1;
        L = (opc >>> 6) & 0x03;
        M = ((opc >>> 3) & 0x07) + 3;
        if (srcLen <= opcLen + L) throw new Error('LZVN: truncated pre_d');
      } else if (low3 === 7) {
        // lrg_d
        hasLiteral = true;
        hasMatch = true;
        opcLen = 3;
        L = (opc >>> 6) & 0x03;
        M = ((opc >>> 3) & 0x07) + 3;
        if (srcLen <= opcLen + L) throw new Error('LZVN: truncated lrg_d');
        D = src[sp + 1] | (src[sp + 2] << 8);
      } else {
        // sml_d
        hasLiteral = true;
        hasMatch = true;
        opcLen = 2;
        L = (opc >>> 6) & 0x03;
        M = ((opc >>> 3) & 0x07) + 3;
        if (srcLen <= opcLen + L) throw new Error('LZVN: truncated sml_d');
        D = ((opc & 0x07) << 8) | src[sp + 1];
      }
    }

    if (hasLiteral) {
      if (srcEnd - sp <= opcLen + L) throw new Error('LZVN: literal overflows source');
      if (dstEnd - dp < L) throw new Error('LZVN: literal overflows destination');
      sp += opcLen;
      for (let i = 0; i < L; i++) dst[dp + i] = src[sp + i];
      sp += L;
      dp += L;
    } else {
      sp += opcLen;
    }

    if (hasMatch) {
      if (D === 0 || D > dp) throw new Error(`LZVN: invalid match distance ${D} at dst ${dp}`);
      if (dstEnd - dp < M) throw new Error('LZVN: match overflows destination');
      for (let i = 0; i < M; i++) dst[dp + i] = dst[dp + i - D];
      dp += M;
      dPrev = D;
    }
  }

  return { srcPos: sp, dstPos: dp, eos: false };
}

/**
 * Decompress an LZFSE stream (bvx2 / bvx1 / bvxn / bvx- / bvx$).
 * @param {Uint8Array} src
 * @param {number} expectedSize
 * @returns {Uint8Array}
 */
export function lzfseDecompress(src, expectedSize) {
  const dst = new Uint8Array(expectedSize);
  const dv = viewOf(src);
  let sp = 0;
  let dp = 0;
  const srcEnd = src.length;
  const dstEnd = expectedSize;

  // Reusable scratch arrays for compressed blocks
  let literalDecoder = null;
  let literals = null;
  let lTotalBits, lValueBits, lDelta, lVbase;
  let mTotalBits, mValueBits, mDelta, mVbase;
  let dTotalBits, dValueBits, dDelta, dVbase;

  while (sp < srcEnd) {
    if (sp + 4 > srcEnd) throw new Error('LZFSE: truncated block magic');
    const magic = dv.getUint32(sp, true);

    if (magic === LZFSE_ENDOFSTREAM_BLOCK_MAGIC) {
      sp += 4;
      break;
    }

    if (magic === LZFSE_UNCOMPRESSED_BLOCK_MAGIC) {
      if (sp + 8 > srcEnd) throw new Error('LZFSE: truncated bvx- header');
      const nRaw = dv.getUint32(sp + 4, true);
      sp += 8;
      if (sp + nRaw > srcEnd) throw new Error('LZFSE: truncated bvx- payload');
      if (dp + nRaw > dstEnd) throw new Error('LZFSE: bvx- overflows destination');
      dst.set(src.subarray(sp, sp + nRaw), dp);
      sp += nRaw;
      dp += nRaw;
      continue;
    }

    if (magic === LZFSE_COMPRESSEDLZVN_BLOCK_MAGIC) {
      if (sp + 12 > srcEnd) throw new Error('LZFSE: truncated bvxn header');
      const nRaw = dv.getUint32(sp + 4, true);
      const nPayload = dv.getUint32(sp + 8, true);
      sp += 12;
      if (sp + nPayload > srcEnd) throw new Error('LZFSE: truncated bvxn payload');
      if (dp + nRaw > dstEnd) throw new Error('LZFSE: bvxn overflows destination');
      const res = decodeLzvn(src, sp, sp + nPayload, dst, dp, dp + nRaw);
      if (res.srcPos !== sp + nPayload || res.dstPos !== dp + nRaw || !res.eos) {
        throw new Error('LZFSE: bvxn block length mismatch');
      }
      sp += nPayload;
      dp += nRaw;
      continue;
    }

    if (magic === LZFSE_COMPRESSEDV1_BLOCK_MAGIC || magic === LZFSE_COMPRESSEDV2_BLOCK_MAGIC) {
      const h = magic === LZFSE_COMPRESSEDV2_BLOCK_MAGIC
        ? decodeLzfseV2Header(src, sp, srcEnd)
        : decodeLzfseV1Header(src, sp, srcEnd);
      validateLzfseHeader(h);

      const litStart = sp + h.headerSize;
      const lmdStart = litStart + h.nLiteralPayloadBytes;
      const blockEnd = lmdStart + h.nLmdPayloadBytes;
      if (blockEnd > srcEnd) throw new Error('LZFSE: truncated compressed block payload');

      if (!literalDecoder) {
        literalDecoder = new Int32Array(LZFSE_ENCODE_LITERAL_STATES);
        literals = new Uint8Array(LZFSE_LITERALS_PER_BLOCK + 64);
        lTotalBits = new Uint8Array(LZFSE_ENCODE_L_STATES);
        lValueBits = new Uint8Array(LZFSE_ENCODE_L_STATES);
        lDelta = new Int16Array(LZFSE_ENCODE_L_STATES);
        lVbase = new Int32Array(LZFSE_ENCODE_L_STATES);
        mTotalBits = new Uint8Array(LZFSE_ENCODE_M_STATES);
        mValueBits = new Uint8Array(LZFSE_ENCODE_M_STATES);
        mDelta = new Int16Array(LZFSE_ENCODE_M_STATES);
        mVbase = new Int32Array(LZFSE_ENCODE_M_STATES);
        dTotalBits = new Uint8Array(LZFSE_ENCODE_D_STATES);
        dValueBits = new Uint8Array(LZFSE_ENCODE_D_STATES);
        dDelta = new Int16Array(LZFSE_ENCODE_D_STATES);
        dVbase = new Int32Array(LZFSE_ENCODE_D_STATES);
      }

      fseInitDecoderTable(LZFSE_ENCODE_LITERAL_STATES, LZFSE_ENCODE_LITERAL_SYMBOLS, h.literalFreq, literalDecoder);
      fseInitValueDecoderTable(LZFSE_ENCODE_L_STATES, LZFSE_ENCODE_L_SYMBOLS, h.lFreq, L_EXTRA_BITS, L_BASE_VALUE, lTotalBits, lValueBits, lDelta, lVbase);
      fseInitValueDecoderTable(LZFSE_ENCODE_M_STATES, LZFSE_ENCODE_M_SYMBOLS, h.mFreq, M_EXTRA_BITS, M_BASE_VALUE, mTotalBits, mValueBits, mDelta, mVbase);
      fseInitValueDecoderTable(LZFSE_ENCODE_D_STATES, LZFSE_ENCODE_D_SYMBOLS, h.dFreq, D_EXTRA_BITS, D_BASE_VALUE, dTotalBits, dValueBits, dDelta, dVbase);

      // Decode literals backwards from lmdStart (bufStart = 0 matches C reference s->src_begin)
      const litStream = fseInInit64(src, h.literalBits, lmdStart, 0);
      let s0 = h.literalState[0];
      let s1 = h.literalState[1];
      let s2 = h.literalState[2];
      let s3 = h.literalState[3];
      for (let i = 0; i < h.nLiterals; i += 4) {
        fseInFlush64(src, litStream, 0);
        let e = literalDecoder[s0];
        s0 = (e >> 16) + fseInPull64(litStream, e & 0xff);
        literals[i] = (e >>> 8) & 0xff;
        e = literalDecoder[s1];
        s1 = (e >> 16) + fseInPull64(litStream, e & 0xff);
        literals[i + 1] = (e >>> 8) & 0xff;
        e = literalDecoder[s2];
        s2 = (e >> 16) + fseInPull64(litStream, e & 0xff);
        literals[i + 2] = (e >>> 8) & 0xff;
        e = literalDecoder[s3];
        s3 = (e >> 16) + fseInPull64(litStream, e & 0xff);
        literals[i + 3] = (e >>> 8) & 0xff;
      }

      // Decode L, M, D triplets backwards from blockEnd (bufStart = lmdStart)
      const lmdStream = fseInInit64(src, h.lmdBits, blockEnd, lmdStart);
      let lState = h.lState;
      let mState = h.mState;
      let dState = h.dState;
      let litPos = 0;
      let D = -1;

      for (let sym = 0; sym < h.nMatches; sym++) {
        fseInFlush64(src, lmdStream, lmdStart);

        const lvb = lValueBits[lState];
        const lRaw = fseInPull64(lmdStream, lTotalBits[lState]);
        const L = lVbase[lState] + (lRaw & ((1 << lvb) - 1));
        lState = lDelta[lState] + (lRaw >>> lvb);
        if (litPos + L > LZFSE_LITERALS_PER_BLOCK + 64) {
          throw new Error('LZFSE: literal cursor out of bounds');
        }

        const mvb = mValueBits[mState];
        const mRaw = fseInPull64(lmdStream, mTotalBits[mState]);
        const M = mVbase[mState] + (mRaw & ((1 << mvb) - 1));
        mState = mDelta[mState] + (mRaw >>> mvb);

        const dvb = dValueBits[dState];
        const dRaw = fseInPull64(lmdStream, dTotalBits[dState]);
        const newD = dVbase[dState] + (dRaw & ((1 << dvb) - 1));
        dState = dDelta[dState] + (dRaw >>> dvb);
        if (newD !== 0) D = newD;

        if (D <= 0 || D > dp + L) {
          throw new Error(`LZFSE: invalid match distance ${D}`);
        }
        if (dp + L + M > dstEnd) {
          throw new Error('LZFSE: output exceeds expected buffer size');
        }

        for (let i = 0; i < L; i++) dst[dp + i] = literals[litPos + i];
        dp += L;
        litPos += L;

        for (let i = 0; i < M; i++) dst[dp + i] = dst[dp + i - D];
        dp += M;
      }

      sp = blockEnd;
      continue;
    }

    throw new Error(`LZFSE: unknown block magic 0x${magic.toString(16)}`);
  }

  return dp === dst.length ? dst : dst.subarray(0, dp);
}

// =============================================================================
// Binary Plist (bplist00) Parser
// =============================================================================

export function parseBplist(bytes) {
  if (bytes.length < 40 || ascii(bytes, 0, 6) !== 'bplist') {
    throw new Error('Not a valid binary plist');
  }
  const dv = viewOf(bytes);
  const trailer = bytes.length - 32;
  const offsetSize = bytes[trailer + 6];
  const refSize = bytes[trailer + 7];
  const numObjects = Number(dv.getBigUint64(trailer + 8, false));
  const topObject = Number(dv.getBigUint64(trailer + 16, false));
  const offsetTableOffset = Number(dv.getBigUint64(trailer + 24, false));

  if (offsetTableOffset + numObjects * offsetSize > trailer) {
    throw new Error('bplist: offset table out of bounds');
  }

  const readUintBE = (at, size) => {
    let n = 0;
    for (let i = 0; i < size; i++) n = n * 256 + bytes[at + i];
    return n;
  };

  let visited = 0;
  const readObj = (ref, depth) => {
    if (depth > 200 || ++visited > 1_000_000) {
      throw new Error('bplist: nesting too deep or too many objects');
    }
    if (ref < 0 || ref >= numObjects) {
      throw new Error(`bplist: object ref ${ref} out of range`);
    }
    let at = readUintBE(offsetTableOffset + ref * offsetSize, offsetSize);
    if (at >= offsetTableOffset) throw new Error('bplist: object offset out of bounds');
    const marker = bytes[at++];
    const type = marker >> 4;
    let length = marker & 0x0f;

    if (type === 0) {
      if (marker === 0x00) return null;
      if (marker === 0x08) return false;
      if (marker === 0x09) return true;
      if (marker === 0x0f) return null; // fill
      throw new Error(`bplist: unsupported singleton marker 0x${marker.toString(16)}`);
    }
    if (type === 1) {
      const byteLen = 1 << length;
      if (at + byteLen > offsetTableOffset) throw new Error('bplist: truncated integer');
      if (length === 3) {
        const bi = dv.getBigInt64(at, false);
        return bi >= BigInt(Number.MIN_SAFE_INTEGER) && bi <= BigInt(Number.MAX_SAFE_INTEGER)
          ? Number(bi)
          : bi.toString();
      }
      if (length === 4) {
        const hi = dv.getBigInt64(at, false);
        const lo = dv.getBigUint64(at + 8, false);
        return ((hi << 64n) | lo).toString();
      }
      return readUintBE(at, byteLen);
    }
    if (type === 2) {
      if (length === 2) return dv.getFloat32(at, false);
      if (length === 3) return dv.getFloat64(at, false);
      throw new Error(`bplist: unsupported real length ${length}`);
    }
    if (type === 3) {
      const secs = dv.getFloat64(at, false);
      return new Date(Date.UTC(2001, 0, 1) + secs * 1000).toISOString();
    }
    if (type === 8) {
      return { __uid: readUintBE(at, length + 1) };
    }

    if (length === 15) {
      const intMarker = bytes[at++];
      if ((intMarker >> 4) !== 1) throw new Error('bplist: expected integer after extended length');
      const width = 1 << (intMarker & 0x0f);
      length = readUintBE(at, width);
      at += width;
    }

    const slice = (size) => {
      if (at + size > offsetTableOffset) throw new Error('bplist: truncated value');
      return bytes.subarray(at, at + size);
    };

    if (type === 4) return slice(length); // Uint8Array data
    if (type === 5) return textDecoderLatin1.decode(slice(length));
    if (type === 6) return textDecoderUtf16be.decode(slice(length * 2));
    if (type === 10 || type === 12) {
      slice(length * refSize);
      const arr = new Array(length);
      for (let i = 0; i < length; i++) {
        arr[i] = readObj(readUintBE(at + i * refSize, refSize), depth + 1);
      }
      return arr;
    }
    if (type === 13) {
      slice(length * refSize * 2);
      const obj = {};
      for (let i = 0; i < length; i++) {
        const key = readObj(readUintBE(at + i * refSize, refSize), depth + 1);
        const val = readObj(readUintBE(at + (length + i) * refSize, refSize), depth + 1);
        obj[String(key)] = val;
      }
      return obj;
    }
    throw new Error(`bplist: unsupported marker 0x${marker.toString(16)}`);
  };

  return readObj(topObject, 0);
}

// =============================================================================
// Minimal XML Plist Parser (works in both Browser and Node.js)
// =============================================================================

function decodeXmlEntities(str) {
  return str.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, ent) => {
    if (ent === 'amp') return '&';
    if (ent === 'lt') return '<';
    if (ent === 'gt') return '>';
    if (ent === 'quot') return '"';
    if (ent === 'apos') return "'";
    if (ent.startsWith('#x')) return String.fromCodePoint(parseInt(ent.slice(2), 16));
    if (ent.startsWith('#')) return String.fromCodePoint(parseInt(ent.slice(1), 10));
    return `&${ent};`;
  });
}

function base64ToBytes(b64) {
  const clean = b64.replace(/\s+/g, '');
  if (typeof atob === 'function') {
    const bin = atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(clean, 'base64'));
}

export function parseXmlPlist(xmlText) {
  // Simple tokenizer-based parser (zero external deps, identical in Node & browser)
  const tagRe = /<\?[\s\S]*?\?>|\x3c!--[\s\S]*?--\x3e|<!DOCTYPE[^>]*>|<\/?([a-zA-Z0-9:_-]+)[^>]*>/g;
  const tokens = [];
  let lastIndex = 0;
  let match;
  while ((match = tagRe.exec(xmlText)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ kind: 'text', value: xmlText.slice(lastIndex, match.index) });
    }
    const raw = match[0];
    if (raw.startsWith('<?') || raw.startsWith('\x3c!--') || raw.startsWith('<!')) {
      // ignore
    } else if (raw.startsWith('</')) {
      tokens.push({ kind: 'close', name: match[1].toLowerCase() });
    } else if (raw.endsWith('/>')) {
      tokens.push({ kind: 'self', name: match[1].toLowerCase() });
    } else {
      tokens.push({ kind: 'open', name: match[1].toLowerCase() });
    }
    lastIndex = tagRe.lastIndex;
  }

  let pos = 0;
  const readTextUntilClose = (name) => {
    let buf = '';
    while (pos < tokens.length) {
      const t = tokens[pos++];
      if (t.kind === 'close' && t.name === name) break;
      if (t.kind === 'text') buf += t.value;
    }
    return decodeXmlEntities(buf);
  };

  const skipWs = () => {
    while (pos < tokens.length && tokens[pos].kind === 'text' && !tokens[pos].value.trim()) {
      pos++;
    }
  };

  const readNode = () => {
    skipWs();
    if (pos >= tokens.length) return null;
    const t = tokens[pos++];
    if (t.kind === 'self') {
      if (t.name === 'true') return true;
      if (t.name === 'false') return false;
      if (t.name === 'dict') return {};
      if (t.name === 'array') return [];
      if (t.name === 'string') return '';
      if (t.name === 'data') return new Uint8Array(0);
      return null;
    }
    if (t.kind !== 'open') return null;
    switch (t.name) {
      case 'plist': {
        const inner = readNode();
        skipWs();
        if (pos < tokens.length && tokens[pos].kind === 'close' && tokens[pos].name === 'plist') pos++;
        return inner;
      }
      case 'dict': {
        const obj = {};
        while (pos < tokens.length) {
          skipWs();
          if (pos >= tokens.length) break;
          if (tokens[pos].kind === 'close' && tokens[pos].name === 'dict') {
            pos++;
            break;
          }
          const keyTok = tokens[pos++];
          if (keyTok.kind !== 'open' || keyTok.name !== 'key') {
            throw new Error('XML plist: expected <key> inside <dict>');
          }
          const key = readTextUntilClose('key');
          obj[key] = readNode();
        }
        return obj;
      }
      case 'array': {
        const arr = [];
        while (pos < tokens.length) {
          skipWs();
          if (pos >= tokens.length) break;
          if (tokens[pos].kind === 'close' && tokens[pos].name === 'array') {
            pos++;
            break;
          }
          arr.push(readNode());
        }
        return arr;
      }
      case 'string':
      case 'key':
      case 'date':
        return readTextUntilClose(t.name);
      case 'integer': {
        const s = readTextUntilClose('integer').trim();
        const n = Number(s);
        return Number.isSafeInteger(n) ? n : s;
      }
      case 'real':
        return Number(readTextUntilClose('real').trim());
      case 'data':
        return base64ToBytes(readTextUntilClose('data'));
      case 'true':
        readTextUntilClose('true');
        return true;
      case 'false':
        readTextUntilClose('false');
        return false;
      default:
        return readTextUntilClose(t.name);
    }
  };

  return readNode();
}

// =============================================================================
// Apple Archive (AA01) Reader
// =============================================================================

const AA_FIXED = { '*': 0, 1: 1, 2: 2, 4: 4, 8: 8, F: 4, G: 20, H: 32, I: 48, J: 64, S: 8, T: 12 };
const AA_BLOB = { A: 2, B: 4, C: 8 };

export function listAppleArchive(bytes) {
  const dv = viewOf(bytes);
  const entries = [];
  let at = 0;
  while (at < bytes.length) {
    if (at + 6 > bytes.length || ascii(bytes, at, 4) !== 'AA01') {
      throw new Error(`Apple Archive: expected AA01 at offset ${at}`);
    }
    const headerLen = dv.getUint16(at + 4, true);
    const end = at + headerLen;
    if (headerLen < 6 || end > bytes.length) {
      throw new Error('Apple Archive: invalid header length');
    }
    const entry = { type: '', path: '', data: null };
    let blobAt = end;
    let p = at + 6;
    while (p < end) {
      if (p + 4 > end) throw new Error('Apple Archive: truncated field header');
      const key = ascii(bytes, p, 3);
      const kind = ascii(bytes, p + 3, 1);
      p += 4;
      if (kind === 'P') {
        const len = dv.getUint16(p, true);
        if (key === 'PAT') entry.path = textDecoderUtf8.decode(bytes.subarray(p + 2, p + 2 + len));
        p += 2 + len;
      } else if (kind in AA_BLOB) {
        const width = AA_BLOB[kind];
        const len = width === 2
          ? dv.getUint16(p, true)
          : width === 4
            ? dv.getUint32(p, true)
            : Number(dv.getBigUint64(p, true));
        if (blobAt + len > bytes.length) throw new Error('Apple Archive: truncated blob data');
        if (key === 'DAT') entry.data = bytes.subarray(blobAt, blobAt + len);
        blobAt += len;
        p += width;
      } else if (kind in AA_FIXED) {
        if (key === 'TYP') entry.type = ascii(bytes, p, 1);
        p += AA_FIXED[kind];
      } else {
        throw new Error(`Apple Archive: unknown field type ${key}${kind}`);
      }
    }
    if (p !== end) throw new Error('Apple Archive: header length mismatch');
    entries.push(entry);
    at = blobAt;
  }
  return entries;
}

// =============================================================================
// AEA1 Profile-0 Signed Shortcut Unpacker
// =============================================================================

function extractCertCommonName(der) {
  if (!(der instanceof Uint8Array)) return null;
  // Scan for OID 2.5.4.3 (06 03 55 04 03) inside DER certificate subject
  const marker = [0x06, 0x03, 0x55, 0x04, 0x03];
  const names = [];
  for (let i = 0; i < der.length - 10; i++) {
    let ok = true;
    for (let j = 0; j < marker.length; j++) {
      if (der[i + j] !== marker[j]) { ok = false; break; }
    }
    if (!ok) continue;
    const tag = der[i + 5];
    const len = der[i + 6];
    if ((tag === 0x0c || tag === 0x13 || tag === 0x16) && len > 0 && i + 7 + len <= der.length) {
      names.push(textDecoderUtf8.decode(der.subarray(i + 7, i + 7 + len)));
    }
  }
  // Typically issuer CN comes first, subject CN second
  return names.length ? names[names.length - 1] : null;
}

async function computeSha256(bytes) {
  if (typeof globalThis.crypto?.subtle?.digest === 'function') {
    const buf = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return new Uint8Array(buf);
  }
  return null;
}

export function parseAea1Container(bytes) {
  const dv = viewOf(bytes);
  if (bytes.length < 12 || ascii(bytes, 0, 4) !== 'AEA1') {
    throw new Error('Not an AEA1 archive');
  }
  const profile = dv.getUint32(4, true) & 0xffffff;
  if (profile !== 0) {
    throw new Error(`Unsupported AEA1 profile ${profile} (only signed profile 0 shortcuts are supported)`);
  }
  const authSize = dv.getUint32(8, true);
  const authData = bytes.subarray(12, 12 + authSize);

  const root = authSize + 0xec;
  if (root + 26 > bytes.length) throw new Error('AEA1: truncated root header');
  const rawSize = Number(readU64LE(bytes, root));
  const segmentSize = dv.getUint32(root + 16, true);
  const perCluster = dv.getUint32(root + 20, true);
  const compression = String.fromCharCode(bytes[root + 24]);
  const checksum = bytes[root + 25];

  if (compression !== 'e' || checksum !== 2) {
    throw new Error(`AEA1: unsupported compression '${compression}' / checksum ${checksum}`);
  }
  const segCount = Math.ceil(rawSize / segmentSize);
  if (segCount < 1 || segCount > perCluster) {
    throw new Error(`AEA1: segment count ${segCount} out of supported range (max ${perCluster})`);
  }
  const headers = authSize + 0x13c;
  const payloadOffset = headers + perCluster * 40 + 32 + perCluster * 32;
  if (payloadOffset > bytes.length) throw new Error('AEA1: truncated segment headers');

  const segments = [];
  let at = payloadOffset;
  for (let i = 0; i < segCount; i++) {
    const h = headers + i * 40;
    const segRawSize = dv.getUint32(h, true);
    const segCompSize = dv.getUint32(h + 4, true);
    const sha256 = bytes.subarray(h + 8, h + 40);
    if (segRawSize > segmentSize || at + segCompSize > bytes.length) {
      throw new Error(`AEA1: invalid segment ${i}`);
    }
    segments.push({
      rawSize: segRawSize,
      sha256,
      data: bytes.subarray(at, at + segCompSize),
    });
    at += segCompSize;
  }
  if (at !== bytes.length) {
    throw new Error('AEA1: file size does not match segment table');
  }

  let signingInfo = null;
  try {
    if (authSize >= 40 && ascii(authData, 0, 6) === 'bplist') {
      const authPlist = parseBplist(authData);
      const chain = authPlist?.SigningCertificateChain;
      if (Array.isArray(chain) && chain.length > 0) {
        signingInfo = {
          mode: 'anyone',
          certCount: chain.length,
          signer: extractCertCommonName(chain[0]) || 'Apple Certificate',
        };
      } else if (authPlist && typeof authPlist === 'object') {
        signingInfo = { mode: 'contacts', keys: Object.keys(authPlist) };
      }
    }
  } catch {
    signingInfo = { mode: 'signed' };
  }

  return { rawSize, segments, signingInfo };
}

/**
 * Parse a .shortcut / .wflow / .plist / .json byte array.
 * Returns { shortcut, format, signed, signingInfo, checksumVerified }.
 */
export async function parseShortcutBytes(inputBytes, options = {}) {
  const bytes = inputBytes instanceof Uint8Array ? inputBytes : new Uint8Array(inputBytes);
  const verifyChecksum = options.verifyChecksum !== false;

  if (bytes.length === 0) throw new Error('Empty shortcut file');

  // Signed AEA1 container
  if (bytes.length >= 4 && ascii(bytes, 0, 4) === 'AEA1') {
    const { rawSize, segments, signingInfo } = parseAea1Container(bytes);
    const out = new Uint8Array(rawSize);
    let offset = 0;
    let checksumVerified = false;
    let allChecksRan = true;

    for (const seg of segments) {
      const raw = seg.data.length === seg.rawSize
        ? seg.data
        : lzfseDecompress(seg.data, seg.rawSize);
      if (raw.length !== seg.rawSize) {
        throw new Error('AEA1: decompressed segment length mismatch');
      }
      if (verifyChecksum) {
        const digest = await computeSha256(raw);
        if (digest) {
          for (let i = 0; i < 32; i++) {
            if (digest[i] !== seg.sha256[i]) {
              throw new Error('AEA1: segment SHA-256 verification failed');
            }
          }
        } else {
          allChecksRan = false;
        }
      } else {
        allChecksRan = false;
      }
      out.set(raw, offset);
      offset += raw.length;
    }
    checksumVerified = verifyChecksum && allChecksRan;

    const entries = listAppleArchive(out);
    const wflow = entries.find((e) => e.type === 'F' && e.path === 'Shortcut.wflow')
      || entries.find((e) => e.type === 'F' && e.path.endsWith('.wflow'));
    if (!wflow?.data) {
      throw new Error('AEA1 archive does not contain Shortcut.wflow');
    }
    const shortcut = parseBplist(wflow.data);
    return { shortcut, format: 'aea1', signed: true, signingInfo, checksumVerified };
  }

  // Unsigned binary plist
  if (bytes.length >= 6 && ascii(bytes, 0, 6) === 'bplist') {
    return {
      shortcut: parseBplist(bytes),
      format: 'bplist',
      signed: false,
      signingInfo: null,
      checksumVerified: false,
    };
  }

  // XML plist or JSON
  const head = textDecoderUtf8.decode(bytes.subarray(0, Math.min(256, bytes.length))).trimStart();
  if (head.startsWith('<?xml') || head.startsWith('<plist') || head.startsWith('<!DOCTYPE plist')) {
    return {
      shortcut: parseXmlPlist(textDecoderUtf8.decode(bytes)),
      format: 'xml-plist',
      signed: false,
      signingInfo: null,
      checksumVerified: false,
    };
  }
  if (head.startsWith('{')) {
    const parsed = JSON.parse(textDecoderUtf8.decode(bytes));
    return {
      shortcut: parsed.shortcut || parsed,
      format: 'json',
      signed: Boolean(parsed.signed),
      signingInfo: parsed.signingInfo || null,
      checksumVerified: Boolean(parsed.checksumVerified),
    };
  }

  throw new Error('Unrecognized file format (expected .shortcut AEA1, bplist00, XML plist, or JSON)');
}
