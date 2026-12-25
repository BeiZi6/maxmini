/**
 * Zero-dependency compact QR Code (Byte mode, ECC Level L, Versions 1..12) + Unicode half-block ASCII renderer.
 * Produces real ISO/IEC 18004 scannable QR codes in terminals without external native dependencies.
 */

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255] ?? 0;
  }
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  const la = GF_LOG[a] ?? 0;
  const lb = GF_LOG[b] ?? 0;
  return GF_EXP[la + lb] ?? 0;
}

function rsGeneratorPoly(degree: number): number[] {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array<number>(poly.length + 1).fill(0);
    const factor = GF_EXP[i] ?? 1;
    for (let j = 0; j < poly.length; j++) {
      const pj = poly[j] ?? 0;
      next[j] = (next[j] ?? 0) ^ pj;
      next[j + 1] = (next[j + 1] ?? 0) ^ gfMul(pj, factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeRemainder(data: number[], ecLen: number): number[] {
  const gen = rsGeneratorPoly(ecLen);
  const rem = new Array<number>(ecLen).fill(0);
  for (const byte of data) {
    const factor = byte ^ (rem[0] ?? 0);
    rem.shift();
    rem.push(0);
    for (let i = 0; i < ecLen; i++) {
      rem[i] = (rem[i] ?? 0) ^ gfMul(gen[i + 1] ?? 0, factor);
    }
  }
  return rem;
}

interface VersionSpec {
  version: number;
  size: number;
  totalDataCodewords: number;
  ecCodewordsPerBlock: number;
  numBlocksGroup1: number;
  dataCodewordsGroup1: number;
  numBlocksGroup2: number;
  dataCodewordsGroup2: number;
  alignCoords: number[];
}

const VERSION_SPECS: VersionSpec[] = [
  { version: 1, size: 21, totalDataCodewords: 19, ecCodewordsPerBlock: 7, numBlocksGroup1: 1, dataCodewordsGroup1: 19, numBlocksGroup2: 0, dataCodewordsGroup2: 0, alignCoords: [] },
  { version: 2, size: 25, totalDataCodewords: 34, ecCodewordsPerBlock: 10, numBlocksGroup1: 1, dataCodewordsGroup1: 34, numBlocksGroup2: 0, dataCodewordsGroup2: 0, alignCoords: [6, 18] },
  { version: 3, size: 29, totalDataCodewords: 55, ecCodewordsPerBlock: 15, numBlocksGroup1: 1, dataCodewordsGroup1: 55, numBlocksGroup2: 0, dataCodewordsGroup2: 0, alignCoords: [6, 22] },
  { version: 4, size: 33, totalDataCodewords: 80, ecCodewordsPerBlock: 20, numBlocksGroup1: 1, dataCodewordsGroup1: 80, numBlocksGroup2: 0, dataCodewordsGroup2: 0, alignCoords: [6, 26] },
  { version: 5, size: 37, totalDataCodewords: 108, ecCodewordsPerBlock: 26, numBlocksGroup1: 1, dataCodewordsGroup1: 108, numBlocksGroup2: 0, dataCodewordsGroup2: 0, alignCoords: [6, 30] },
  { version: 6, size: 41, totalDataCodewords: 136, ecCodewordsPerBlock: 18, numBlocksGroup1: 2, dataCodewordsGroup1: 68, numBlocksGroup2: 0, dataCodewordsGroup2: 0, alignCoords: [6, 34] },
  { version: 7, size: 45, totalDataCodewords: 156, ecCodewordsPerBlock: 20, numBlocksGroup1: 2, dataCodewordsGroup1: 78, numBlocksGroup2: 0, dataCodewordsGroup2: 0, alignCoords: [6, 22, 38] },
  { version: 8, size: 49, totalDataCodewords: 194, ecCodewordsPerBlock: 24, numBlocksGroup1: 2, dataCodewordsGroup1: 97, numBlocksGroup2: 0, dataCodewordsGroup2: 0, alignCoords: [6, 24, 42] },
  { version: 9, size: 53, totalDataCodewords: 232, ecCodewordsPerBlock: 30, numBlocksGroup1: 2, dataCodewordsGroup1: 116, numBlocksGroup2: 0, dataCodewordsGroup2: 0, alignCoords: [6, 26, 46] },
  { version: 10, size: 57, totalDataCodewords: 274, ecCodewordsPerBlock: 18, numBlocksGroup1: 2, dataCodewordsGroup1: 68, numBlocksGroup2: 2, dataCodewordsGroup2: 69, alignCoords: [6, 28, 50] },
  { version: 11, size: 61, totalDataCodewords: 324, ecCodewordsPerBlock: 20, numBlocksGroup1: 4, dataCodewordsGroup1: 81, numBlocksGroup2: 0, dataCodewordsGroup2: 0, alignCoords: [6, 30, 54] },
  { version: 12, size: 65, totalDataCodewords: 370, ecCodewordsPerBlock: 24, numBlocksGroup1: 2, dataCodewordsGroup1: 92, numBlocksGroup2: 2, dataCodewordsGroup2: 93, alignCoords: [6, 32, 58] },
];

const VERSION_INFO_BITS: Record<number, number> = {
  7: 0x07c94,
  8: 0x085bc,
  9: 0x09a99,
  10: 0x0a4d3,
  11: 0x0bbf6,
  12: 0x0c762,
};

const FORMAT_INFO_L_MASK0 = 0x77c4;

function appendBits(bits: number[], value: number, count: number): void {
  for (let i = count - 1; i >= 0; i--) {
    bits.push((value >>> i) & 1);
  }
}

export function encodeQrMatrix(text: string): boolean[][] {
  const bytes = Array.from(Buffer.from(text, "utf8"));
  const spec = VERSION_SPECS.find((s) => {
    const countBits = s.version <= 9 ? 8 : 16;
    const maxBytes = Math.floor((s.totalDataCodewords * 8 - 4 - countBits) / 8);
    return bytes.length <= maxBytes;
  });
  if (!spec) {
    throw new Error(`QR payload too large (${bytes.length} bytes, max supported ~367 bytes)`);
  }

  const bits: number[] = [];
  appendBits(bits, 0b0100, 4);
  appendBits(bits, bytes.length, spec.version <= 9 ? 8 : 16);
  for (const b of bytes) appendBits(bits, b, 8);

  const totalBits = spec.totalDataCodewords * 8;
  const termLen = Math.min(4, totalBits - bits.length);
  appendBits(bits, 0, termLen);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataCodewords: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | (bits[i + j] ?? 0);
    dataCodewords.push(byte);
  }
  const padBytes = [0xec, 0x11] as const;
  let padIdx = 0;
  while (dataCodewords.length < spec.totalDataCodewords) {
    dataCodewords.push(padBytes[padIdx % 2] ?? 0xec);
    padIdx++;
  }

  const blocks: Array<{ data: number[]; ec: number[] }> = [];
  let offset = 0;
  for (let i = 0; i < spec.numBlocksGroup1; i++) {
    const slice = dataCodewords.slice(offset, offset + spec.dataCodewordsGroup1);
    offset += spec.dataCodewordsGroup1;
    blocks.push({ data: slice, ec: rsComputeRemainder(slice, spec.ecCodewordsPerBlock) });
  }
  for (let i = 0; i < spec.numBlocksGroup2; i++) {
    const slice = dataCodewords.slice(offset, offset + spec.dataCodewordsGroup2);
    offset += spec.dataCodewordsGroup2;
    blocks.push({ data: slice, ec: rsComputeRemainder(slice, spec.ecCodewordsPerBlock) });
  }

  const finalCodewords: number[] = [];
  const maxDataLen = Math.max(spec.dataCodewordsGroup1, spec.dataCodewordsGroup2);
  for (let i = 0; i < maxDataLen; i++) {
    for (const b of blocks) {
      const val = b.data[i];
      if (val !== undefined) finalCodewords.push(val);
    }
  }
  for (let i = 0; i < spec.ecCodewordsPerBlock; i++) {
    for (const b of blocks) {
      const val = b.ec[i];
      if (val !== undefined) finalCodewords.push(val);
    }
  }

  const size = spec.size;
  const modules: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const isFunc: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));

  const setModule = (r: number, c: number, val: boolean) => {
    const row = modules[r];
    if (row && c >= 0 && c < size) row[c] = val;
  };

  const getFunc = (r: number, c: number): boolean => isFunc[r]?.[c] ?? false;

  const setFunc = (r: number, c: number, val: boolean) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      setModule(r, c, val);
      const fRow = isFunc[r];
      if (fRow) fRow[c] = true;
    }
  };

  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dark =
          inOuter &&
          (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFunc(r, c, dark);
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  for (const ar of spec.alignCoords) {
    for (const ac of spec.alignCoords) {
      if (getFunc(ar, ac)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFunc(ar + dr, ac + dc, dark);
        }
      }
    }
  }

  setFunc(size - 8, 8, true);
  for (let i = 0; i < 9; i++) {
    if (!getFunc(8, i)) setFunc(8, i, false);
    if (!getFunc(i, 8)) setFunc(i, 8, false);
  }
  for (let i = size - 8; i < size; i++) {
    setFunc(8, i, false);
    setFunc(i, 8, false);
  }

  if (spec.version >= 7) {
    const vBits = VERSION_INFO_BITS[spec.version] ?? 0;
    for (let i = 0; i < 18; i++) {
      const bit = ((vBits >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFunc(a, b, bit);
      setFunc(b, a, bit);
    }
  }

  let bitIdx = 0;
  const totalFinalBits = finalCodewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      const upward = ((right + 1) & 2) === 0;
      const r = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (getFunc(r, c)) continue;
        let bit = false;
        if (bitIdx < totalFinalBits) {
          const cw = finalCodewords[bitIdx >>> 3] ?? 0;
          bit = ((cw >>> (7 - (bitIdx & 7))) & 1) === 1;
          bitIdx++;
        }
        const mask = (r + c) % 2 === 0;
        setModule(r, c, mask ? !bit : bit);
      }
    }
  }

  const getF = (i: number) => ((FORMAT_INFO_L_MASK0 >>> i) & 1) === 1;
  for (let i = 0; i <= 5; i++) setModule(8, i, getF(14 - i));
  setModule(8, 7, getF(8));
  setModule(8, 8, getF(7));
  setModule(7, 8, getF(6));
  for (let i = 0; i <= 5; i++) setModule(5 - i, 8, getF(5 - i));
  for (let i = 0; i < 8; i++) setModule(8, size - 1 - i, getF(i));
  for (let i = 0; i < 7; i++) setModule(size - 7 + i, 8, getF(14 - i));

  return modules;
}

export function renderAsciiQr(text: string, quietZone = 2): string {
  const matrix = encodeQrMatrix(text);
  const size = matrix.length;
  const total = size + quietZone * 2;
  const isDark = (r: number, c: number): boolean => {
    const mr = r - quietZone;
    const mc = c - quietZone;
    if (mr < 0 || mr >= size || mc < 0 || mc >= size) return false;
    return matrix[mr]?.[mc] ?? false;
  };
  const lines: string[] = [];
  for (let r = 0; r < total; r += 2) {
    let line = "";
    for (let c = 0; c < total; c++) {
      const topLight = !isDark(r, c);
      const bottomLight = r + 1 < total ? !isDark(r + 1, c) : true;
      if (topLight && bottomLight) line += "\u2588";
      else if (topLight && !bottomLight) line += "\u2580";
      else if (!topLight && bottomLight) line += "\u2584";
      else line += " ";
    }
    lines.push(line);
  }
  return lines.join("\n");
}

export function normalizeShortCode(raw: string): string {
  return raw.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
}

export function formatShortCode(code: string): string {
  const clean = normalizeShortCode(code);
  if (clean.length === 6) {
    return `${clean.slice(0, 3)}-${clean.slice(3)}`;
  }
  return clean;
}
