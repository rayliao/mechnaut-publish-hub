/**
 * 零依赖离线 QR Code SVG 生成器（ISO/IEC 18004，Byte 模式，纠错等级 M，支持 Version 1–6，最大 106 字节）。
 * 覆盖所有常见局域网 URL（如 http://192.168.1.50:8090），不依赖任何外网服务。
 */

// GF(256) with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
}

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEcc(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const msg = new Uint8Array(data.length + ecCount);
  msg.set(data);
  for (let i = 0; i < data.length; i += 1) {
    const coef = msg[i];
    if (coef !== 0) {
      for (let j = 1; j < gen.length; j += 1) {
        msg[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return Array.from(msg.slice(data.length));
}

// Version 1-6 specs for EC Level M
const VERSION_SPECS_M = [
  null,
  { version: 1, size: 21, totalData: 16, blocks: 1, dataPerBlock: 16, ecPerBlock: 10, align: [] },
  { version: 2, size: 25, totalData: 28, blocks: 1, dataPerBlock: 28, ecPerBlock: 16, align: [6, 18] },
  { version: 3, size: 29, totalData: 44, blocks: 1, dataPerBlock: 44, ecPerBlock: 26, align: [6, 22] },
  { version: 4, size: 33, totalData: 64, blocks: 2, dataPerBlock: 32, ecPerBlock: 18, align: [6, 26] },
  { version: 5, size: 37, totalData: 86, blocks: 2, dataPerBlock: 43, ecPerBlock: 24, align: [6, 30] },
  { version: 6, size: 41, totalData: 108, blocks: 4, dataPerBlock: 27, ecPerBlock: 16, align: [6, 34] },
];

function selectSpec(byteLength) {
  // Byte mode overhead for V1-V6: 4 bits mode + 8 bits length = 12 bits (+ up to 4 terminator bits) => 2 bytes
  for (let v = 1; v < VERSION_SPECS_M.length; v += 1) {
    const spec = VERSION_SPECS_M[v];
    if (byteLength + 2 <= spec.totalData) {
      return spec;
    }
  }
  throw new Error(`QR payload too long (${byteLength} bytes, max 106 bytes)`);
}

function encodeCodewords(bytes, spec) {
  const bits = [];
  const pushBits = (value, count) => {
    for (let i = count - 1; i >= 0; i -= 1) {
      bits.push((value >>> i) & 1);
    }
  };

  // Mode indicator: Byte (0100)
  pushBits(0b0100, 4);
  // Character count indicator (8 bits for versions 1-9)
  pushBits(bytes.length, 8);
  for (const b of bytes) {
    pushBits(b, 8);
  }

  const capacityBits = spec.totalData * 8;
  const terminatorLen = Math.min(4, capacityBits - bits.length);
  pushBits(0, terminatorLen);

  while (bits.length % 8 !== 0) bits.push(0);

  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) {
      byte = (byte << 1) | bits[i + j];
    }
    data.push(byte);
  }

  const padBytes = [0xec, 0x11];
  let padIndex = 0;
  while (data.length < spec.totalData) {
    data.push(padBytes[padIndex % 2]);
    padIndex += 1;
  }

  // Split into blocks and interleave data + ECC codewords
  const dataBlocks = [];
  const eccBlocks = [];
  for (let b = 0; b < spec.blocks; b += 1) {
    const start = b * spec.dataPerBlock;
    const block = data.slice(start, start + spec.dataPerBlock);
    dataBlocks.push(block);
    eccBlocks.push(rsComputeEcc(block, spec.ecPerBlock));
  }

  const result = [];
  for (let i = 0; i < spec.dataPerBlock; i += 1) {
    for (let b = 0; b < spec.blocks; b += 1) {
      result.push(dataBlocks[b][i]);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (let b = 0; b < spec.blocks; b += 1) {
      result.push(eccBlocks[b][i]);
    }
  }
  return result;
}

function createEmptyMatrix(size) {
  return Array.from({ length: size }, () => new Uint8Array(size));
}

function placeFunctionPatterns(spec) {
  const { size, align } = spec;
  const modules = createEmptyMatrix(size);
  const isFunction = createEmptyMatrix(size);

  const setFunc = (r, c, dark) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    modules[r][c] = dark ? 1 : 0;
    isFunction[r][c] = 1;
  };

  // Finder patterns + separators
  const placeFinder = (top, left) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunc(r, c, inOuter && (onBorder || inCore));
      }
    }
  };

  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  // Alignment patterns
  for (const rCenter of align) {
    for (const cCenter of align) {
      if (isFunction[rCenter][cCenter]) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunc(rCenter + dr, cCenter + dc, dist !== 1);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    if (!isFunction[6][i]) setFunc(6, i, i % 2 === 0);
    if (!isFunction[i][6]) setFunc(i, 6, i % 2 === 0);
  }

  // Reserve format information strips + dark module
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      setFunc(8, i, false);
      setFunc(i, 8, false);
    }
  }
  for (let i = size - 8; i < size; i += 1) {
    setFunc(8, i, false);
    setFunc(i, 8, false);
  }
  setFunc(size - 8, 8, true); // Dark module

  return { modules, isFunction };
}

