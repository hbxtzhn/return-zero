import fs from "node:fs/promises";

function size(width, height) {
  return width > 0 && height > 0 && width <= 0x7fffffff && height <= 0x7fffffff ? { width, height } : null;
}

// The orientation tag lives in the first TIFF directory of EXIF APP1.
/** @param {Buffer} tiff */
function orientation(tiff) {
  const order = tiff.toString("latin1", 0, 2);
  if (order !== "II" && order !== "MM") return null;
  const u16 = (offset) => order === "II" ? tiff.readUInt16LE(offset) : tiff.readUInt16BE(offset);
  const u32 = (offset) => order === "II" ? tiff.readUInt32LE(offset) : tiff.readUInt32BE(offset);
  if (u16(2) !== 42) return null;
  const start = u32(4);
  const count = u16(start);
  if (start + 2 + 12 * count > tiff.length) return null;
  for (let i = 0; i < count; i++) {
    const offset = start + 2 + i * 12;
    if (u16(offset) !== 0x112) continue;
    if (u16(offset + 2) !== 3 || u32(offset + 4) !== 1) return null;
    const value = u16(offset + 8);
    return value >= 1 && value <= 8 ? value : null;
  }
  return 1;
}

/** @param {import("node:fs/promises").FileHandle} file @param {number} length */
async function jpegSize(file, length) {
  // Skip unrelated segments rather than pulling compressed pixels into memory.
  const limit = Math.min(65536, length - 1);
  const head = Buffer.alloc(4);
  if ((await file.read(head, 0, 2, 0)).bytesRead !== 2 || head.readUInt16BE() !== 0xffd8) return null;
  let rotation = 1;
  let offset = 2;
  let dimensions = null;
  for (let i = 0; i < 64 && offset + 4 <= limit; i++) {
    if ((await file.read(head, 0, 4, offset)).bytesRead !== 4 || head[0] !== 0xff) return null;
    const marker = head[1];
    if (marker === 0xda) return dimensions && rotation >= 5 ? size(dimensions.height, dimensions.width) : dimensions;
    const bytes = head.readUInt16BE(2) - 2;
    offset += 4;
    if (bytes < 0 || offset + bytes > limit) return null;
    if (marker === 0xe1 || (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))) {
      const segment = Buffer.alloc(bytes);
      if ((await file.read(segment, 0, bytes, offset)).bytesRead !== bytes) return null;
      if (marker === 0xe1) {
        if (segment.toString("latin1", 0, 6) === "Exif\0\0") {
          rotation = orientation(segment.subarray(6));
          if (!rotation) return null;
        }
      } else {
        const width = segment.readUInt16BE(3);
        const height = segment.readUInt16BE(1);
        dimensions = size(width, height);
      }
    }
    offset += bytes;
  }
  return null;
}

/** @param {Buffer} b */
function rasterSize(b) {
  if (b.toString("hex", 0, 16) === "89504e470d0a1a0a0000000d49484452") return size(b.readUInt32BE(16), b.readUInt32BE(20));
  if (/^GIF8[79]a$/.test(b.toString("latin1", 0, 6))) return size(b.readUInt16LE(6), b.readUInt16LE(8));
  if (b.toString("latin1", 0, 4) !== "RIFF" || b.toString("latin1", 8, 12) !== "WEBP") return null;
  switch (b.toString("latin1", 12, 16)) {
    case "VP8X": return size(1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3));
    case "VP8L": {
      if (b[20] !== 0x2f) return null;
      const bits = b.readUInt32LE(21);
      return size(1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff));
    }
    case "VP8 ":
      if (b.readUIntBE(23, 3) !== 0x9d012a) return null;
      return size(b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff);
    default: return null;
  }
}

/** @param {string} path @param {import("node:fs").BigIntStats} stat */
export async function readImageSize(path, stat) {
  const file = await fs.open(path, "r");
  try {
    const current = await file.stat({ bigint: true });
    if (stat.size !== current.size || stat.mtimeNs !== current.mtimeNs) return null;
    const length = Number(stat.size);
    if (/\.jpe?g$/.test(path)) return await jpegSize(file, length);
    const bytes = Math.min(length - 1, path.endsWith(".gif") ? 10 : path.endsWith(".png") ? 24 : 30);
    if (bytes < 10) return null;
    const header = Buffer.alloc(bytes);
    return (await file.read(header, 0, bytes, 0)).bytesRead === bytes ? rasterSize(header) : null;
  } finally {
    await file.close();
  }
}
