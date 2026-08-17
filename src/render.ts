/**
 * Annotation rendering: sniff the intrinsic image dimensions from raw header
 * bytes and build a self-contained SVG that embeds the original image with
 * normalised bounding-box primitives drawn on top. Pure and dependency-free —
 * an SVG needs no re-encoding of raster pixels, so no native image library.
 * @module @deepseek-ai/dsh-tool-accurate-vision/render
 */

import type { VisualPrimitive } from './parse.ts'

/** Intrinsic pixel dimensions of an encoded image. */
export interface ImageSize {
  width: number
  height: number
}

/**
 * Sniff the intrinsic size of a PNG / GIF / JPEG / WebP image from its header
 * bytes. Returns `undefined` when the format is unrecognised or the header is
 * truncated; no pixel data is decoded.
 */
export function imageSize(bytes: Uint8Array): ImageSize | undefined {
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    // PNG: IHDR width/height are big-endian uint32 at offsets 16 and 20.
    return { width: readU32BE(bytes, 16), height: readU32BE(bytes, 20) }
  }
  if (bytes.length >= 10 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    // GIF: little-endian uint16 at offsets 6 and 8.
    return { width: at(bytes, 6) | (at(bytes, 7) << 8), height: at(bytes, 8) | (at(bytes, 9) << 8) }
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) return jpegSize(bytes)
  if (bytes.length >= 30 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return webpSize(bytes)
  return undefined
}

/** Bounds-tolerant byte read: 0 when `i` is past the end. */
function at(b: Uint8Array, i: number): number {
  return b[i] ?? 0
}

function readU32BE(b: Uint8Array, off: number): number {
  return ((at(b, off) << 24) | (at(b, off + 1) << 16) | (at(b, off + 2) << 8) | at(b, off + 3)) >>> 0
}

function ascii(b: Uint8Array, from: number, to: number): string {
  return String.fromCharCode(...b.subarray(from, to))
}

function jpegSize(b: Uint8Array): ImageSize | undefined {
  // Walk segment markers until an SOFn (frame header) carries the dimensions.
  for (let i = 2; i + 9 < b.length;) {
    if (b[i] !== 0xff) { i++; continue }
    const marker = at(b, i + 1)
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd9)) { i += 2; continue }
    const len = (at(b, i + 2) << 8) | at(b, i + 3)
    const isSOF = (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
    if (isSOF) {
      return { height: (at(b, i + 5) << 8) | at(b, i + 6), width: (at(b, i + 7) << 8) | at(b, i + 8) }
    }
    if (len < 2) return undefined
    i += 2 + len
  }
  return undefined
}

function webpSize(b: Uint8Array): ImageSize | undefined {
  const chunk = ascii(b, 12, 16)
  if (chunk === 'VP8X') {
    // Canvas size: 24-bit little-endian minus one, at offsets 24 and 27.
    if (b.length < 30) return undefined
    return {
      width: 1 + (at(b, 24) | (at(b, 25) << 8) | (at(b, 26) << 16)),
      height: 1 + (at(b, 27) | (at(b, 28) << 8) | (at(b, 29) << 16)),
    }
  }
  if (chunk === 'VP8 ') {
    // Lossy: 14-byte chunk header, then 3-byte frame tag, then dimensions
    // as 14-bit little-endian values interleaved with a 2-bit scale.
    const w = at(b, 26) | ((at(b, 27) & 0x3f) << 8)
    const h = at(b, 28) | ((at(b, 29) & 0x3f) << 8)
    return { width: w, height: h }
  }
  if (chunk === 'VP8L') {
    // Lossless: 5-byte chunk header, signature 0x2f, then 14-bit dimensions.
    const bits = at(b, 21) | (at(b, 22) << 8) | (at(b, 23) << 16) | (at(b, 24) << 24)
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
  }
  return undefined
}

/** Options for {@link buildAnnotatedSvg}. */
export interface AnnotatedSvgOptions {
  /** The original image as a data URL; embedded verbatim into the SVG. */
  imageDataUrl: string
  width: number
  height: number
  /** Normalised (0–1000) primitives to draw. */
  primitives: VisualPrimitive[]
  /** Optional ref label to highlight (red, thicker stroke). */
  highlight?: string
}

/**
 * Build a self-contained SVG: the original image embedded as a data URL with
 * one labelled rectangle per primitive, coordinates mapped from the 0–1000
 * normalised space onto the intrinsic pixel size.
 */
export function buildAnnotatedSvg(options: AnnotatedSvgOptions): string {
  const { imageDataUrl, width, height, primitives, highlight } = options
  const fontSize = Math.max(13, Math.round(height * 0.02))
  const parts: string[] = []
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"`,
    ` viewBox="0 0 ${width} ${height}">`,
    `<image href="${xmlEscape(imageDataUrl)}" x="0" y="0" width="${width}" height="${height}"/>`,
  )
  for (const prim of primitives) {
    const x1 = (prim.box.x1 / 1000) * width
    const y1 = (prim.box.y1 / 1000) * height
    const x2 = (prim.box.x2 / 1000) * width
    const y2 = (prim.box.y2 / 1000) * height
    const isHi = highlight !== undefined && prim.label === highlight
    const stroke = isHi ? '#ff2828' : '#32dc3c'
    parts.push(
      `<rect x="${fmt(x1)}" y="${fmt(y1)}" width="${fmt(x2 - x1)}" height="${fmt(y2 - y1)}"`,
      ` fill="none" stroke="${stroke}" stroke-width="${isHi ? 5 : 3}"/>`,
    )
    if (prim.label.length > 0) {
      const label = `${prim.label} #${prim.id}`
      const tw = estimateTextWidth(label, fontSize)
      const th = fontSize + 6
      let ly = y1 - th - 2
      if (ly < 0) ly = y1 + 4
      parts.push(
        `<rect x="${fmt(x1)}" y="${fmt(ly)}" width="${fmt(tw)}" height="${th}" fill="#000000" fill-opacity="0.85"/>`,
        `<text x="${fmt(x1 + 4)}" y="${fmt(ly + fontSize)}" font-family="PingFang SC, Hiragino Sans GB, sans-serif"`,
        ` font-size="${fontSize}" fill="${isHi ? '#ffdc50' : '#78ff82'}">${xmlEscape(label)}</text>`,
      )
    }
  }
  parts.push('</svg>')
  return parts.join('')
}

function fmt(n: number): string {
  return String(Math.round(n * 100) / 100)
}

function xmlEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** Rough text width: CJK/full-width glyphs count ~1em, others ~0.6em. */
function estimateTextWidth(s: string, fontSize: number): number {
  let units = 0
  for (const ch of s) units += ch.charCodeAt(0) > 0x2e80 ? 1 : 0.6
  return Math.round(units * fontSize + 8)
}