function placeDataBits(modules, isFunction, codewords) {
  const size = modules.length;
  const totalBits = codewords.length * 8;
  let bitIndex = 0;
  let upward = true;

  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1; // Skip vertical timing column
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step;
      for (let offset = 0; offset < 2; offset += 1) {
        const c = col - offset;
        if (isFunction[row][c]) continue;
        let dark = 0;
        if (bitIndex < totalBits) {
          const byte = codewords[bitIndex >>> 3];
          dark = (byte >>> (7 - (bitIndex & 7))) & 1;
          bitIndex += 1;
        }
        modules[row][c] = dark;
      }
    }
    upward = !upward;
  }
}

function maskBit(mask, r, c) {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function computeFormatBits(mask) {
  // EC Level M = 00
  const data = (0b00 << 3) | mask;
  let rem = data << 10;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >>> i) & 1) {
      rem ^= 0x537 << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function applyMaskAndFormat(baseModules, isFunction, mask) {
  const size = baseModules.length;
  const mat = createEmptyMatrix(size);
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      const bit = baseModules[r][c];
      mat[r][c] = !isFunction[r][c] && maskBit(mask, r, c) ? bit ^ 1 : bit;
    }
  }

  const fmt = computeFormatBits(mask);
  // Copy 1: around top-left finder
  for (let i = 0; i <= 5; i += 1) mat[8][i] = (fmt >>> (14 - i)) & 1;
  mat[8][7] = (fmt >>> 8) & 1;
  mat[8][8] = (fmt >>> 7) & 1;
  mat[7][8] = (fmt >>> 6) & 1;
  for (let i = 0; i <= 5; i += 1) mat[5 - i][8] = (fmt >>> (5 - i)) & 1;

  // Copy 2: bottom-left & top-right
  for (let i = 0; i <= 6; i += 1) mat[size - 1 - i][8] = (fmt >>> (14 - i)) & 1;
  for (let i = 0; i <= 7; i += 1) mat[8][size - 8 + i] = (fmt >>> (7 - i)) & 1;

  return mat;
}

function penaltyScore(mat) {
  const size = mat.length;
  let score = 0;

  // Rule 1: adjacent runs >= 5
  const scoreRuns = (get) => {
    for (let i = 0; i < size; i += 1) {
      let runColor = get(i, 0);
      let runLen = 1;
      for (let j = 1; j < size; j += 1) {
        const val = get(i, j);
        if (val === runColor) {
          runLen += 1;
        } else {
          if (runLen >= 5) score += 3 + (runLen - 5);
          runColor = val;
          runLen = 1;
        }
      }
      if (runLen >= 5) score += 3 + (runLen - 5);
    }
  };
  scoreRuns((r, c) => mat[r][c]);
  scoreRuns((c, r) => mat[r][c]);

  // Rule 2: 2x2 blocks
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = mat[r][c];
      if (v === mat[r][c + 1] && v === mat[r + 1][c] && v === mat[r + 1][c + 1]) {
        score += 3;
      }
    }
  }

  // Rule 3: finder-like pattern 1:1:3:1:1 with 4 light on either side
  const checkLine = (arr) => {
    for (let i = 0; i <= arr.length - 11; i += 1) {
      const p1 =
        arr[i] === 1 && arr[i + 1] === 0 && arr[i + 2] === 1 && arr[i + 3] === 1 &&
        arr[i + 4] === 1 && arr[i + 5] === 0 && arr[i + 6] === 1 &&
        arr[i + 7] === 0 && arr[i + 8] === 0 && arr[i + 9] === 0 && arr[i + 10] === 0;
      const p2 =
        arr[i] === 0 && arr[i + 1] === 0 && arr[i + 2] === 0 && arr[i + 3] === 0 &&
        arr[i + 4] === 1 && arr[i + 5] === 0 && arr[i + 6] === 1 && arr[i + 7] === 1 &&
        arr[i + 8] === 1 && arr[i + 9] === 0 && arr[i + 10] === 1;
      if (p1 || p2) score += 40;
    }
  };
  for (let i = 0; i < size; i += 1) {
    checkLine(mat[i]);
    const col = new Uint8Array(size);
    for (let r = 0; r < size; r += 1) col[r] = mat[r][i];
    checkLine(col);
  }

  // Rule 4: dark ratio balance
  let dark = 0;
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) dark += mat[r][c];
  }
  const percent = (dark * 100) / (size * size);
  const k = Math.floor(Math.abs(percent - 50) / 5);
  score += k * 10;

  return score;
}

export function generateQrMatrix(text) {
  const bytes = Buffer.from(String(text), 'utf8');
  const spec = selectSpec(bytes.length);
  const codewords = encodeCodewords(bytes, spec);
  const { modules, isFunction } = placeFunctionPatterns(spec);
  placeDataBits(modules, isFunction, codewords);

  let bestMat = null;
  let bestPenalty = Infinity;
  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = applyMaskAndFormat(modules, isFunction, mask);
    const p = penaltyScore(candidate);
    if (p < bestPenalty) {
      bestPenalty = p;
      bestMat = candidate;
    }
  }
  return bestMat;
}

export function generateQrSvg(text, { margin = 4, darkColor = '#0B0A08', lightColor = '#FFFFFF' } = {}) {
  const mat = generateQrMatrix(text);
  const size = mat.length;
  const total = size + margin * 2;
  const paths = [];

  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (mat[r][c]) {
        paths.push(`M${c + margin},${r + margin}h1v1h-1z`);
      }
    }
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" ` +
    `role="img" aria-label="QR Code" shape-rendering="crispEdges">` +
    `<rect width="${total}" height="${total}" fill="${lightColor}"/>` +
    `<path d="${paths.join('')}" fill="${darkColor}"/>` +
    `</svg>`
  );
}
