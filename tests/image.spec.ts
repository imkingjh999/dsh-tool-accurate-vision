/**
 * Unit coverage for the image helpers: MIME detection, data-URL building,
 * dimension sniffing, and annotated-SVG rendering.
 * @module @deepseek-ai/dsh-tool-accurate-vision
 */

import { describe, it, expect } from 'vitest'
import { mimeTypeForPath, buildDataUrl } from '../src/bridge.ts'
import { imageSize, buildAnnotatedSvg } from '../src/render.ts'
import { createBBox } from '../src/parse.ts'

describe('mimeTypeForPath', () => {
  it('detects supported types', () => {
    expect(mimeTypeForPath('x.png')).toBe('image/png')
    expect(mimeTypeForPath('x.jpg')).toBe('image/jpeg')
    expect(mimeTypeForPath('x.JPEG')).toBe('image/jpeg')
    expect(mimeTypeForPath('x.gif')).toBe('image/gif')
    expect(mimeTypeForPath('x.webp')).toBe('image/webp')
  })

  it('returns undefined for unknown', () => {
    expect(mimeTypeForPath('x.pdf')).toBeUndefined()
  })
})

describe('buildDataUrl', () => {
  it('builds a data URI', () => {
    expect(buildDataUrl('image/png', new Uint8Array([0x89, 0x50]))).toMatch(/^data:image\/png;base64,/)
  })
})

describe('imageSize', () => {
  it('reads PNG dimensions from IHDR', () => {
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
      'base64',
    )
    expect(imageSize(new Uint8Array(png))).toEqual({ width: 1, height: 1 })
  })

  it('reads GIF dimensions', () => {
    const gif = Buffer.from(
      'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
      'base64',
    )
    expect(imageSize(new Uint8Array(gif))).toEqual({ width: 1, height: 1 })
  })

  it('reads JPEG dimensions from an SOF marker', () => {
    // SOI + APP0(JFIF) + SOF0 carrying a 1x1 frame.
    const jpeg = new Uint8Array([
      0xff, 0xd8,
      0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46,
      0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x01, 0x00, 0x01, 0x03,
    ])
    expect(imageSize(jpeg)).toEqual({ width: 1, height: 1 })
  })

  it('returns undefined for unknown bytes', () => {
    expect(imageSize(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).toBeUndefined()
  })
})

describe('buildAnnotatedSvg', () => {
  const prim = (id: string, label: string, x1: number, y1: number, x2: number, y2: number) => ({
    id,
    type: 'box',
    label,
    box: createBBox(x1, y1, x2, y2),
    confidence: 0.9,
  })

  it('draws one labelled rect per primitive in the viewBox space', () => {
    const svg = buildAnnotatedSvg({
      imageDataUrl: 'data:image/png;base64,aGVsbG8=',
      width: 1000,
      height: 500,
      primitives: [prim('v1', '居里夫人', 100, 200, 500, 400)],
    })
    expect(svg).toContain('viewBox="0 0 1000 500"')
    expect(svg).toContain('data:image/png;base64,aGVsbG8=')
    expect(svg.match(/<rect [^>]*fill="none"/g)).toHaveLength(1)
    expect(svg).toContain('居里夫人 #v1')
    // Normalised x1=100 maps to pixel 100 on a 1000-wide canvas.
    expect(svg).toContain('x="100"')
  })

  it('escapes XML in labels', () => {
    const svg = buildAnnotatedSvg({
      imageDataUrl: 'data:image/png;base64,aGVsbG8=',
      width: 100,
      height: 100,
      primitives: [prim('v1', 'a<b>&"c', 0, 0, 100, 100)],
    })
    expect(svg).toContain('a&lt;b&gt;&amp;&quot;c')
    expect(svg).not.toContain('a<b>')
  })

  it('highlights the configured label in red', () => {
    const svg = buildAnnotatedSvg({
      imageDataUrl: 'data:image/png;base64,aGVsbG8=',
      width: 100,
      height: 100,
      highlight: 'target',
      primitives: [prim('v1', 'target', 0, 0, 50, 50), prim('v2', 'other', 60, 60, 90, 90)],
    })
    expect(svg).toContain('#ff2828')
    expect(svg).toContain('#32dc3c')
  })
})
