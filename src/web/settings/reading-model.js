export const faces = { oppo: 1, book: 1, mi: 1, print: 1, round: 1, hand: 1 };

export const presets = {
  // Null follows the surface default. A saved number is always an explicit preference.
  oppo: { face: "oppo", size: 16, line: null, gap: null, spacing: 0 },
  book: { face: "book", size: 17, line: 1.7, gap: 8, spacing: 0.2 },
  mi: { face: "mi", size: 16, line: 1.65, gap: 7, spacing: 0 },
};

export const controls = {
  size: ["Font size", 12, 24, 1, "px"],
  line: ["Line height", 1.3, 2.2, 0.05, ""],
  gap: ["Paragraph spacing", 0, 24, 1, "px"],
  spacing: ["Letter spacing", -0.5, 2, 0.1, "px"],
};

export function paragraphSpacing(style, reader) {
  const daily = reader && style.face === "oppo";
  return { line: style.line ?? (daily ? 1.75 : 1.65), gap: style.gap ?? (daily ? Math.round((style.size || 16) * 0.8) : 7) };
}
