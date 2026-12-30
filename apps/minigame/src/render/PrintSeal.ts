/**
 * Pure layout for the printed vermilion seal. Kept free of canvas/Three so
 * every SKU's seal text can be validated in Node: one or two glyphs stack in a
 * single column, three or more switch to a two-column stamp grid and shrink to
 * stay inside the inner border. Glyph boxes never leave the inner square.
 */

export const SEAL_FRAME_SIZE = 88;
export const SEAL_INNER_INSET = 9;
export const SEAL_GLYPH_BOX_FACTOR = 0.58;
export const SEAL_GLYPH_SPACING_FACTOR = 1.08;

export const TITLE_BASELINE_Y = 636;
export const TITLE_LARGE_SIZE = 122;
export const TITLE_SMALL_SIZE = 98;
export const TITLE_LARGE_MAX_CHARS = 3;

export interface SealGlyph {
  readonly char: string;
  /** Offset from the seal centre in logical artwork pixels. */
  readonly x: number;
  readonly y: number;
}

export interface SealLayout {
  readonly glyphs: readonly SealGlyph[];
  readonly fontSize: number;
  readonly columns: number;
  readonly rows: number;
  /** Half-width of the safe square inside the inner seal border. */
  readonly innerHalf: number;
}

export function titleFontSizeFor(title: string): number {
  return Array.from(title).length <= TITLE_LARGE_MAX_CHARS ? TITLE_LARGE_SIZE : TITLE_SMALL_SIZE;
}

/**
 * The seal centre is pushed down whenever the main title's em box would
 * otherwise reach it. The returned value is the y coordinate of the frame
 * centre in logical artwork pixels.
 */
export function sealCenterYFor(title: string, sealSize: number = SEAL_FRAME_SIZE): number {
  const titleSize = titleFontSizeFor(title);
  const titleBottom = TITLE_BASELINE_Y + titleSize * 0.5 + 4;
  const clearance = 10;
  return Math.max(721, titleBottom + clearance + sealSize * 0.5);
}

export function layoutSealGlyphs(text: string, sealSize: number = SEAL_FRAME_SIZE): SealLayout {
  const chars = Array.from((text ?? '').trim()).filter((char) => char.length > 0);
  const count = chars.length;
  const innerHalf = Math.max(10, sealSize * 0.5 - SEAL_INNER_INSET);
  if (count === 0) {
    return { glyphs: [], fontSize: 28, columns: 1, rows: 1, innerHalf };
  }

  const columns = count <= 3 ? 1 : 2;
  const rows = Math.ceil(count / columns);
  const rowFit = innerHalf / ((((rows - 1) * 0.5) * SEAL_GLYPH_SPACING_FACTOR) + SEAL_GLYPH_BOX_FACTOR);
  const columnFit = columns > 1
    ? innerHalf / ((((columns - 1) * 0.5) * SEAL_GLYPH_SPACING_FACTOR) + SEAL_GLYPH_BOX_FACTOR)
    : Number.POSITIVE_INFINITY;
  const cap = columns > 1 ? 28 : rows === 1 ? 34 : 30;
  const fontSize = Math.min(cap, rowFit, columnFit);
  const gapX = columns > 1 ? fontSize * SEAL_GLYPH_SPACING_FACTOR : 0;
  const gapY = rows > 1 ? fontSize * SEAL_GLYPH_SPACING_FACTOR : 0;

  const glyphs: SealGlyph[] = [];
  for (let index = 0; index < count; index++) {
    const row = Math.floor(index / columns);
    const column = index % columns;
    const columnsInRow = row === rows - 1 ? count - row * columns : columns;
    const x = columns > 1 ? (column - (columnsInRow - 1) * 0.5) * gapX : 0;
    const y = rows > 1 ? (row - (rows - 1) * 0.5) * gapY : 0;
    glyphs.push({ char: chars[index]!, x, y });
  }
  return { glyphs, fontSize, columns, rows, innerHalf };
}
