/*! ios-shortcut-viewer — zero-dependency embeddable iOS Shortcut visualizer */
(function (global) {
  'use strict';

// ---- src/parser.js ----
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
function lzfseDecompress(src, expectedSize) {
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
function parseBplist(bytes) {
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
function parseXmlPlist(xmlText) {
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
function listAppleArchive(bytes) {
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
function parseAea1Container(bytes) {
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
async function parseShortcutBytes(inputBytes, options = {}) {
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

// ---- src/catalog.js ----
/**
 * Action catalog, category styles, condition labels, content item names,
 * and icon color palette for Apple Shortcuts.
 */
const ICON_COLORS = {
  4282601983: { name: 'Red', hex: '#FF4351' },
  4251333119: { name: 'Dark Orange', hex: '#FD6631' },
  4271458815: { name: 'Orange', hex: '#FE9949' },
  4274264319: { name: 'Yellow', hex: '#FEC418' },
  4292093695: { name: 'Green', hex: '#4CD964' },
  431817727:  { name: 'Teal', hex: '#19BD03' },
  1440408063: { name: 'Light Blue', hex: '#55DAE1' },
  463140863:  { name: 'Blue', hex: '#1B9AF7' },
  946986751:  { name: 'Dark Blue', hex: '#3871DE' },
  2071128575: { name: 'Indigo', hex: '#5856D6' },
  3679049983: { name: 'Magenta', hex: '#D849B4' },
  3980825855: { name: 'Pink', hex: '#ED4694' },
  3031607807: { name: 'Taupe', hex: '#9E9B92' },
  2846468607: { name: 'Slate', hex: '#7A7A80' },
  255:        { name: 'Charcoal', hex: '#3A3A3C' },
};
function resolveIconColor(rawColor) {
  if (rawColor === undefined || rawColor === null) {
    return { name: 'Blue', hex: '#1B9AF7' };
  }
  const u32 = (Number(rawColor) >>> 0);
  if (ICON_COLORS[u32]) return ICON_COLORS[u32];
  // Extract RRGGBBAA
  const r = (u32 >>> 24) & 0xff;
  const g = (u32 >>> 16) & 0xff;
  const b = (u32 >>> 8) & 0xff;
  const hex = `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
  return { name: 'Custom', hex };
}
const CATEGORIES = {
  scripting: { label: 'Scripting', color: '#5A6475', bg: '#5A6475' },
  control:   { label: 'Control Flow', color: '#4B6584', bg: '#4B6584' },
  variable:  { label: 'Variables', color: '#E07A22', bg: '#E07A22' },
  web:       { label: 'Web', color: '#1F9D55', bg: '#1F9D55' },
  text:      { label: 'Text', color: '#C99700', bg: '#C99700' },
  data:      { label: 'Data', color: '#2B6CB0', bg: '#2B6CB0' },
  files:     { label: 'Files', color: '#2F7CF6', bg: '#2F7CF6' },
  media:     { label: 'Media', color: '#D9485F', bg: '#D9485F' },
  ui:        { label: 'Prompts & Alerts', color: '#D95D39', bg: '#D95D39' },
  sharing:   { label: 'Sharing', color: '#008B8B', bg: '#008B8B' },
  device:    { label: 'Device', color: '#4A5568', bg: '#4A5568' },
  comment:   { label: 'Comment', color: '#B78A28', bg: '#B78A28' },
  app:       { label: 'App Action', color: '#3871DE', bg: '#3871DE' },
};
const CONDITION_LABELS = {
  0: 'is less than',
  1: 'is less than or equal to',
  2: 'is greater than',
  3: 'is greater than or equal to',
  4: 'is',
  5: 'is not',
  8: 'begins with',
  9: 'ends with',
  99: 'contains',
  100: 'has any value',
  101: 'does not have any value',
  999: 'does not contain',
  1000: 'is in the next',
  1001: 'is in the last',
  1002: 'is today',
  1003: 'is between',
};
const CALENDAR_UNITS = {
  4: 'years',
  8: 'months',
  16: 'days',
  32: 'hours',
  64: 'minutes',
  128: 'seconds',
  8192: 'weeks',
};
const WORKFLOW_TYPES = {
  ActionExtension: 'Share Sheet',
  Watch: 'Apple Watch',
  WatchKit: 'Apple Watch',
  NCWidget: 'Widget',
  MenuBar: 'Menu Bar',
  QuickActions: 'Quick Actions',
  Sleep: 'Sleep Mode',
  ReceivesOnScreenContent: 'On-Screen Content',
};
const CONTENT_ITEM_NAMES = {
  WFAppContentItem: 'App',
  WFAppStoreAppContentItem: 'App Store App',
  WFArticleContentItem: 'Article',
  WFAVAssetContentItem: 'Media',
  WFBooleanContentItem: 'Boolean',
  WFCalendarEventContentItem: 'Calendar Event',
  WFContactContentItem: 'Contact',
  WFDateContentItem: 'Date',
  WFDCMapsLinkContentItem: 'Maps Link',
  WFDictionaryContentItem: 'Dictionary',
  WFEmailAddressContentItem: 'Email Address',
  WFFolderContentItem: 'Folder',
  WFGenericFileContentItem: 'File',
  WFImageContentItem: 'Image',
  WFiTunesProductContentItem: 'iTunes Product',
  WFLocationContentItem: 'Location',
  WFNumberContentItem: 'Number',
  WFPDFContentItem: 'PDF',
  WFPhoneNumberContentItem: 'Phone Number',
  WFPhotoMediaContentItem: 'Photo Media',
  WFReminderContentItem: 'Reminder',
  WFRichTextContentItem: 'Rich Text',
  WFSafariWebPageContentItem: 'Safari Web Page',
  WFStringContentItem: 'Text',
  WFURLContentItem: 'URL',
};
function friendlyContentItem(cls) {
  if (!cls) return '';
  if (CONTENT_ITEM_NAMES[cls]) return CONTENT_ITEM_NAMES[cls];
  return String(cls)
    .replace(/^WF/, '')
    .replace(/ContentItem$/, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .trim();
}
function friendlyWorkflowType(t) {
  return WORKFLOW_TYPES[t] || String(t).replace(/([a-z])([A-Z])/g, '$1 $2');
}

// Inline SVG icon names mapped in viewer.js
// Keys are action identifiers without "is.workflow.actions." prefix (or full id)
const ACTION_CATALOG = {
  // Control Flow
  'conditional':              { title: 'If', category: 'control', icon: 'branch' },
  'choosefrommenu':           { title: 'Choose from Menu', category: 'control', icon: 'menu' },
  'repeat.count':             { title: 'Repeat', category: 'control', icon: 'repeat' },
  'repeat.each':              { title: 'Repeat with Each', category: 'control', icon: 'repeat' },
  'exit':                     { title: 'Stop Shortcut', category: 'control', icon: 'stop' },
  'nothing':                  { title: 'Nothing', category: 'control', icon: 'circle-slash' },
  'delay':                    { title: 'Wait', category: 'control', icon: 'clock' },
  'wait':                     { title: 'Wait', category: 'control', icon: 'clock' },
  'waittoreturn':             { title: 'Wait to Return', category: 'control', icon: 'clock' },
  'runworkflow':              { title: 'Run Shortcut', category: 'control', icon: 'play' },
  'output':                   { title: 'Stop and Output', category: 'control', icon: 'corner-down-right' },
  'return':                   { title: 'Return', category: 'control', icon: 'corner-down-right' },

  // Comments
  'comment':                  { title: 'Comment', category: 'comment', icon: 'note' },

  // Variables
  'setvariable':              { title: 'Set Variable', category: 'variable', icon: 'variable' },
  'getvariable':              { title: 'Get Variable', category: 'variable', icon: 'variable' },
  'appendvariable':           { title: 'Add to Variable', category: 'variable', icon: 'plus-circle' },

  // Text
  'gettext':                  { title: 'Text', category: 'text', icon: 'text' },
  'text.trimwhitespace':      { title: 'Trim Whitespace', category: 'text', icon: 'scissors' },
  'text.split':               { title: 'Split Text', category: 'text', icon: 'scissors' },
  'text.combine':             { title: 'Combine Text', category: 'text', icon: 'text' },
  'text.replace':             { title: 'Replace Text', category: 'text', icon: 'search' },
  'text.match':               { title: 'Match Text', category: 'text', icon: 'search' },
  'text.match.getgroup':      { title: 'Get Group from Matched Text', category: 'text', icon: 'search' },
  'text.changecase':          { title: 'Change Case', category: 'text', icon: 'text' },
  'text.translate':           { title: 'Translate Text', category: 'text', icon: 'globe' },
  'detect.text':              { title: 'Get Text from Input', category: 'text', icon: 'text' },
  'detect.link':              { title: 'Get URLs from Input', category: 'text', icon: 'link' },
  'detect.number':            { title: 'Get Numbers from Input', category: 'text', icon: 'hash' },
  'detect.date':              { title: 'Get Dates from Input', category: 'text', icon: 'calendar' },
  'detect.dictionary':        { title: 'Get Dictionary from Input', category: 'data', icon: 'braces' },
  'detect.address':           { title: 'Get Addresses from Input', category: 'text', icon: 'map-pin' },
  'detect.emailaddress':      { title: 'Get Email Addresses from Input', category: 'text', icon: 'mail' },
  'detect.phonenumber':       { title: 'Get Phone Numbers from Input', category: 'text', icon: 'phone' },
  'base64encode':             { title: 'Base64 Encode', category: 'text', icon: 'code' },
  'urlencode':                { title: 'URL Encode', category: 'web', icon: 'link' },
  'hash':                     { title: 'Generate Hash', category: 'text', icon: 'hash' },

  // Data / Lists / Dictionaries / Numbers
  'count':                    { title: 'Count', category: 'data', icon: 'hash' },
  'getitemtype':              { title: 'Get Type', category: 'data', icon: 'tag' },
  'getitemname':              { title: 'Get Name', category: 'data', icon: 'tag' },
  'setitemname':              { title: 'Set Name', category: 'data', icon: 'tag' },
  'dictionary':               { title: 'Dictionary', category: 'data', icon: 'braces' },
  'getvalueforkey':           { title: 'Get Dictionary Value', category: 'data', icon: 'braces' },
  'setvalueforkey':           { title: 'Set Dictionary Value', category: 'data', icon: 'braces' },
  'list':                     { title: 'List', category: 'data', icon: 'list' },
  'getitemfromlist':          { title: 'Get Item from List', category: 'data', icon: 'list' },
  'filter.files':             { title: 'Filter Files', category: 'files', icon: 'filter' },
  'filter.photos':            { title: 'Find Photos', category: 'media', icon: 'filter' },
  'filter.calendarevents':    { title: 'Find Calendar Events', category: 'device', icon: 'calendar' },
  'filter.reminders':         { title: 'Find Reminders', category: 'device', icon: 'check' },
  'filter.contacts':          { title: 'Find Contacts', category: 'device', icon: 'user' },
  'filter.notes':             { title: 'Find Notes', category: 'device', icon: 'note' },
  'number':                   { title: 'Number', category: 'data', icon: 'hash' },
  'number.random':            { title: 'Random Number', category: 'data', icon: 'hash' },
  'math':                     { title: 'Calculate', category: 'data', icon: 'hash' },
  'calculateexpression':      { title: 'Calculate Expression', category: 'data', icon: 'hash' },
  'round':                    { title: 'Round Number', category: 'data', icon: 'hash' },
  'statistics':               { title: 'Calculate Statistics', category: 'data', icon: 'hash' },
  'format.number':            { title: 'Format Number', category: 'data', icon: 'hash' },
  'date':                     { title: 'Date', category: 'data', icon: 'calendar' },
  'format.date':              { title: 'Format Date', category: 'data', icon: 'calendar' },
  'adjustdate':               { title: 'Adjust Date', category: 'data', icon: 'calendar' },
  'gettimebetweendates':      { title: 'Get Time Between Dates', category: 'data', icon: 'calendar' },

  // Web & Network
  'url':                      { title: 'URL', category: 'web', icon: 'link' },
  'url.expand':               { title: 'Expand URL', category: 'web', icon: 'link' },
  'url.getheaders':           { title: 'Get Headers of URL', category: 'web', icon: 'globe' },
  'downloadurl':              { title: 'Get Contents of URL', category: 'web', icon: 'globe' },
  'openurl':                  { title: 'Open URLs', category: 'web', icon: 'external-link' },
  'getwebpagecontents':       { title: 'Get Contents of Web Page', category: 'web', icon: 'globe' },
  'runjavascriptonwebpage':    { title: 'Run JavaScript on Web Page', category: 'web', icon: 'code' },
  'gethtmlfromrichtext':      { title: 'Make HTML from Rich Text', category: 'web', icon: 'code' },
  'getmarkdownfromrichtext':  { title: 'Make Markdown from Rich Text', category: 'text', icon: 'text' },
  'getrichtextfromhtml':      { title: 'Make Rich Text from HTML', category: 'text', icon: 'text' },
  'getrichtextfrommarkdown':  { title: 'Make Rich Text from Markdown', category: 'text', icon: 'text' },
  'rss':                      { title: 'Get Items from RSS Feed', category: 'web', icon: 'globe' },

  // Files & Archives
  'makezip':                  { title: 'Make Archive', category: 'files', icon: 'archive' },
  'unzip':                    { title: 'Extract Archive', category: 'files', icon: 'archive' },
  'file':                     { title: 'File', category: 'files', icon: 'file' },
  'documentpicker.open':      { title: 'Get File', category: 'files', icon: 'file' },
  'documentpicker.save':      { title: 'Save File', category: 'files', icon: 'file' },
  'file.delete':              { title: 'Delete Files', category: 'files', icon: 'file' },
  'file.getfoldercontents':   { title: 'Get Contents of Folder', category: 'files', icon: 'folder' },
  'file.getlink':             { title: 'Get Link to File', category: 'files', icon: 'link' },
  'file.rename':              { title: 'Rename File', category: 'files', icon: 'file' },
  'file.move':                { title: 'Move File', category: 'files', icon: 'folder' },
  'file.createfolder':        { title: 'Create Folder', category: 'files', icon: 'folder' },
  'file.append':              { title: 'Append to Text File', category: 'files', icon: 'file' },
  'file.getdetails':          { title: 'Get Details of Files', category: 'files', icon: 'file' },
  'makepdf':                  { title: 'Make PDF', category: 'files', icon: 'file' },
  'extracttextfromimage':     { title: 'Extract Text from Image', category: 'media', icon: 'image' },

  // Prompts, Alerts, UI
  'choosefromlist':           { title: 'Choose from List', category: 'ui', icon: 'list-check' },
  'ask':                      { title: 'Ask for Input', category: 'ui', icon: 'prompt' },
  'alert':                    { title: 'Show Alert', category: 'ui', icon: 'bell' },
  'notification':             { title: 'Show Notification', category: 'ui', icon: 'bell' },
  'showresult':               { title: 'Show Result', category: 'ui', icon: 'eye' },
  'previewdocument':          { title: 'Quick Look', category: 'ui', icon: 'eye' },
  'showwebpage':              { title: 'Show Web Page', category: 'web', icon: 'globe' },

  // Sharing & Clipboard
  'setclipboard':             { title: 'Copy to Clipboard', category: 'sharing', icon: 'clipboard' },
  'getclipboard':             { title: 'Get Clipboard', category: 'sharing', icon: 'clipboard' },
  'share':                    { title: 'Share', category: 'sharing', icon: 'share' },
  'airdropdocument':          { title: 'AirDrop', category: 'sharing', icon: 'share' },
  'sendemail':                { title: 'Send Email', category: 'sharing', icon: 'mail' },
  'sendmessage':              { title: 'Send Message', category: 'sharing', icon: 'mail' },

  // Media
  'image.convert':            { title: 'Convert Image', category: 'media', icon: 'image' },
  'image.resize':             { title: 'Resize Image', category: 'media', icon: 'image' },
  'image.crop':               { title: 'Crop Image', category: 'media', icon: 'image' },
  'image.combine':            { title: 'Combine Images', category: 'media', icon: 'image' },
  'image.mask':               { title: 'Mask Image', category: 'media', icon: 'image' },
  'getlastphoto':             { title: 'Get Latest Photos', category: 'media', icon: 'image' },
  'selectphoto':              { title: 'Select Photos', category: 'media', icon: 'image' },
  'takescreenshot':           { title: 'Take Screenshot', category: 'media', icon: 'image' },
  'savetocameraroll':         { title: 'Save to Photo Album', category: 'media', icon: 'image' },
  'generatebarcode':          { title: 'Generate QR Code', category: 'media', icon: 'image' },
  'scanbarcode':              { title: 'Scan QR or Barcode', category: 'media', icon: 'image' },
  'speaktext':                { title: 'Speak Text', category: 'media', icon: 'volume' },
  'playmusic':                { title: 'Play Music', category: 'media', icon: 'volume' },
  'encodemedia':              { title: 'Encode Media', category: 'media', icon: 'image' },

  // Device / System
  'openapp':                  { title: 'Open App', category: 'device', icon: 'app' },
  'getdevicedetails':         { title: 'Get Device Details', category: 'device', icon: 'device' },
  'getbattery':               { title: 'Get Battery Status', category: 'device', icon: 'device' },
  'getcurrentlocation':       { title: 'Get Current Location', category: 'device', icon: 'map-pin' },
  'getcurrentapp':            { title: 'Get Current App', category: 'device', icon: 'app' },
  'runsshscript':             { title: 'Run Script Over SSH', category: 'scripting', icon: 'terminal' },
  'runshellscript':           { title: 'Run Shell Script', category: 'scripting', icon: 'terminal' },
  'getmyworkflows':           { title: 'Get My Shortcuts', category: 'scripting', icon: 'layers' },
  'vibrate':                  { title: 'Vibrate Device', category: 'device', icon: 'device' },
  'dnd.set':                  { title: 'Set Focus', category: 'device', icon: 'device' },
  'wifi.set':                 { title: 'Set Wi-Fi', category: 'device', icon: 'device' },
  'bluetooth.set':            { title: 'Set Bluetooth', category: 'device', icon: 'device' },
  'setbrightness':            { title: 'Set Brightness', category: 'device', icon: 'device' },
  'setvolume':                { title: 'Set Volume', category: 'device', icon: 'volume' },
  'getipaddress':             { title: 'Get Current IP Address', category: 'web', icon: 'globe' },
  'getwifi':                  { title: 'Get Network Details', category: 'device', icon: 'device' },
  'avairy.encode':            { title: 'Encode Media', category: 'media', icon: 'image' },
};
function lookupAction(identifier, params = {}) {
  const shortId = identifier.startsWith('is.workflow.actions.')
    ? identifier.slice('is.workflow.actions.'.length)
    : identifier;
  if (ACTION_CATALOG[shortId]) {
    return { ...ACTION_CATALOG[shortId], shortId, appName: null };
  }
  const desc = params?.AppIntentDescriptor || params?.IntentAppDefinition;
  const appName = desc?.Name || null;
  const rawName = (desc?.AppIntentIdentifier || shortId.split('.').pop() || identifier)
    .replace(/AppIntent$/, '')
    .replace(/Intent$/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/^\w/, (c) => c.toUpperCase())
    .trim();
  return {
    title: rawName || identifier,
    category: appName ? 'app' : 'scripting',
    icon: appName ? 'app' : 'layers',
    shortId,
    appName,
  };
}

// ---- src/ast.js ----
/**
 * Transforms a decoded iOS Shortcut plist into a structured AST with:
 * - Metadata (icon color, surfaces, input types, import questions, signing)
 * - Control-flow tree (If/Otherwise, Choose from Menu, Repeat, Repeat with Each)
 * - UTF-16-accurate WFTextTokenString splitting & Magic Variable UUID links
 * - Rich parameter summaries and collapsible detail entries (headers, bodies, dicts)
 */

const INTERNAL_PARAM_KEYS = new Set([
  'UUID',
  'GroupingIdentifier',
  'WFControlFlowMode',
  'CustomOutputName',
  'AppIntentDescriptor',
  'IntentAppDefinition',
]);

function sanitizeForJson(value) {
  if (value instanceof Uint8Array) {
    return `<binary ${value.length} bytes>`;
  }
  if (Array.isArray(value)) return value.map(sanitizeForJson);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = sanitizeForJson(v);
    }
    return out;
  }
  return value;
}

function formatAggrandizement(agg) {
  if (!agg || typeof agg !== 'object') return null;
  switch (agg.Type) {
    case 'WFCoercionVariableAggrandizement':
      return `as ${friendlyContentItem(agg.CoercionItemClass)}`;
    case 'WFPropertyVariableAggrandizement':
      return agg.PropertyName || null;
    case 'WFDictionaryValueVariableAggrandizement':
      return agg.DictionaryKey ? `["${agg.DictionaryKey}"]` : null;
    case 'WFDateFormatVariableAggrandizement':
      return agg.WFDateFormatStyle || agg.WFDateFormat || 'Formatted Date';
    default:
      return null;
  }
}
function resolveAttachment(att, uuidMap) {
  if (!att || typeof att !== 'object') return null;
  // Unwrap WFTextTokenAttachment or { Type: 'Variable', Variable: { ... } }
  let val = att;
  if (val.WFSerializationType === 'WFTextTokenAttachment' && val.Value) {
    val = val.Value;
  } else if (val.Type === 'Variable' && val.Variable) {
    return resolveAttachment(val.Variable, uuidMap);
  }
  if (!val || typeof val !== 'object') return null;

  const aggs = Array.isArray(val.Aggrandizements)
    ? val.Aggrandizements.map(formatAggrandizement).filter(Boolean)
    : [];

  let kind = 'var';
  let label = val.VariableName || val.OutputName || val.Type || 'Variable';
  let uuid = null;
  let step = null;

  switch (val.Type) {
    case 'ExtensionInput':
      kind = 'input';
      label = 'Shortcut Input';
      break;
    case 'Clipboard':
      kind = 'clipboard';
      label = 'Clipboard';
      break;
    case 'CurrentDate':
      kind = 'date';
      label = 'Current Date';
      break;
    case 'DeviceDetails':
      kind = 'device';
      label = 'Device Details';
      break;
    case 'CurrentApp':
      kind = 'app';
      label = 'Current App';
      break;
    case 'Ask':
      kind = 'ask';
      label = val.Prompt ? `Ask: ${val.Prompt}` : 'Ask Each Time';
      break;
    case 'ActionOutput': {
      kind = 'output';
      uuid = val.OutputUUID || null;
      const target = uuid ? uuidMap.get(uuid) : null;
      step = target?.step ?? null;
      label = target?.customOutputName || val.OutputName || target?.title || 'Action Output';
      break;
    }
    case 'Variable':
      kind = 'var';
      label = val.VariableName || 'Variable';
      break;
    default:
      if (val.OutputUUID) {
        kind = 'output';
        uuid = val.OutputUUID;
        const target = uuidMap.get(uuid);
        step = target?.step ?? null;
        label = target?.customOutputName || val.OutputName || target?.title || label;
      }
      break;
  }

  return { t: 'var', kind, label, uuid, step, aggs };
}

/**
 * Splits a WFTextTokenString using UTF-16 code unit offsets (matching NSRange).
 */
function splitTokenString(tokenObj, uuidMap) {
  if (typeof tokenObj === 'string') {
    return tokenObj.length ? [{ t: 'text', v: tokenObj }] : [];
  }
  if (!tokenObj || typeof tokenObj !== 'object') {
    return tokenObj == null ? [] : [{ t: 'text', v: String(tokenObj) }];
  }
  if (tokenObj.WFSerializationType === 'WFTextTokenAttachment') {
    const v = resolveAttachment(tokenObj, uuidMap);
    return v ? [v] : [];
  }
  const inner = tokenObj.WFSerializationType === 'WFTextTokenString' && tokenObj.Value
    ? tokenObj.Value
    : tokenObj;
  if (typeof inner?.string !== 'string') {
    return [];
  }
  const str = inner.string;
  const attMap = inner.attachmentsByRange || {};
  const ranges = Object.entries(attMap)
    .map(([rangeKey, value]) => {
      const nums = rangeKey.match(/\d+/g);
      if (!nums || nums.length < 2) return null;
      return { start: Number(nums[0]), length: Number(nums[1]), value };
    })
    .filter(Boolean)
    .sort((a, b) => a.start - b.start);

  const tokens = [];
  let cursor = 0;
  for (const r of ranges) {
    if (r.start > cursor) {
      const txt = str.slice(cursor, r.start);
      if (txt) tokens.push({ t: 'text', v: txt });
    }
    const resolved = resolveAttachment(r.value, uuidMap);
    if (resolved) tokens.push(resolved);
    cursor = Math.max(cursor, r.start + r.length);
  }
  if (cursor < str.length) {
    const tail = str.slice(cursor);
    if (tail) tokens.push({ t: 'text', v: tail });
  }
  return tokens;
}

function tokensFromValue(val, uuidMap) {
  if (val === null || val === undefined) return [];
  if (typeof val === 'string') return val ? [{ t: 'text', v: val }] : [];
  if (typeof val === 'number' || typeof val === 'boolean') return [{ t: 'text', v: String(val) }];
  if (Array.isArray(val)) {
    const out = [];
    val.forEach((item, idx) => {
      if (idx > 0) out.push({ t: 'text', v: ', ' });
      out.push(...tokensFromValue(item, uuidMap));
    });
    return out;
  }
  if (typeof val === 'object') {
    if (val.WFSerializationType === 'WFTextTokenString') {
      return splitTokenString(val, uuidMap);
    }
    if (val.WFSerializationType === 'WFTextTokenAttachment') {
      const v = resolveAttachment(val, uuidMap);
      return v ? [v] : [];
    }
    if (val.WFSerializationType === 'WFQuantityFieldValue' && val.Value) {
      const mag = tokensFromValue(val.Value.Magnitude, uuidMap);
      const unit = val.Value.Unit ? ` ${val.Value.Unit}` : '';
      return [...mag, ...(unit ? [{ t: 'text', v: unit }] : [])];
    }
    if (
      val.WFSerializationType === 'WFNumberSubstitutableState' ||
      val.WFSerializationType === 'WFBooleanSubstitutableState' ||
      val.WFSerializationType === 'WFStringSubstitutableState' ||
      val.WFSerializationType === 'WFLinkEnumerationSubstitutableState' ||
      val.WFSerializationType === 'WFTokenAttachmentParameterState' ||
      val.WFSerializationType === 'WFTokenStringParameterState'
    ) {
      return tokensFromValue(val.Value, uuidMap);
    }
    if (val.Type && (val.Type === 'Variable' || val.Type === 'ActionOutput' || val.Type === 'ExtensionInput' || val.Type === 'Clipboard' || val.Type === 'CurrentDate' || val.Type === 'DeviceDetails' || val.Type === 'CurrentApp' || val.Type === 'Ask')) {
      const v = resolveAttachment(val, uuidMap);
      return v ? [v] : [];
    }
    return [{ t: 'text', v: JSON.stringify(sanitizeForJson(val)) }];
  }
  return [{ t: 'text', v: String(val) }];
}

function parseDictFieldValue(field, uuidMap) {
  const inner = field?.WFSerializationType === 'WFDictionaryFieldValue' ? field.Value : field;
  const items = inner?.WFDictionaryFieldValueItems;
  if (!Array.isArray(items)) return [];
  return items.map((item) => {
    const keyTokens = tokensFromValue(item.WFKey, uuidMap);
    const typeCode = item.WFItemType;
    let typeName = 'Text';
    let valueTokens = [];
    let nested = null;
    if (typeCode === 0) {
      typeName = 'Text';
      valueTokens = tokensFromValue(item.WFValue, uuidMap);
    } else if (typeCode === 1) {
      typeName = 'Dictionary';
      const sub = item.WFValue?.Value || item.WFValue;
      nested = parseDictFieldValue(sub, uuidMap);
    } else if (typeCode === 2) {
      typeName = 'Array';
      const arr = item.WFValue?.Value;
      if (Array.isArray(arr)) {
        nested = arr.map((el) => {
          if (typeof el === 'string') return { key: [], type: 'Text', tokens: [{ t: 'text', v: el }] };
          if (el && typeof el === 'object' && 'WFItemType' in el) {
            return {
              key: [],
              type: el.WFItemType === 3 ? 'Number' : el.WFItemType === 4 ? 'Boolean' : 'Item',
              tokens: tokensFromValue(el.WFValue, uuidMap),
            };
          }
          return { key: [], type: 'Item', tokens: tokensFromValue(el, uuidMap) };
        });
      }
    } else if (typeCode === 3) {
      typeName = 'Number';
      valueTokens = tokensFromValue(item.WFValue, uuidMap);
    } else if (typeCode === 4) {
      typeName = 'Boolean';
      valueTokens = tokensFromValue(item.WFValue, uuidMap);
    } else if (typeCode === 5) {
      typeName = 'File';
      valueTokens = tokensFromValue(item.WFValue, uuidMap);
    } else {
      typeName = `Type ${typeCode}`;
      valueTokens = tokensFromValue(item.WFValue, uuidMap);
    }
    return { key: keyTokens, type: typeName, tokens: valueTokens, nested };
  });
}

function formatConditionRow(row, uuidMap) {
  const opCode = row.WFCondition ?? row.Operator;
  const opLabel = CONDITION_LABELS[opCode] ?? `op(${opCode})`;

  // Left-hand side
  let left = [];
  if (row.WFInput) {
    left = tokensFromValue(row.WFInput, uuidMap);
  } else if (row.Property) {
    left = [{ t: 'text', v: row.Property }];
  }

  // Unary operators (has any value / does not have any value / is today)
  if (opCode === 100 || opCode === 101 || opCode === 1002) {
    return [...left, { t: 'op', v: opLabel }];
  }

  // Right-hand side
  let right = [];
  if ('WFConditionalActionString' in row) {
    right = tokensFromValue(row.WFConditionalActionString, uuidMap);
  } else if ('WFNumberValue' in row) {
    right = tokensFromValue(row.WFNumberValue, uuidMap);
  } else if ('WFBooleanValue' in row) {
    right = [{ t: 'text', v: row.WFBooleanValue ? 'True' : 'False' }];
  } else if ('WFEnumerationValue' in row) {
    right = tokensFromValue(row.WFEnumerationValue, uuidMap);
  } else if ('WFDuration' in row) {
    right = tokensFromValue(row.WFDuration, uuidMap);
  } else if (row.Values && typeof row.Values === 'object') {
    const vals = row.Values;
    if ('String' in vals) right = tokensFromValue(vals.String, uuidMap);
    else if ('Number' in vals && 'Unit' in vals && (opCode === 1000 || opCode === 1001)) {
      right = [...tokensFromValue(vals.Number, uuidMap), { t: 'text', v: ` ${CALENDAR_UNITS[vals.Unit] || ''}`.trimEnd() }];
    } else if ('Number' in vals) right = tokensFromValue(vals.Number, uuidMap);
    else if ('Bool' in vals) right = [{ t: 'text', v: vals.Bool ? 'True' : 'False' }];
    else if ('Enumeration' in vals) right = tokensFromValue(vals.Enumeration, uuidMap);
    else if ('Email' in vals) right = tokensFromValue(vals.Email, uuidMap);
    else if ('Phone' in vals) right = tokensFromValue(vals.Phone, uuidMap);
    else if ('Date' in vals && 'AnotherDate' in vals) {
      right = [...tokensFromValue(vals.Date, uuidMap), { t: 'op', v: 'and' }, ...tokensFromValue(vals.AnotherDate, uuidMap)];
    } else if ('Date' in vals) right = tokensFromValue(vals.Date, uuidMap);
    else if ('ContactHandle' in vals) right = tokensFromValue(vals.ContactHandle, uuidMap);
  }

  return [...left, { t: 'op', v: opLabel }, ...right];
}

function formatIfHeader(params, uuidMap) {
  if (params.WFConditions?.WFSerializationType === 'WFContentPredicateTableTemplate' && params.WFConditions.Value) {
    const tpl = params.WFConditions.Value;
    const prefix = tpl.WFActionParameterFilterPrefix === 0 ? 'any' : 'all';
    const rows = Array.isArray(tpl.WFActionParameterFilterTemplates)
      ? tpl.WFActionParameterFilterTemplates
      : [];
    const tokens = [];
    if (rows.length > 1) {
      tokens.push({ t: 'op', v: prefix === 'any' ? 'ANY:' : 'ALL:' });
    }
    rows.forEach((row, idx) => {
      if (idx > 0) tokens.push({ t: 'op', v: prefix === 'any' ? 'OR' : 'AND' });
      tokens.push(...formatConditionRow(row, uuidMap));
    });
    return tokens;
  }
  return formatConditionRow(params, uuidMap);
}

function buildActionSummary(shortId, params, uuidMap) {
  const details = [];
  let summary = [];
  let commentText = null;
  let badge = null;

  switch (shortId) {
    case 'comment':
      commentText = typeof params.WFCommentActionText === 'string'
        ? params.WFCommentActionText
        : '';
      break;

    case 'setvariable':
      summary = [
        { t: 'text', v: 'Set ' },
        { t: 'var', kind: 'var', label: params.WFVariableName || 'Variable', uuid: null, step: null, aggs: [] },
        { t: 'text', v: ' to ' },
        ...tokensFromValue(params.WFInput, uuidMap),
      ];
      break;

    case 'appendvariable':
      summary = [
        { t: 'text', v: 'Add ' },
        ...tokensFromValue(params.WFInput, uuidMap),
        { t: 'text', v: ' to ' },
        { t: 'var', kind: 'var', label: params.WFVariableName || 'Variable', uuid: null, step: null, aggs: [] },
      ];
      break;

    case 'getvariable':
      summary = [
        { t: 'var', kind: 'var', label: params.WFVariable?.Value?.VariableName || params.WFVariableName || 'Variable', uuid: null, step: null, aggs: [] },
      ];
      break;

    case 'gettext': {
      const tokens = tokensFromValue(params.WFTextActionText, uuidMap);
      const plain = tokens.map((t) => (t.t === 'text' ? t.v : '')).join('');
      if (plain.length > 90 || plain.includes('\n')) {
        const preview = plain.replace(/\s+/g, ' ').slice(0, 72) + (plain.length > 72 ? '…' : '');
        summary = [{ t: 'text', v: preview }];
        details.push({ kind: 'tokens', label: 'Text', tokens });
      } else {
        summary = tokens;
      }
      break;
    }

    case 'count':
      summary = [
        { t: 'text', v: params.WFCountType || 'Items' },
        ...(params.Input ? [{ t: 'text', v: ' in ' }, ...tokensFromValue(params.Input, uuidMap)] : []),
      ];
      break;

    case 'choosefromlist': {
      summary = tokensFromValue(params.WFInput, uuidMap);
      if (params.WFChooseFromListActionPrompt) {
        details.push({ kind: 'tokens', label: 'Prompt', tokens: tokensFromValue(params.WFChooseFromListActionPrompt, uuidMap) });
      }
      const flags = [];
      if (params.WFChooseFromListActionSelectMultiple) flags.push('Select Multiple');
      if (params.WFChooseFromListActionSelectAllInitially) flags.push('Select All Initially');
      if (flags.length) details.push({ kind: 'kv', label: 'Options', value: flags.join(' · ') });
      break;
    }

    case 'makezip':
      summary = [
        ...(params.WFArchiveFormat ? [{ t: 'text', v: `${params.WFArchiveFormat} from ` }] : [{ t: 'text', v: 'ZIP from ' }]),
        ...tokensFromValue(params.WFInput, uuidMap),
      ];
      if (params.WFZIPName) {
        details.push({ kind: 'tokens', label: 'Archive Name', tokens: tokensFromValue(params.WFZIPName, uuidMap) });
      }
      break;

    case 'getitemtype':
    case 'getitemname':
    case 'text.trimwhitespace':
    case 'setclipboard':
    case 'detect.text':
    case 'detect.link':
    case 'detect.number':
    case 'detect.dictionary':
    case 'detect.date':
    case 'openurl':
    case 'previewdocument':
    case 'share':
    case 'urlencode':
    case 'base64encode':
      summary = tokensFromValue(params.WFInput ?? params.WFURL, uuidMap);
      if (shortId === 'base64encode' && params.WFEncodeMode) {
        badge = params.WFEncodeMode;
      }
      break;

    case 'notification': {
      const body = tokensFromValue(params.WFNotificationActionBody, uuidMap);
      if (params.WFNotificationActionTitle) {
        summary = [...tokensFromValue(params.WFNotificationActionTitle, uuidMap), { t: 'op', v: '—' }, ...body];
      } else {
        summary = body;
      }
      if (params.WFNotificationActionSound === false) {
        details.push({ kind: 'kv', label: 'Sound', value: 'Off' });
      }
      break;
    }

    case 'alert':
      summary = tokensFromValue(params.WFAlertActionTitle || params.WFAlertActionMessage, uuidMap);
      if (params.WFAlertActionTitle && params.WFAlertActionMessage) {
        details.push({ kind: 'tokens', label: 'Message', tokens: tokensFromValue(params.WFAlertActionMessage, uuidMap) });
      }
      break;

    case 'showresult':
      summary = tokensFromValue(params.Text, uuidMap);
      break;

    case 'downloadurl': {
      const method = params.WFHTTPMethod || 'GET';
      badge = method;
      summary = tokensFromValue(params.WFURL, uuidMap);
      if (params.WFHTTPHeaders) {
        const rows = parseDictFieldValue(params.WFHTTPHeaders, uuidMap);
        if (rows.length) details.push({ kind: 'dict', label: 'Headers', rows });
      }
      if (params.WFHTTPBodyType) {
        details.push({ kind: 'kv', label: 'Body Type', value: params.WFHTTPBodyType });
      }
      if (params.WFFormValues) {
        const rows = parseDictFieldValue(params.WFFormValues, uuidMap);
        if (rows.length) details.push({ kind: 'dict', label: 'Form Body', rows });
      }
      if (params.WFJSONValues) {
        const rows = parseDictFieldValue(params.WFJSONValues, uuidMap);
        if (rows.length) details.push({ kind: 'dict', label: 'JSON Body', rows });
      }
      if (params.WFRequestVariable) {
        details.push({ kind: 'tokens', label: 'File/Body', tokens: tokensFromValue(params.WFRequestVariable, uuidMap) });
      }
      break;
    }

    case 'url':
      summary = tokensFromValue(params.WFURLActionURL, uuidMap);
      break;

    case 'dictionary': {
      const rows = parseDictFieldValue(params.WFItems, uuidMap);
      summary = [{ t: 'text', v: `${rows.length} ${rows.length === 1 ? 'item' : 'items'}` }];
      if (rows.length) details.push({ kind: 'dict', label: 'Entries', rows });
      break;
    }

    case 'getvalueforkey': {
      const getType = params.WFGetDictionaryValueType || 'Value';
      summary = [
        { t: 'text', v: `${getType} for ` },
        ...tokensFromValue(params.WFDictionaryKey, uuidMap),
        { t: 'text', v: ' in ' },
        ...tokensFromValue(params.WFInput, uuidMap),
      ];
      break;
    }

    case 'setvalueforkey':
      summary = [
        { t: 'text', v: 'Set ' },
        ...tokensFromValue(params.WFDictionaryKey, uuidMap),
        { t: 'text', v: ' to ' },
        ...tokensFromValue(params.WFDictionaryValue, uuidMap),
        { t: 'text', v: ' in ' },
        ...tokensFromValue(params.WFDictionary, uuidMap),
      ];
      break;

    case 'list': {
      const items = Array.isArray(params.WFItems) ? params.WFItems : [];
      summary = [{ t: 'text', v: `${items.length} ${items.length === 1 ? 'item' : 'items'}` }];
      items.forEach((it, idx) => {
        const val = it?.WFValue ?? it;
        details.push({ kind: 'tokens', label: `#${idx + 1}`, tokens: tokensFromValue(val, uuidMap) });
      });
      break;
    }

    case 'getitemfromlist':
      summary = [
        { t: 'text', v: `${params.WFItemSpecifier || 'First Item'} from ` },
        ...tokensFromValue(params.WFInput, uuidMap),
      ];
      break;

    case 'ask':
      summary = tokensFromValue(params.WFAskActionPrompt, uuidMap);
      if (params.WFInputType) badge = params.WFInputType;
      if (params.WFAskActionDefaultAnswer) {
        details.push({ kind: 'tokens', label: 'Default', tokens: tokensFromValue(params.WFAskActionDefaultAnswer, uuidMap) });
      }
      break;

    case 'runworkflow':
      summary = tokensFromValue(params.WFWorkflowName || params.WFWorkflow?.workflowName, uuidMap);
      if (params.WFInput) {
        details.push({ kind: 'tokens', label: 'Input', tokens: tokensFromValue(params.WFInput, uuidMap) });
      }
      break;

    case 'delay':
    case 'wait':
      summary = [...tokensFromValue(params.WFDelayTime, uuidMap), { t: 'text', v: ' seconds' }];
      break;

    case 'text.split':
      summary = [
        ...tokensFromValue(params.text, uuidMap),
        { t: 'op', v: 'by' },
        { t: 'text', v: params.WFTextSeparator || 'New Lines' },
      ];
      break;

    case 'text.combine':
      summary = [
        ...tokensFromValue(params.text, uuidMap),
        { t: 'op', v: 'with' },
        { t: 'text', v: params.WFTextSeparator || 'New Lines' },
      ];
      break;

    case 'text.replace':
      summary = [
        ...tokensFromValue(params.WFReplaceTextFind, uuidMap),
        { t: 'op', v: '→' },
        ...tokensFromValue(params.WFReplaceTextReplace, uuidMap),
      ];
      if (params.WFInput) details.push({ kind: 'tokens', label: 'In', tokens: tokensFromValue(params.WFInput, uuidMap) });
      if (params.WFReplaceTextRegularExpression) badge = 'Regex';
      break;

    case 'text.match':
      summary = tokensFromValue(params.WFMatchTextPattern, uuidMap);
      if (params.text) details.push({ kind: 'tokens', label: 'In', tokens: tokensFromValue(params.text, uuidMap) });
      break;

    case 'output':
      summary = tokensFromValue(params.WFOutput, uuidMap);
      break;

    case 'exit':
    case 'nothing':
      break;

    default: {
      // Generic fallback for unknown actions / App Intents
      const entries = Object.entries(params).filter(([k]) => !INTERNAL_PARAM_KEYS.has(k));
      if (entries.length === 1) {
        summary = tokensFromValue(entries[0][1], uuidMap);
      } else {
        for (const [k, v] of entries) {
          const niceKey = k.replace(/^WF/, '').replace(/([a-z])([A-Z])/g, '$1 $2');
          if (v?.WFSerializationType === 'WFDictionaryFieldValue') {
            const rows = parseDictFieldValue(v, uuidMap);
            details.push({ kind: 'dict', label: niceKey, rows });
          } else {
            details.push({ kind: 'tokens', label: niceKey, tokens: tokensFromValue(v, uuidMap) });
          }
        }
      }
      break;
    }
  }

  return { summary, details, commentText, badge };
}

function countTreeStats(nodes) {
  let actions = 0;
  let branches = 0;
  for (const n of nodes) {
    if (n.kind === 'action') {
      actions += 1;
    } else if (n.kind === 'block') {
      branches += 1;
      for (const br of n.branches) {
        const sub = countTreeStats(br.children);
        br.actionCount = sub.actions;
        br.nestedBranchCount = sub.branches;
        actions += sub.actions;
        branches += sub.branches;
      }
      n.actionCount = n.branches.reduce((a, b) => a + b.actionCount, 0);
      n.nestedBranchCount = n.branches.reduce((a, b) => a + b.nestedBranchCount, 0);
    }
  }
  return { actions, branches };
}

/**
 * Build a complete visualization AST from a parsed shortcut plist.
 */
function buildShortcutAst(parsedResult, options = {}) {
  const wf = parsedResult.shortcut || parsedResult;
  const rawActions = Array.isArray(wf.WFWorkflowActions) ? wf.WFWorkflowActions : [];
  const importQuestions = Array.isArray(wf.WFWorkflowImportQuestions) ? wf.WFWorkflowImportQuestions : [];
  const importQByIndex = new Map();
  for (const q of importQuestions) {
    if (typeof q.ActionIndex === 'number') {
      importQByIndex.set(q.ActionIndex, q.Text || 'Import Question');
    }
  }

  // First pass: build UUID -> action metadata map for Magic Variable links
  const uuidMap = new Map();
  rawActions.forEach((act, idx) => {
    const p = act.WFWorkflowActionParameters || {};
    if (p.UUID) {
      const info = lookupAction(act.WFWorkflowActionIdentifier || '', p);
      uuidMap.set(p.UUID, {
        step: idx + 1,
        title: info.title,
        customOutputName: p.CustomOutputName || null,
      });
    }
  });

  // Second pass: build nested control-flow tree
  const root = [];
  const stack = [{ list: root, block: null }];
  const blockTypes = new Set([
    'is.workflow.actions.conditional',
    'is.workflow.actions.choosefrommenu',
    'is.workflow.actions.repeat.count',
    'is.workflow.actions.repeat.each',
  ]);

  rawActions.forEach((act, idx) => {
    const id = act.WFWorkflowActionIdentifier || 'unknown';
    const p = act.WFWorkflowActionParameters || {};
    const step = idx + 1;
    const mode = p.WFControlFlowMode;
    const groupId = p.GroupingIdentifier || null;
    const info = lookupAction(id, p);
    const importQuestion = importQByIndex.get(idx) || null;

    if (blockTypes.has(id) && (mode === 0 || mode === 1 || mode === 2)) {
      if (mode === 0) {
        let blockKind = 'if';
        let headerTokens = [];
        let title = info.title;
        let branchLabel = 'Then';
        if (id === 'is.workflow.actions.conditional') {
          blockKind = 'if';
          title = 'If';
          headerTokens = formatIfHeader(p, uuidMap);
          branchLabel = 'If';
        } else if (id === 'is.workflow.actions.choosefrommenu') {
          blockKind = 'menu';
          title = 'Menu';
          headerTokens = tokensFromValue(p.WFMenuPrompt || 'Choose from Menu', uuidMap);
          branchLabel = null;
        } else if (id === 'is.workflow.actions.repeat.count') {
          blockKind = 'repeat';
          title = 'Repeat';
          headerTokens = [...tokensFromValue(p.WFRepeatCount ?? 1, uuidMap), { t: 'text', v: ' times' }];
          branchLabel = 'Repeat';
        } else if (id === 'is.workflow.actions.repeat.each') {
          blockKind = 'repeat-each';
          title = 'Repeat with Each';
          headerTokens = tokensFromValue(p.WFInput, uuidMap);
          branchLabel = 'Each item';
        }

        const blockNode = {
          kind: 'block',
          blockKind,
          id,
          step,
          uuid: p.UUID || null,
          groupId,
          title,
          headerTokens,
          branches: [],
          actionCount: 0,
          nestedBranchCount: 0,
          endStep: null,
        };

        if (blockKind === 'menu') {
          // Menu options arrive as mode 1 nodes
          stack[stack.length - 1].list.push(blockNode);
          stack.push({ list: [], block: blockNode, branch: null });
        } else {
          const initialBranch = {
            kind: 'branch',
            label: branchLabel,
            step,
            isElse: false,
            children: [],
            actionCount: 0,
            nestedBranchCount: 0,
          };
          blockNode.branches.push(initialBranch);
          stack[stack.length - 1].list.push(blockNode);
          stack.push({ list: initialBranch.children, block: blockNode, branch: initialBranch });
        }
        return;
      }

      if (mode === 1) {
        // Find matching block on stack
        let top = stack[stack.length - 1];
        if (top.block && (!groupId || top.block.groupId === groupId)) {
          const blockNode = top.block;
          const isMenu = blockNode.blockKind === 'menu';
          const newBranch = {
            kind: 'branch',
            label: isMenu ? (p.WFMenuItemTitle || 'Option') : 'Otherwise',
            step,
            isElse: !isMenu,
            children: [],
            actionCount: 0,
            nestedBranchCount: 0,
          };
          blockNode.branches.push(newBranch);
          top.list = newBranch.children;
          top.branch = newBranch;
          return;
        }
      }

      if (mode === 2) {
        // Close matching block
        let matchIdx = -1;
        for (let s = stack.length - 1; s >= 1; s--) {
          if (stack[s].block && (!groupId || stack[s].block.groupId === groupId)) {
            matchIdx = s;
            break;
          }
        }
        if (matchIdx !== -1) {
          stack[matchIdx].block.endStep = step;
          stack.length = matchIdx;
          return;
        }
      }
    }

    const { summary, details, commentText, badge } = buildActionSummary(info.shortId, p, uuidMap);
    const node = {
      kind: 'action',
      step,
      id,
      shortId: info.shortId,
      title: info.title,
      category: info.category,
      icon: info.icon,
      appName: info.appName,
      uuid: p.UUID || null,
      customOutputName: p.CustomOutputName || null,
      importQuestion,
      badge,
      summary,
      details,
      commentText,
    };
    stack[stack.length - 1].list.push(node);
  });

  const stats = countTreeStats(root);
  const iconColor = resolveIconColor(wf.WFWorkflowIcon?.WFWorkflowIconStartColor);
  const workflowTypes = Array.isArray(wf.WFWorkflowTypes) ? wf.WFWorkflowTypes.map(friendlyWorkflowType) : [];
  const inputTypes = Array.isArray(wf.WFWorkflowInputContentItemClasses)
    ? wf.WFWorkflowInputContentItemClasses.map(friendlyContentItem)
    : [];

  return {
    meta: {
      name: options.name || wf.name || 'Untitled Shortcut',
      iconColor: iconColor.hex,
      iconColorName: iconColor.name,
      iconGlyph: wf.WFWorkflowIcon?.WFWorkflowIconGlyphNumber ?? null,
      clientVersion: wf.WFWorkflowClientVersion ?? null,
      workflowTypes,
      inputTypes,
      inputCount: inputTypes.length,
      importQuestionsCount: importQuestions.length,
      totalActions: rawActions.length,
      leafActions: stats.actions,
      totalBranches: stats.branches,
      format: parsedResult.format || 'unknown',
      signed: Boolean(parsedResult.signed),
      signingInfo: parsedResult.signingInfo || null,
      checksumVerified: Boolean(parsedResult.checksumVerified),
    },
    tree: root,
    raw: options.includeRaw === false ? null : sanitizeForJson(wf),
  };
}

// ---- src/viewer.js ----
/**
 * <ios-shortcut-viewer> Shadow-DOM Web Component.
 * Zero dependencies; supports:
 *   - <ios-shortcut-viewer src="MyShortcut.shortcut"></ios-shortcut-viewer>
 *   - <ios-shortcut-viewer> with an embedded application/json child block
 *   - <ios-shortcut-viewer dropzone></ios-shortcut-viewer>
 * Attributes:
 *   - src        URL to a .shortcut, .wflow, .plist, or .json file
 *   - title      Override display title
 *   - theme      "auto" | "light" | "dark" (default: "auto")
 *   - collapsed  Start with all branches folded
 *   - max-height Optional CSS max-height for scrollable embedded card
 *   - dropzone   Show drag-and-drop / file-picker UI when no shortcut is loaded (or add "Open file" button)
 */



const ICONS = {
  shortcut: '<path d="M12 3l8 4.5-8 4.5L4 7.5 12 3z"/><path d="M4 12l8 4.5 8-4.5"/><path d="M4 16.5L12 21l8-4.5"/>',
  branch: '<circle cx="6" cy="6" r="2.2"/><circle cx="18" cy="6" r="2.2"/><circle cx="6" cy="18" r="2.2"/><path d="M6 8.2V15.8M18 8.2c0 4-6 3.5-6 7.6"/>',
  menu: '<line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="14" y2="18"/>',
  repeat: '<path d="M17 2l4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
  stop: '<rect x="5" y="5" width="14" height="14" rx="3"/>',
  'circle-slash': '<circle cx="12" cy="12" r="9"/><line x1="8" y1="16" x2="16" y2="8"/>',
  clock: '<circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/>',
  play: '<polygon points="6 4 20 12 6 20 6 4"/>',
  'corner-down-right': '<polyline points="15 10 20 15 15 20"/><path d="M4 4v7a4 4 0 0 0 4 4h12"/>',
  note: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/>',
  variable: '<path d="M4 7c0-1.1.9-2 2-2h1"/><path d="M20 7c0-1.1-.9-2-2-2h-1"/><path d="M4 17c0 1.1.9 2 2 2h1"/><path d="M20 17c0 1.1-.9 2-2 2h-1"/><path d="M9 9l6 6M15 9l-6 6"/>',
  'plus-circle': '<circle cx="12" cy="12" r="9"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/>',
  text: '<polyline points="4 7 4 4 20 4 20 7"/><line x1="12" y1="4" x2="12" y2="20"/><line x1="8" y1="20" x2="16" y2="20"/>',
  scissors: '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><line x1="20" y1="4" x2="8.12" y2="15.88"/><line x1="14.47" y1="14.48" x2="20" y2="20"/><line x1="8.12" y1="8.12" x2="12" y2="12"/>',
  search: '<circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>',
  globe: '<circle cx="12" cy="12" r="9"/><line x1="3" y1="12" x2="21" y2="12"/><path d="M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  'external-link': '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/>',
  hash: '<line x1="4" y1="9" x2="20" y2="9"/><line x1="4" y1="15" x2="20" y2="15"/><line x1="10" y1="3" x2="8" y2="21"/><line x1="16" y1="3" x2="14" y2="21"/>',
  braces: '<path d="M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5c0 1.1.9 2 2 2h1"/><path d="M16 21h1a2 2 0 0 0 2-2v-5c0-1.1.9-2 2-2a2 2 0 0 1-2-2V5a2 2 0 0 0-2-2h-1"/>',
  code: '<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>',
  list: '<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>',
  'list-check': '<polyline points="3 6 4.5 7.5 7.5 4.5"/><line x1="11" y1="6" x2="21" y2="6"/><polyline points="3 12 4.5 13.5 7.5 10.5"/><line x1="11" y1="12" x2="21" y2="12"/><line x1="11" y1="18" x2="21" y2="18"/>',
  tag: '<path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><circle cx="7" cy="7" r="1.2"/>',
  filter: '<polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/>',
  archive: '<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8"/><line x1="10" y1="12" x2="14" y2="12"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>',
  folder: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>',
  bell: '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
  eye: '<path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z"/><circle cx="12" cy="12" r="3"/>',
  prompt: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  clipboard: '<rect x="9" y="2" width="6" height="4" rx="1"/><path d="M9 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-3"/>',
  share: '<path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/>',
  mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><polyline points="22 6 12 13 2 6"/>',
  phone: '<path d="M22 16.92v3a2 2 0 0 1-2.18 2A19.79 19.79 0 0 1 11.19 19a19.5 19.5 0 0 1-6-6A19.79 19.79 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>',
  volume: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>',
  calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>',
  check: '<polyline points="20 6 9 17 4 12"/>',
  user: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  'map-pin': '<path d="M21 10c0 7-9 13-9 13S3 17 3 10a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/>',
  device: '<rect x="5" y="2" width="14" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/>',
  app: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/>',
  terminal: '<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>',
  layers: '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>',
  chevron: '<polyline points="6 9 12 15 18 9"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/>',
  moon: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><polyline points="9 12 11 14 15 10"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  x: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
  unfold: '<polyline points="7 15 12 20 17 15"/><polyline points="7 9 12 4 17 9"/>',
  fold: '<polyline points="7 20 12 15 17 20"/><polyline points="7 4 12 9 17 4"/>',
};

function svg(name, size = 14) {
  const path = ICONS[name] || ICONS.layers;
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const STYLES = `
:host {
  display: block;
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  font-size: 14px;
  line-height: 1.45;
  color: var(--sv-fg);
  -webkit-font-smoothing: antialiased;
  box-sizing: border-box;
  text-align: left;

  --sv-bg: #f5f6f8;
  --sv-surface: #ffffff;
  --sv-surface-alt: #f0f2f5;
  --sv-border: #e2e5ea;
  --sv-border-strong: #cdd2da;
  --sv-fg: #141820;
  --sv-muted: #5e6673;
  --sv-subtle: #8b93a1;
  --sv-accent: #2563eb;
  --sv-accent-soft: #eff4ff;
  --sv-shadow: 0 1px 2px rgba(16, 24, 40, 0.04), 0 1px 3px rgba(16, 24, 40, 0.03);

  --sv-comment-bg: #fef9e7;
  --sv-comment-border: #f2e09d;
  --sv-comment-fg: #6b5312;

  --sv-var-bg: #eaf2ff;
  --sv-var-fg: #1d4ed8;
  --sv-var-border: #cfe0ff;
  --sv-var-named-bg: #fff1e6;
  --sv-var-named-fg: #b44a09;
  --sv-var-named-border: #fdd8b8;
  --sv-var-input-bg: #e6f6ef;
  --sv-var-input-fg: #0e6f45;
  --sv-var-input-border: #bce8d4;
  --sv-var-sys-bg: #f1f3f5;
  --sv-var-sys-fg: #3b4252;
  --sv-var-sys-border: #d8dee6;

  --sv-branch-if: #3b6ea5;
  --sv-branch-else: #64748b;
  --sv-branch-menu: #1d8a7e;
  --sv-branch-repeat: #b86e18;
  --sv-rail: #d8dde6;
  --sv-rail-hover: #7c8aa0;
  --sv-match-bg: #fff6cf;
  --sv-pulse: rgba(37, 99, 235, 0.28);
  --sv-code-bg: #f3f4f6;
}

@media (prefers-color-scheme: dark) {
  :host([theme="auto"]),
  :host(:not([theme])) {
    --sv-bg: #13151a;
    --sv-surface: #1b1e25;
    --sv-surface-alt: #232731;
    --sv-border: #2c313c;
    --sv-border-strong: #3d4454;
    --sv-fg: #eceff4;
    --sv-muted: #9aa3b2;
    --sv-subtle: #6e7787;
    --sv-accent: #60a5fa;
    --sv-accent-soft: rgba(96, 165, 250, 0.14);
    --sv-shadow: 0 1px 2px rgba(0, 0, 0, 0.24);

    --sv-comment-bg: rgba(217, 173, 56, 0.11);
    --sv-comment-border: rgba(217, 173, 56, 0.3);
    --sv-comment-fg: #f0d78c;

    --sv-var-bg: rgba(96, 165, 250, 0.16);
    --sv-var-fg: #93c5fd;
    --sv-var-border: rgba(96, 165, 250, 0.32);
    --sv-var-named-bg: rgba(249, 115, 22, 0.16);
    --sv-var-named-fg: #fdba74;
    --sv-var-named-border: rgba(249, 115, 22, 0.34);
    --sv-var-input-bg: rgba(52, 211, 153, 0.14);
    --sv-var-input-fg: #6ee7b7;
    --sv-var-input-border: rgba(52, 211, 153, 0.32);
    --sv-var-sys-bg: rgba(148, 163, 184, 0.14);
    --sv-var-sys-fg: #cbd5e1;
    --sv-var-sys-border: rgba(148, 163, 184, 0.28);

    --sv-branch-if: #6da0d4;
    --sv-branch-else: #94a3b8;
    --sv-branch-menu: #4db8ac;
    --sv-branch-repeat: #e0a04a;
    --sv-rail: #323846;
    --sv-rail-hover: #6c7a93;
    --sv-match-bg: rgba(250, 204, 21, 0.18);
    --sv-pulse: rgba(96, 165, 250, 0.42);
    --sv-code-bg: #111318;
  }
}

:host([theme="dark"]) {
  --sv-bg: #13151a;
  --sv-surface: #1b1e25;
  --sv-surface-alt: #232731;
  --sv-border: #2c313c;
  --sv-border-strong: #3d4454;
  --sv-fg: #eceff4;
  --sv-muted: #9aa3b2;
  --sv-subtle: #6e7787;
  --sv-accent: #60a5fa;
  --sv-accent-soft: rgba(96, 165, 250, 0.14);
  --sv-shadow: 0 1px 2px rgba(0, 0, 0, 0.24);

  --sv-comment-bg: rgba(217, 173, 56, 0.11);
  --sv-comment-border: rgba(217, 173, 56, 0.3);
  --sv-comment-fg: #f0d78c;

  --sv-var-bg: rgba(96, 165, 250, 0.16);
  --sv-var-fg: #93c5fd;
  --sv-var-border: rgba(96, 165, 250, 0.32);
  --sv-var-named-bg: rgba(249, 115, 22, 0.16);
  --sv-var-named-fg: #fdba74;
  --sv-var-named-border: rgba(249, 115, 22, 0.34);
  --sv-var-input-bg: rgba(52, 211, 153, 0.14);
  --sv-var-input-fg: #6ee7b7;
  --sv-var-input-border: rgba(52, 211, 153, 0.32);
  --sv-var-sys-bg: rgba(148, 163, 184, 0.14);
  --sv-var-sys-fg: #cbd5e1;
  --sv-var-sys-border: rgba(148, 163, 184, 0.28);

  --sv-branch-if: #6da0d4;
  --sv-branch-else: #94a3b8;
  --sv-branch-menu: #4db8ac;
  --sv-branch-repeat: #e0a04a;
  --sv-rail: #323846;
  --sv-rail-hover: #6c7a93;
  --sv-match-bg: rgba(250, 204, 21, 0.18);
  --sv-pulse: rgba(96, 165, 250, 0.42);
  --sv-code-bg: #111318;
}

*, *::before, *::after {
  box-sizing: border-box;
}

button, input {
  font-family: inherit;
  font-size: inherit;
  color: inherit;
}

.sv-shell {
  background: var(--sv-bg);
  border: 1px solid var(--sv-border);
  border-radius: 14px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  color: var(--sv-fg);
}

.sv-header {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  padding: 16px 18px 14px;
  background: var(--sv-surface);
  border-bottom: 1px solid var(--sv-border);
}

.sv-app-icon {
  width: 44px;
  height: 44px;
  border-radius: 11px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #ffffff;
  flex-shrink: 0;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.28), 0 2px 6px rgba(0, 0, 0, 0.12);
}

.sv-title-group {
  min-width: 0;
  flex: 1;
}

.sv-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.sv-title {
  margin: 0;
  font-size: 17px;
  font-weight: 650;
  letter-spacing: -0.015em;
  line-height: 1.25;
  color: var(--sv-fg);
}

.sv-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 7px;
}

.sv-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--sv-muted);
  background: var(--sv-surface-alt);
  border: 1px solid var(--sv-border);
  border-radius: 999px;
  padding: 2px 8px;
  white-space: nowrap;
}

.sv-chip-signed {
  color: var(--sv-var-input-fg);
  background: var(--sv-var-input-bg);
  border-color: var(--sv-var-input-border);
}

.sv-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  background: var(--sv-surface);
  border-bottom: 1px solid var(--sv-border);
}

.sv-search-wrap {
  position: relative;
  flex: 1 1 180px;
  min-width: 140px;
  display: flex;
  align-items: center;
}

.sv-search-icon {
  position: absolute;
  left: 9px;
  color: var(--sv-subtle);
  display: flex;
  pointer-events: none;
}

.sv-search {
  width: 100%;
  height: 30px;
  padding: 0 10px 0 30px;
  border-radius: 8px;
  border: 1px solid var(--sv-border);
  background: var(--sv-bg);
  color: var(--sv-fg);
  font-size: 12.5px;
  outline: none;
  transition: border-color 0.15s ease, background 0.15s ease;
}

.sv-search:not(:placeholder-shown) {
  padding-right: 54px;
}

.sv-search:focus {
  border-color: var(--sv-accent);
  background: var(--sv-surface);
}

.sv-search::placeholder {
  color: var(--sv-subtle);
}

.sv-search-count {
  position: absolute;
  right: 26px;
  font-size: 11px;
  color: var(--sv-muted);
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}

.sv-search-clear {
  position: absolute;
  right: 5px;
  width: 20px;
  height: 20px;
  border: none;
  background: transparent;
  color: var(--sv-subtle);
  border-radius: 5px;
  cursor: pointer;
  display: none;
  align-items: center;
  justify-content: center;
  padding: 0;
}

.sv-search-clear.visible {
  display: flex;
}

.sv-search-clear:hover {
  background: var(--sv-surface-alt);
  color: var(--sv-fg);
}

.sv-controls {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.sv-btn {
  height: 30px;
  padding: 0 9px;
  border-radius: 7px;
  border: 1px solid var(--sv-border);
  background: var(--sv-surface);
  color: var(--sv-muted);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  transition: background 0.12s ease, color 0.12s ease, border-color 0.12s ease;
  white-space: nowrap;
}

.sv-btn:hover {
  background: var(--sv-surface-alt);
  color: var(--sv-fg);
  border-color: var(--sv-border-strong);
}

.sv-btn.active {
  background: var(--sv-accent-soft);
  color: var(--sv-accent);
  border-color: var(--sv-var-border);
}

.sv-body {
  padding: 14px;
  overflow-y: auto;
  overflow-x: hidden;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.sv-node-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

/* Action card */
.sv-action {
  background: var(--sv-surface);
  border: 1px solid var(--sv-border);
  border-radius: 10px;
  padding: 8px 11px;
  box-shadow: var(--sv-shadow);
  transition: border-color 0.15s ease, opacity 0.15s ease, box-shadow 0.25s ease;
}

.sv-action:hover {
  border-color: var(--sv-border-strong);
}

.sv-action.sv-comment {
  background: var(--sv-comment-bg);
  border-color: var(--sv-comment-border);
  box-shadow: none;
  padding: 7px 11px;
}

.sv-action.sv-dimmed,
.sv-block.sv-dimmed {
  opacity: 0.34;
}

.sv-action.sv-match {
  background: var(--sv-match-bg);
  border-color: var(--sv-comment-border);
}

.sv-action.sv-pulse {
  border-color: var(--sv-accent);
  box-shadow: 0 0 0 3px var(--sv-pulse);
}

.sv-action-row {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  min-width: 0;
}

.sv-cat-icon {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #ffffff;
  flex-shrink: 0;
  margin-top: 1px;
}

.sv-action-main {
  min-width: 0;
  flex: 1;
}

.sv-action-head {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.sv-action-title {
  font-weight: 600;
  font-size: 13px;
  color: var(--sv-fg);
}

.sv-comment .sv-action-title {
  display: none;
}

.sv-comment-text {
  font-size: 12.5px;
  color: var(--sv-comment-fg);
  white-space: pre-wrap;
  word-break: break-word;
  line-height: 1.45;
}

.sv-summary {
  font-size: 12.5px;
  color: var(--sv-muted);
  display: inline;
  word-break: break-word;
  line-height: 1.55;
}

.sv-badge {
  font-size: 10.5px;
  font-weight: 650;
  letter-spacing: 0.02em;
  text-transform: uppercase;
  padding: 1px 6px;
  border-radius: 5px;
  background: var(--sv-surface-alt);
  border: 1px solid var(--sv-border);
  color: var(--sv-fg);
  white-space: nowrap;
}

.sv-output-badge {
  font-size: 11px;
  color: var(--sv-var-fg);
  background: var(--sv-var-bg);
  border: 1px solid var(--sv-var-border);
  border-radius: 5px;
  padding: 0 6px;
  white-space: nowrap;
}

.sv-import-badge {
  font-size: 11px;
  color: var(--sv-comment-fg);
  background: var(--sv-comment-bg);
  border: 1px solid var(--sv-comment-border);
  border-radius: 5px;
  padding: 0 6px;
  white-space: nowrap;
}

.sv-step {
  font-size: 10.5px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  color: var(--sv-subtle);
  flex-shrink: 0;
  margin-left: auto;
  padding-top: 2px;
  font-variant-numeric: tabular-nums;
}

/* Inline tokens & magic variable pills */
.sv-tok-op {
  color: var(--sv-muted);
  font-weight: 550;
  padding: 0 3px;
}

.sv-tok-text {
  color: var(--sv-fg);
  white-space: pre-wrap;
}

.sv-var {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 0px 6px;
  margin: 1px 1px;
  border-radius: 6px;
  font-size: 11.5px;
  font-weight: 550;
  line-height: 1.5;
  border: 1px solid var(--sv-var-border);
  background: var(--sv-var-bg);
  color: var(--sv-var-fg);
  vertical-align: baseline;
  max-width: 100%;
  word-break: break-word;
}

button.sv-var {
  cursor: pointer;
  transition: filter 0.12s ease, transform 0.08s ease;
}

button.sv-var:hover {
  filter: brightness(0.95);
}

.sv-var-var {
  background: var(--sv-var-named-bg);
  color: var(--sv-var-named-fg);
  border-color: var(--sv-var-named-border);
}

.sv-var-input {
  background: var(--sv-var-input-bg);
  color: var(--sv-var-input-fg);
  border-color: var(--sv-var-input-border);
}

.sv-var-clipboard,
.sv-var-date,
.sv-var-device,
.sv-var-app,
.sv-var-ask {
  background: var(--sv-var-sys-bg);
  color: var(--sv-var-sys-fg);
  border-color: var(--sv-var-sys-border);
}

.sv-var-agg {
  font-weight: 450;
  opacity: 0.82;
}

/* Action details drawer */
.sv-details {
  margin-top: 7px;
  padding-top: 7px;
  border-top: 1px dashed var(--sv-border);
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 12px;
}

.sv-details.hidden {
  display: none;
}

.sv-detail-row {
  display: grid;
  grid-template-columns: 92px minmax(0, 1fr);
  gap: 8px;
  align-items: start;
}

.sv-detail-label {
  color: var(--sv-subtle);
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  padding-top: 2px;
}

.sv-detail-val {
  min-width: 0;
  color: var(--sv-fg);
  word-break: break-word;
}

.sv-dict {
  border: 1px solid var(--sv-border);
  border-radius: 7px;
  overflow: hidden;
  background: var(--sv-bg);
}

.sv-dict-row {
  display: grid;
  grid-template-columns: minmax(80px, 34%) minmax(0, 1fr);
  gap: 8px;
  padding: 4px 8px;
  border-bottom: 1px solid var(--sv-border);
  font-size: 11.5px;
  align-items: baseline;
}

.sv-dict-row:last-child {
  border-bottom: none;
}

.sv-dict-key {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  color: var(--sv-muted);
  word-break: break-word;
}

.sv-dict-type {
  font-size: 10px;
  color: var(--sv-subtle);
  margin-left: 4px;
}

.sv-detail-toggle {
  margin-top: 4px;
  border: none;
  background: transparent;
  padding: 0;
  font-size: 11.5px;
  color: var(--sv-accent);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.sv-detail-toggle:hover {
  text-decoration: underline;
}

/* Control-flow block & collapsible branches */
.sv-block {
  background: var(--sv-surface);
  border: 1px solid var(--sv-border);
  border-radius: 11px;
  box-shadow: var(--sv-shadow);
  overflow: hidden;
  transition: opacity 0.15s ease;
}

.sv-branch-head {
  width: 100%;
  border: none;
  background: var(--sv-surface);
  padding: 8px 11px;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  cursor: pointer;
  text-align: left;
  transition: background 0.12s ease;
}

.sv-branch-head:hover {
  background: var(--sv-surface-alt);
}

.sv-branch-head.sv-branch-else {
  border-top: 1px solid var(--sv-border);
  background: var(--sv-surface-alt);
}

.sv-branch-head.sv-branch-else:hover {
  filter: brightness(0.97);
}

.sv-branch-head.sv-match {
  background: var(--sv-match-bg);
}

.sv-chevron {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 20px;
  color: var(--sv-subtle);
  flex-shrink: 0;
  transition: transform 0.16s ease;
  transform: rotate(0deg);
}

.sv-branch.collapsed > .sv-branch-head .sv-chevron {
  transform: rotate(-90deg);
}

.sv-branch-label {
  font-weight: 650;
  font-size: 12.5px;
  flex-shrink: 0;
  padding-top: 1px;
}

.sv-block-if .sv-branch-label { color: var(--sv-branch-if); }
.sv-branch-head.sv-branch-else .sv-branch-label { color: var(--sv-branch-else); }
.sv-block-menu .sv-branch-label { color: var(--sv-branch-menu); }
.sv-block-repeat .sv-branch-label,
.sv-block-repeat-each .sv-branch-label { color: var(--sv-branch-repeat); }

.sv-branch-cond {
  flex: 1;
  min-width: 0;
  font-size: 12.5px;
  color: var(--sv-fg);
  line-height: 1.5;
  word-break: break-word;
}

.sv-fold-pill {
  font-size: 11px;
  color: var(--sv-muted);
  background: var(--sv-surface-alt);
  border: 1px solid var(--sv-border);
  border-radius: 999px;
  padding: 0 7px;
  white-space: nowrap;
  flex-shrink: 0;
  margin-left: auto;
  display: none;
}

.sv-branch.collapsed > .sv-branch-head .sv-fold-pill {
  display: inline-flex;
}

.sv-branch-body {
  display: flex;
  padding: 2px 10px 10px 10px;
  gap: 10px;
  background: var(--sv-bg);
  border-top: 1px solid var(--sv-border);
}

.sv-branch.collapsed > .sv-branch-body {
  display: none;
}

.sv-rail {
  width: 10px;
  flex-shrink: 0;
  position: relative;
  cursor: pointer;
  border: none;
  background: transparent;
  padding: 0;
}

.sv-rail::before {
  content: "";
  position: absolute;
  top: 4px;
  bottom: 2px;
  left: 4px;
  width: 2px;
  border-radius: 2px;
  background: var(--sv-rail);
  transition: background 0.12s ease;
}

.sv-rail:hover::before {
  background: var(--sv-rail-hover);
}

.sv-branch-children {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 6px;
}

.sv-empty-branch {
  font-size: 12px;
  color: var(--sv-subtle);
  font-style: italic;
  padding: 2px 4px;
}

.sv-block-end {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 12px;
  font-size: 11px;
  font-weight: 550;
  color: var(--sv-subtle);
  background: var(--sv-surface);
  border-top: 1px solid var(--sv-border);
}

.sv-menu-header {
  padding: 8px 11px;
  background: var(--sv-surface);
  display: flex;
  align-items: center;
  gap: 8px;
  border-bottom: 1px solid var(--sv-border);
}

.sv-menu-option-head {
  border-top: 1px solid var(--sv-border);
}

/* Raw JSON view */
.sv-json-wrap {
  padding: 12px 14px;
  background: var(--sv-code-bg);
  position: relative;
  overflow: auto;
}

.sv-json-pre {
  margin: 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--sv-fg);
  white-space: pre;
}

.sv-copy-btn {
  position: sticky;
  top: 0;
  float: right;
  z-index: 2;
}

/* Input types popover */
.sv-info-panel {
  padding: 10px 14px;
  background: var(--sv-surface-alt);
  border-bottom: 1px solid var(--sv-border);
  font-size: 12px;
  color: var(--sv-muted);
  display: none;
  flex-wrap: wrap;
  gap: 5px;
  align-items: center;
}

.sv-info-panel.open {
  display: flex;
}

.sv-chip-btn {
  cursor: pointer;
}

.sv-chip-btn:hover {
  border-color: var(--sv-border-strong);
  color: var(--sv-fg);
}

/* Dropzone / states */
.sv-dropzone {
  padding: 34px 20px;
  margin: 14px;
  border: 2px dashed var(--sv-border-strong);
  border-radius: 12px;
  background: var(--sv-surface);
  text-align: center;
  cursor: pointer;
  color: var(--sv-muted);
  transition: border-color 0.15s ease, background 0.15s ease;
}

.sv-dropzone:hover,
.sv-dropzone.dragover {
  border-color: var(--sv-accent);
  background: var(--sv-accent-soft);
  color: var(--sv-fg);
}

.sv-dropzone strong {
  display: block;
  font-size: 14px;
  color: var(--sv-fg);
  margin: 8px 0 4px;
}

.sv-dropzone span {
  font-size: 12px;
  color: var(--sv-muted);
}

.sv-error {
  margin: 14px;
  padding: 12px 14px;
  border-radius: 10px;
  border: 1px solid rgba(220, 38, 38, 0.35);
  background: rgba(220, 38, 38, 0.08);
  color: var(--sv-fg);
  font-size: 13px;
}

.sv-loading {
  padding: 28px;
  text-align: center;
  color: var(--sv-muted);
  font-size: 13px;
}

.sv-file-input {
  display: none;
}

.sv-footer-note {
  padding: 7px 14px;
  font-size: 11px;
  color: var(--sv-subtle);
  background: var(--sv-surface);
  border-top: 1px solid var(--sv-border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

@media (max-width: 560px) {
  .sv-header {
    padding: 13px 13px 11px;
    gap: 11px;
  }
  .sv-app-icon {
    width: 38px;
    height: 38px;
    border-radius: 9px;
  }
  .sv-title {
    font-size: 15.5px;
  }
  .sv-toolbar {
    padding: 8px 10px;
  }
  .sv-body {
    padding: 10px;
  }
  .sv-branch-body {
    padding: 2px 6px 8px 6px;
    gap: 6px;
  }
  .sv-detail-row {
    grid-template-columns: 1fr;
    gap: 2px;
  }
  .sv-btn-label {
    display: none;
  }
}
`;

function renderTokens(tokens) {
  if (!Array.isArray(tokens) || !tokens.length) return '';
  return tokens.map((tok) => {
    if (tok.t === 'text') {
      return `<span class="sv-tok-text">${escapeHtml(tok.v)}</span>`;
    }
    if (tok.t === 'op') {
      return `<span class="sv-tok-op">${escapeHtml(tok.v)}</span>`;
    }
    if (tok.t === 'var') {
      const cls = `sv-var sv-var-${tok.kind || 'var'}`;
      const agg = Array.isArray(tok.aggs) && tok.aggs.length
        ? `<span class="sv-var-agg"> · ${escapeHtml(tok.aggs.join(' · '))}</span>`
        : '';
      const iconName = tok.kind === 'input'
        ? 'share'
        : tok.kind === 'clipboard'
          ? 'clipboard'
          : tok.kind === 'date'
            ? 'calendar'
            : tok.kind === 'var'
              ? 'variable'
              : tok.kind === 'ask'
                ? 'prompt'
                : 'layers';
      if (tok.uuid) {
        const tip = tok.step ? `Jump to step #${tok.step}` : 'Jump to source action';
        return `<button type="button" class="${cls}" data-jump-uuid="${escapeHtml(tok.uuid)}" title="${escapeHtml(tip)}">${svg(iconName, 11)}<span>${escapeHtml(tok.label)}</span>${agg}</button>`;
      }
      return `<span class="${cls}">${svg(iconName, 11)}<span>${escapeHtml(tok.label)}</span>${agg}</span>`;
    }
    return '';
  }).join('');
}

function renderDictRows(rows) {
  if (!Array.isArray(rows) || !rows.length) return '<span class="sv-empty-branch">Empty dictionary</span>';
  return `<div class="sv-dict">${rows.map((r) => {
    let valHtml;
    if (r.nested) {
      valHtml = renderDictRows(r.nested);
    } else {
      valHtml = renderTokens(r.tokens);
    }
    const keyHtml = r.key && r.key.length ? renderTokens(r.key) : '•';
    const typeTag = r.type && r.type !== 'Text' ? `<span class="sv-dict-type">${escapeHtml(r.type)}</span>` : '';
    return `<div class="sv-dict-row"><div class="sv-dict-key">${keyHtml}${typeTag}</div><div class="sv-detail-val">${valHtml}</div></div>`;
  }).join('')}</div>`;
}

function renderDetails(details) {
  if (!Array.isArray(details) || !details.length) return '';
  return details.map((d) => {
    let body = '';
    if (d.kind === 'dict') body = renderDictRows(d.rows);
    else if (d.kind === 'tokens') body = renderTokens(d.tokens);
    else body = escapeHtml(d.value);
    return `<div class="sv-detail-row"><div class="sv-detail-label">${escapeHtml(d.label)}</div><div class="sv-detail-val">${body}</div></div>`;
  }).join('');
}

function collectSearchText(node) {
  const parts = [];
  if (node.kind === 'action') {
    parts.push(node.title, node.shortId, node.id, node.appName || '', node.customOutputName || '', node.commentText || '', node.badge || '');
    for (const t of node.summary || []) {
      parts.push(t.t === 'var' ? `${t.label} ${(t.aggs || []).join(' ')}` : (t.v || ''));
    }
    for (const d of node.details || []) {
      parts.push(d.label || '', d.value || '');
      if (d.tokens) {
        for (const t of d.tokens) parts.push(t.t === 'var' ? t.label : (t.v || ''));
      }
      if (d.rows) {
        for (const r of d.rows) {
          for (const t of r.key || []) parts.push(t.t === 'var' ? t.label : (t.v || ''));
          for (const t of r.tokens || []) parts.push(t.t === 'var' ? t.label : (t.v || ''));
        }
      }
    }
  }
  return parts.join(' ').toLowerCase();
}

function plural(n, word) {
  if (n === 1) return `${n} ${word}`;
  const suffix = /(?:ch|sh|s|x|z)$/.test(word) ? 'es' : 's';
  return `${n} ${word}${suffix}`;
}
class IosShortcutViewer extends HTMLElement {
  static get observedAttributes() {
    return ['src', 'title', 'theme', 'collapsed', 'max-height', 'dropzone'];
  }

  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._ast = null;
    this._viewMode = 'visual'; // 'visual' | 'json'
    this._showDetails = false;
    this._searchQuery = '';
    this._allCollapsed = false;
    this._infoOpen = false;
    this._error = null;
    this._loading = false;
    this._branchCounter = 0;
  }

  connectedCallback() {
    this._allCollapsed = this.hasAttribute('collapsed');
    if (!this.hasAttribute('theme')) {
      this.setAttribute('theme', 'auto');
    }
    const inlineJson = this.querySelector('script[type="application/json"]');
    if (inlineJson && inlineJson.textContent.trim()) {
      try {
        const data = JSON.parse(inlineJson.textContent);
        this.setData(data);
        return;
      } catch (err) {
        this._error = `Invalid embedded JSON: ${err.message}`;
        this._render();
        return;
      }
    }
    const src = this.getAttribute('src');
    if (src) {
      this._loadFromUrl(src);
    } else {
      this._render();
    }
  }

  attributeChangedCallback(name, oldVal, newVal) {
    if (oldVal === newVal || !this.isConnected) return;
    if (name === 'src' && newVal) {
      this._loadFromUrl(newVal);
    } else if (name === 'title' && this._ast) {
      this._ast.meta.name = newVal;
      this._render();
    } else if (name === 'collapsed') {
      this._allCollapsed = this.hasAttribute('collapsed');
      this._applyCollapseAll(this._allCollapsed);
    } else if (name === 'max-height') {
      this._syncMaxHeight();
    }
  }

  /** Load an already-built AST or raw shortcut plist JSON object. */
  setData(data, nameOverride) {
    this._error = null;
    this._loading = false;
    if (data && Array.isArray(data.tree) && data.meta) {
      this._ast = data;
      if (nameOverride || this.getAttribute('title')) {
        this._ast.meta.name = nameOverride || this.getAttribute('title');
      }
    } else {
      const wrapped = data && data.shortcut ? data : { shortcut: data, format: 'json', signed: false };
      this._ast = buildShortcutAst(wrapped, {
        name: nameOverride || this.getAttribute('title') || wrapped.meta?.name || 'Shortcut',
      });
    }
    this._viewMode = 'visual';
    this._searchQuery = '';
    this._allCollapsed = this.hasAttribute('collapsed');
    this._render();
  }

  /** Parse and display a File/Blob/ArrayBuffer/Uint8Array directly. */
  async loadFile(fileOrBytes, nameOverride) {
    this._error = null;
    this._loading = true;
    this._render();
    try {
      let bytes;
      let guessedName = nameOverride || this.getAttribute('title') || '';
      if (fileOrBytes instanceof Uint8Array) {
        bytes = fileOrBytes;
      } else if (fileOrBytes instanceof ArrayBuffer) {
        bytes = new Uint8Array(fileOrBytes);
      } else if (fileOrBytes && typeof fileOrBytes.arrayBuffer === 'function') {
        bytes = new Uint8Array(await fileOrBytes.arrayBuffer());
        if (!guessedName && fileOrBytes.name) {
          guessedName = fileOrBytes.name.replace(/\.(shortcut|wflow|plist|json)$/i, '');
        }
      } else {
        throw new Error('Unsupported input passed to loadFile()');
      }
      const parsed = await parseShortcutBytes(bytes);
      this._ast = buildShortcutAst(parsed, { name: guessedName || 'Untitled Shortcut' });
      this._viewMode = 'visual';
      this._searchQuery = '';
      this._loading = false;
      this._allCollapsed = this.hasAttribute('collapsed');
      this._render();
    } catch (err) {
      this._loading = false;
      this._error = err?.message || String(err);
      this._render();
    }
  }

  async _loadFromUrl(url) {
    this._error = null;
    this._loading = true;
    this._render();
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
      const buf = await res.arrayBuffer();
      const base = url.split('?')[0].split('/').pop() || 'Shortcut';
      const decodedName = decodeURIComponent(base).replace(/\.(shortcut|wflow|plist|json)$/i, '');
      await this.loadFile(buf, this.getAttribute('title') || decodedName);
    } catch (err) {
      this._loading = false;
      this._error = err?.message || String(err);
      this._render();
    }
  }

  _syncMaxHeight() {
    const body = this.shadowRoot.querySelector('.sv-body, .sv-json-wrap');
    if (!body) return;
    const mh = this.getAttribute('max-height');
    body.style.maxHeight = mh || '';
  }

  _renderNode(node) {
    if (node.kind === 'action') {
      const cat = CATEGORIES[node.category] || CATEGORIES.scripting;
      const isComment = node.shortId === 'comment';
      const hasDetails = Array.isArray(node.details) && node.details.length > 0;
      const searchText = collectSearchText(node);
      const uuidAttr = node.uuid ? `data-uuid="${escapeHtml(node.uuid)}"` : '';
      const detailsOpen = this._showDetails && hasDetails;

      return `
        <div class="sv-action ${isComment ? 'sv-comment' : ''}" data-step="${node.step}" ${uuidAttr} data-search="${escapeHtml(searchText)}">
          <div class="sv-action-row">
            <span class="sv-cat-icon" style="background:${escapeHtml(cat.bg)}" title="${escapeHtml(cat.label)}">${svg(node.icon || 'layers', 13)}</span>
            <div class="sv-action-main">
              ${isComment
                ? `<div class="sv-comment-text">${escapeHtml(node.commentText || '')}</div>`
                : `
                  <div class="sv-action-head">
                    <span class="sv-action-title">${escapeHtml(node.title)}</span>
                    ${node.appName ? `<span class="sv-badge">${escapeHtml(node.appName)}</span>` : ''}
                    ${node.badge ? `<span class="sv-badge">${escapeHtml(node.badge)}</span>` : ''}
                    ${node.summary?.length ? `<span class="sv-summary">${renderTokens(node.summary)}</span>` : ''}
                    ${node.customOutputName ? `<span class="sv-output-badge">→ ${escapeHtml(node.customOutputName)}</span>` : ''}
                    ${node.importQuestion ? `<span class="sv-import-badge" title="Import Question">? ${escapeHtml(node.importQuestion)}</span>` : ''}
                  </div>
                  ${hasDetails ? `
                    <button type="button" class="sv-detail-toggle" data-toggle-detail aria-expanded="${detailsOpen ? 'true' : 'false'}">
                      ${detailsOpen ? 'Hide details' : `Show details (${node.details.length})`}
                    </button>
                    <div class="sv-details ${detailsOpen ? '' : 'hidden'}">${renderDetails(node.details)}</div>
                  ` : ''}
                `
              }
            </div>
            <span class="sv-step">#${node.step}</span>
          </div>
        </div>
      `;
    }

    if (node.kind === 'block') {
      const endLabel = node.blockKind === 'if'
        ? 'End If'
        : node.blockKind === 'menu'
          ? 'End Menu'
          : 'End Repeat';
      const menuHeader = node.blockKind === 'menu'
        ? `<div class="sv-menu-header">
             <span class="sv-cat-icon" style="background:${CATEGORIES.control.bg}">${svg('menu', 13)}</span>
             <span class="sv-branch-label">Menu</span>
             <span class="sv-branch-cond">${renderTokens(node.headerTokens)}</span>
             <span class="sv-step">#${node.step}</span>
           </div>`
        : '';

      const branchesHtml = node.branches.map((br, idx) => {
        const branchId = `br-${++this._branchCounter}`;
        const collapsed = this._allCollapsed;
        const isFirst = idx === 0 && node.blockKind !== 'menu';
        const isMenuOpt = node.blockKind === 'menu';
        const headClass = [
          'sv-branch-head',
          br.isElse ? 'sv-branch-else' : '',
          isMenuOpt ? 'sv-menu-option-head' : '',
        ].filter(Boolean).join(' ');
        const condHtml = isFirst ? renderTokens(node.headerTokens) : '';
        const summaryParts = [plural(br.actionCount, 'action')];
        if (br.nestedBranchCount > 0) summaryParts.push(`${br.nestedBranchCount} nested`);
        const foldText = summaryParts.join(' · ');
        const searchStr = (br.label + ' ' + (isFirst
          ? (node.headerTokens || []).map((t) => (t.t === 'var' ? `${t.label} ${(t.aggs || []).join(' ')}` : (t.v || ''))).join(' ')
          : '')).toLowerCase();

        const childrenHtml = br.children.length
          ? br.children.map((ch) => this._renderNode(ch)).join('')
          : '<div class="sv-empty-branch">No actions</div>';

        return `
          <div class="sv-branch ${collapsed ? 'collapsed' : ''}" data-branch-id="${branchId}">
            <div role="button" tabindex="0" class="${headClass}" aria-expanded="${collapsed ? 'false' : 'true'}" data-toggle-branch data-search="${escapeHtml(searchStr)}">
              <span class="sv-chevron">${svg('chevron', 14)}</span>
              <span class="sv-branch-label">${escapeHtml(br.label)}</span>
              ${condHtml ? `<span class="sv-branch-cond">${condHtml}</span>` : '<span class="sv-branch-cond"></span>'}
              <span class="sv-fold-pill">${escapeHtml(foldText)}</span>
              <span class="sv-step">#${br.step}</span>
            </div>
            <div class="sv-branch-body">
              <button type="button" class="sv-rail" title="Collapse branch" aria-label="Collapse branch" data-rail-collapse></button>
              <div class="sv-branch-children">${childrenHtml}</div>
            </div>
          </div>
        `;
      }).join('');

      return `
        <div class="sv-block sv-block-${escapeHtml(node.blockKind)}" data-block-step="${node.step}">
          ${menuHeader}
          ${branchesHtml}
          <div class="sv-block-end">
            <span>${endLabel}</span>
            ${node.endStep ? `<span class="sv-step">#${node.endStep}</span>` : ''}
          </div>
        </div>
      `;
    }

    return '';
  }

  _render() {
    this._branchCounter = 0;
    const theme = this.getAttribute('theme') || 'auto';
    const isDarkActive = theme === 'dark'
      || (theme === 'auto' && typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches);
    const maxHeight = this.getAttribute('max-height') || '';

    let contentHtml = '';
    if (this._loading) {
      contentHtml = `<div class="sv-loading">Parsing shortcut…</div>`;
    } else if (this._error) {
      contentHtml = `
        <div class="sv-error"><strong>Could not load shortcut:</strong> ${escapeHtml(this._error)}</div>
        ${this.hasAttribute('dropzone') ? this._dropzoneHtml() : ''}
      `;
    } else if (!this._ast) {
      contentHtml = this._dropzoneHtml();
    } else {
      const m = this._ast.meta;
      const surfaceChips = m.workflowTypes.map((t) => `<span class="sv-chip">${escapeHtml(t)}</span>`).join('');
      const signedChip = m.signed
        ? `<span class="sv-chip sv-chip-signed" title="${escapeHtml(m.checksumVerified ? 'AEA1 container verified with SHA-256' : 'Signed AEA1 container')}">${svg('shield', 11)} Signed</span>`
        : '';
      const inputChip = m.inputCount > 0
        ? `<button type="button" class="sv-chip sv-chip-btn" data-toggle-inputs aria-expanded="${this._infoOpen ? 'true' : 'false'}">${m.inputCount} input ${m.inputCount === 1 ? 'type' : 'types'}</button>`
        : '';
      const iqChip = m.importQuestionsCount > 0
        ? `<span class="sv-chip">${plural(m.importQuestionsCount, 'import question')}</span>`
        : '';

      const bodyHtml = this._viewMode === 'json'
        ? `<div class="sv-json-wrap" style="${maxHeight ? `max-height:${escapeHtml(maxHeight)}` : ''}">
             <button type="button" class="sv-btn sv-copy-btn" data-copy-json>${svg('copy', 12)} <span>Copy JSON</span></button>
             <pre class="sv-json-pre">${escapeHtml(JSON.stringify(this._ast.raw || this._ast, null, 2))}</pre>
           </div>`
        : `<div class="sv-body" style="${maxHeight ? `max-height:${escapeHtml(maxHeight)}` : ''}">
             <div class="sv-node-list">${this._ast.tree.map((n) => this._renderNode(n)).join('')}</div>
           </div>`;

      contentHtml = `
        <header class="sv-header">
          <div class="sv-app-icon" style="background:${escapeHtml(m.iconColor)}">${svg('shortcut', 22)}</div>
          <div class="sv-title-group">
            <div class="sv-title-row">
              <h2 class="sv-title">${escapeHtml(m.name)}</h2>
            </div>
            <div class="sv-meta">
              <span class="sv-chip">${plural(m.totalActions, 'action')}</span>
              ${m.totalBranches > 0 ? `<span class="sv-chip">${plural(m.totalBranches, 'branch')}</span>` : ''}
              ${surfaceChips}
              ${inputChip}
              ${iqChip}
              ${signedChip}
            </div>
          </div>
          ${this.hasAttribute('dropzone') ? `
            <button type="button" class="sv-btn" data-open-file title="Open another .shortcut file">
              ${svg('upload', 13)}<span class="sv-btn-label">Open</span>
            </button>
          ` : ''}
        </header>
        ${m.inputCount > 0 ? `
          <div class="sv-info-panel ${this._infoOpen ? 'open' : ''}">
            <strong style="color:var(--sv-fg);margin-right:4px;">Accepts:</strong>
            ${m.inputTypes.map((t) => `<span class="sv-chip">${escapeHtml(t)}</span>`).join('')}
          </div>
        ` : ''}
        <div class="sv-toolbar">
          <div class="sv-search-wrap">
            <span class="sv-search-icon">${svg('search', 13)}</span>
            <input type="search" class="sv-search" placeholder="Search actions, variables, text…" value="${escapeHtml(this._searchQuery)}" aria-label="Search shortcut actions" />
            <span class="sv-search-count"></span>
            <button type="button" class="sv-search-clear" title="Clear search" aria-label="Clear search">${svg('x', 12)}</button>
          </div>
          <div class="sv-controls">
            ${this._viewMode === 'visual' ? `
              <button type="button" class="sv-btn" data-collapse-all title="${this._allCollapsed ? 'Expand all branches' : 'Collapse all branches'}">
                ${svg(this._allCollapsed ? 'unfold' : 'fold', 13)}<span class="sv-btn-label">${this._allCollapsed ? 'Expand all' : 'Collapse all'}</span>
              </button>
              <button type="button" class="sv-btn ${this._showDetails ? 'active' : ''}" data-toggle-all-details title="Toggle parameter details">
                ${svg('list', 13)}<span class="sv-btn-label">Details</span>
              </button>
            ` : ''}
            <button type="button" class="sv-btn ${this._viewMode === 'json' ? 'active' : ''}" data-toggle-json title="Toggle raw JSON view">
              ${svg('code', 13)}<span class="sv-btn-label">JSON</span>
            </button>
            <button type="button" class="sv-btn" data-toggle-theme title="Switch light/dark theme" aria-label="Switch theme">
              ${svg(isDarkActive ? 'sun' : 'moon', 13)}
            </button>
          </div>
        </div>
        ${bodyHtml}
        <div class="sv-footer-note">
          <span>${m.clientVersion ? `Shortcuts client v${escapeHtml(m.clientVersion)}` : 'iOS Shortcut'} · ${escapeHtml(m.format.toUpperCase())}</span>
          <span>Click any branch header or guide rail to fold · Click blue variable pills to jump</span>
        </div>
      `;
    }

    this.shadowRoot.innerHTML = `
      <style>${STYLES}</style>
      <div class="sv-shell">
        <input type="file" class="sv-file-input" accept=".shortcut,.wflow,.plist,.json,application/octet-stream" />
        ${contentHtml}
      </div>
    `;

    this._bindEvents();
    if (this._searchQuery) this._applySearch(this._searchQuery);
  }

  _dropzoneHtml() {
    return `
      <div class="sv-dropzone" data-dropzone tabindex="0" role="button" aria-label="Drop or select an iOS shortcut file">
        ${svg('upload', 26)}
        <strong>Drop a .shortcut file here</strong>
        <span>Supports signed iOS 15+ .shortcut, unsigned .wflow / .plist, or JSON — decoded locally in your browser</span>
      </div>
    `;
  }

  _bindEvents() {
    const sr = this.shadowRoot;
    const fileInput = sr.querySelector('.sv-file-input');

    // Dropzone / Open button
    const openBtns = sr.querySelectorAll('[data-open-file], [data-dropzone]');
    openBtns.forEach((el) => {
      el.addEventListener('click', () => fileInput?.click());
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          fileInput?.click();
        }
      });
    });

    const dz = sr.querySelector('[data-dropzone]');
    if (dz) {
      dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('dragover'); });
      dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
      dz.addEventListener('drop', (e) => {
        e.preventDefault();
        dz.classList.remove('dragover');
        const file = e.dataTransfer?.files?.[0];
        if (file) this.loadFile(file);
      });
    }

    if (fileInput) {
      fileInput.addEventListener('change', () => {
        const file = fileInput.files?.[0];
        if (file) this.loadFile(file);
        fileInput.value = '';
      });
    }

    // Input types panel
    const inputBtn = sr.querySelector('[data-toggle-inputs]');
    if (inputBtn) {
      inputBtn.addEventListener('click', () => {
        this._infoOpen = !this._infoOpen;
        inputBtn.setAttribute('aria-expanded', String(this._infoOpen));
        sr.querySelector('.sv-info-panel')?.classList.toggle('open', this._infoOpen);
      });
    }

    // Branch fold/unfold
    sr.querySelectorAll('[data-toggle-branch]').forEach((btn) => {
      const toggle = () => {
        const branch = btn.closest('.sv-branch');
        if (!branch) return;
        const willCollapse = !branch.classList.contains('collapsed');
        branch.classList.toggle('collapsed', willCollapse);
        btn.setAttribute('aria-expanded', String(!willCollapse));
      };
      btn.addEventListener('click', (e) => {
        if (e.target.closest?.('button.sv-var')) return;
        toggle();
      });
      btn.addEventListener('keydown', (e) => {
        if (e.target !== btn) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggle();
        }
      });
    });

    // Clicking guide rail folds branch
    sr.querySelectorAll('[data-rail-collapse]').forEach((rail) => {
      rail.addEventListener('click', () => {
        const branch = rail.closest('.sv-branch');
        if (!branch) return;
        branch.classList.add('collapsed');
        branch.querySelector(':scope > [data-toggle-branch]')?.setAttribute('aria-expanded', 'false');
      });
    });

    // Action detail drawers
    sr.querySelectorAll('[data-toggle-detail]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const details = btn.nextElementSibling;
        if (!details) return;
        const isHidden = details.classList.toggle('hidden');
        btn.setAttribute('aria-expanded', String(!isHidden));
        const count = details.querySelectorAll('.sv-detail-row').length;
        btn.textContent = isHidden ? `Show details (${count})` : 'Hide details';
      });
    });

    // Magic Variable jump links
    sr.querySelectorAll('[data-jump-uuid]').forEach((pill) => {
      pill.addEventListener('click', (e) => {
        e.stopPropagation();
        const uuid = pill.getAttribute('data-jump-uuid');
        this._jumpToUuid(uuid);
      });
    });

    // Collapse / Expand All
    const collapseBtn = sr.querySelector('[data-collapse-all]');
    if (collapseBtn) {
      collapseBtn.addEventListener('click', () => {
        this._allCollapsed = !this._allCollapsed;
        this._applyCollapseAll(this._allCollapsed);
        collapseBtn.innerHTML = `${svg(this._allCollapsed ? 'unfold' : 'fold', 13)}<span class="sv-btn-label">${this._allCollapsed ? 'Expand all' : 'Collapse all'}</span>`;
        collapseBtn.title = this._allCollapsed ? 'Expand all branches' : 'Collapse all branches';
      });
    }

    // All details toggle
    const detBtn = sr.querySelector('[data-toggle-all-details]');
    if (detBtn) {
      detBtn.addEventListener('click', () => {
        this._showDetails = !this._showDetails;
        detBtn.classList.toggle('active', this._showDetails);
        sr.querySelectorAll('[data-toggle-detail]').forEach((btn) => {
          const details = btn.nextElementSibling;
          if (!details) return;
          details.classList.toggle('hidden', !this._showDetails);
          btn.setAttribute('aria-expanded', String(this._showDetails));
          const count = details.querySelectorAll('.sv-detail-row').length;
          btn.textContent = this._showDetails ? 'Hide details' : `Show details (${count})`;
        });
      });
    }

    // JSON toggle
    const jsonBtn = sr.querySelector('[data-toggle-json]');
    if (jsonBtn) {
      jsonBtn.addEventListener('click', () => {
        this._viewMode = this._viewMode === 'json' ? 'visual' : 'json';
        this._render();
      });
    }

    // Copy JSON
    const copyBtn = sr.querySelector('[data-copy-json]');
    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        const text = JSON.stringify(this._ast?.raw || this._ast || {}, null, 2);
        try {
          await navigator.clipboard.writeText(text);
          const span = copyBtn.querySelector('span');
          if (span) {
            span.textContent = 'Copied!';
            setTimeout(() => { span.textContent = 'Copy JSON'; }, 1400);
          }
        } catch {
          // ignore
        }
      });
    }

    // Theme toggle
    const themeBtn = sr.querySelector('[data-toggle-theme]');
    if (themeBtn) {
      themeBtn.addEventListener('click', () => {
        const cur = this.getAttribute('theme') || 'auto';
        const sysDark = typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches;
        const currentlyDark = cur === 'dark' || (cur === 'auto' && sysDark);
        this.setAttribute('theme', currentlyDark ? 'light' : 'dark');
        themeBtn.innerHTML = svg(currentlyDark ? 'moon' : 'sun', 13);
      });
    }

    // Search
    const search = sr.querySelector('.sv-search');
    const clearBtn = sr.querySelector('.sv-search-clear');
    if (search) {
      search.addEventListener('input', () => {
        this._searchQuery = search.value;
        this._applySearch(search.value);
      });
    }
    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        this._searchQuery = '';
        if (search) { search.value = ''; search.focus(); }
        this._applySearch('');
      });
    }
  }

  _applyCollapseAll(collapse) {
    this.shadowRoot.querySelectorAll('.sv-branch').forEach((br) => {
      br.classList.toggle('collapsed', collapse);
      br.querySelector(':scope > [data-toggle-branch]')?.setAttribute('aria-expanded', String(!collapse));
    });
  }

  _jumpToUuid(uuid) {
    if (!uuid) return;
    const target = this.shadowRoot.querySelector(`[data-uuid="${CSS.escape(uuid)}"]`);
    if (!target) return;
    // Expand any collapsed ancestor branches
    let el = target.parentElement;
    while (el) {
      if (el.classList?.contains('sv-branch') && el.classList.contains('collapsed')) {
        el.classList.remove('collapsed');
        el.querySelector(':scope > [data-toggle-branch]')?.setAttribute('aria-expanded', 'true');
      }
      el = el.parentElement;
    }
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    target.classList.remove('sv-pulse');
    void target.offsetWidth;
    target.classList.add('sv-pulse');
    setTimeout(() => target.classList.remove('sv-pulse'), 1800);
  }

  _applySearch(rawQuery) {
    const q = (rawQuery || '').trim().toLowerCase();
    const sr = this.shadowRoot;
    const countEl = sr.querySelector('.sv-search-count');
    const clearEl = sr.querySelector('.sv-search-clear');
    if (clearEl) clearEl.classList.toggle('visible', q.length > 0);

    const actions = sr.querySelectorAll('.sv-action');
    const branchHeads = sr.querySelectorAll('[data-toggle-branch]');
    const blocks = sr.querySelectorAll('.sv-block');

    if (!q) {
      actions.forEach((a) => a.classList.remove('sv-dimmed', 'sv-match'));
      branchHeads.forEach((h) => h.classList.remove('sv-match'));
      blocks.forEach((b) => b.classList.remove('sv-dimmed'));
      if (countEl) countEl.textContent = '';
      return;
    }

    let matches = 0;
    const matchingBranches = new Set();

    actions.forEach((a) => {
      const hay = a.getAttribute('data-search') || '';
      const hit = hay.includes(q);
      a.classList.toggle('sv-match', hit);
      a.classList.toggle('sv-dimmed', !hit);
      if (hit) {
        matches++;
        let p = a.parentElement;
        while (p) {
          if (p.classList?.contains('sv-branch')) matchingBranches.add(p);
          p = p.parentElement;
        }
      }
    });

    branchHeads.forEach((h) => {
      const hay = h.getAttribute('data-search') || '';
      const hit = hay.includes(q);
      h.classList.toggle('sv-match', hit);
      if (hit) {
        matches++;
        let p = h.closest('.sv-branch');
        while (p) {
          matchingBranches.add(p);
          p = p.parentElement?.closest?.('.sv-branch') || null;
        }
      }
    });

    // Expand branches containing matches
    matchingBranches.forEach((br) => {
      br.classList.remove('collapsed');
      br.querySelector(':scope > [data-toggle-branch]')?.setAttribute('aria-expanded', 'true');
    });

    blocks.forEach((b) => {
      const hasHit = b.querySelector('.sv-match') !== null;
      b.classList.toggle('sv-dimmed', !hasHit);
    });

    if (countEl) countEl.textContent = matches > 0 ? `${matches}` : '0';
  }
}
function registerShortcutViewer(tagName = 'ios-shortcut-viewer') {
  if (typeof customElements !== 'undefined' && !customElements.get(tagName)) {
    customElements.define(tagName, IosShortcutViewer);
  }
}


  registerShortcutViewer('ios-shortcut-viewer');

  global.ShortcutViewer = {
    parseShortcutBytes,
    lzfseDecompress,
    parseBplist,
    parseXmlPlist,
    listAppleArchive,
    buildShortcutAst,
    IosShortcutViewer,
    registerShortcutViewer,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
