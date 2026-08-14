/**
 * Unit coverage for the pure vision bridge: box validation, response parsing
 * (alternative field names, fenced JSON, inverted corners), formatting, MIME
 * detection, data-URL building, and the prompt shape. Ported from the
 * `pi-accurate-vision` node:test suite and adapted to vitest.
 * @module @deepseek-ai/dsh-tool-accurate-vision
 */

import { describe, it, expect } from 'vitest'
import {
  createBBox,
  parseAnalysisResponse,
  formatVisionContext,
  stripMarkdownFences,
  mimeTypeForPath,
  buildDataUrl,
  primitivesAnalysisPrompt,
  normalizeContent,
  type VisionAnalysis,
} from '../src/bridge.ts'

describe('createBBox', () => {
  it('accepts valid coordinates', () => {
    expect(createBBox(0, 0, 1000, 1000)).toEqual({ x1: 0, y1: 0, x2: 1000, y2: 1000 })
  })

  it('rejects out-of-range coordinates', () => {
    expect(() => createBBox(1001, 0, 1000, 1000)).toThrow()
    expect(() => createBBox(-1, 0, 100, 100)).toThrow()
  })
})

describe('parseAnalysisResponse', () => {
  it('parses a full response with primitives', () => {
    const raw = JSON.stringify({
      image_overview: 'A cat on a mat',
      visible_text: 'Welcome',
      objects_and_layout: 'One cat, center',
      visual_primitives: [{ id: 'v1', type: 'box', ref: 'cat', bbox_2d: [100, 200, 500, 600], confidence: 0.95 }],
    })
    const a = parseAnalysisResponse(raw)
    expect(a.note.imageOverview).toBe('A cat on a mat')
    expect(a.primitives).toHaveLength(1)
    expect(a.primitives[0]?.label).toBe('cat')
    expect(a.primitives[0]?.box).toEqual({ x1: 100, y1: 200, x2: 500, y2: 600 })
  })

  it('accepts alternative box field names', () => {
    for (const field of ['box', 'bbox', 'bbox_2d', 'box_2d']) {
      const a = parseAnalysisResponse(JSON.stringify({
        image_overview: 'T',
        visual_primitives: [{ id: 'v1', [field]: [10, 20, 300, 400], confidence: 0.9 }],
      }))
      expect(a.primitives, `failed for field ${field}`).toHaveLength(1)
      expect(a.primitives[0]?.box).toEqual({ x1: 10, y1: 20, x2: 300, y2: 400 })
    }
  })

  it('accepts alternative array field names', () => {
    for (const field of ['visual_primitives', 'visual_anchors', 'anchors', 'primitives']) {
      const a = parseAnalysisResponse(JSON.stringify({
        image_overview: 'T',
        [field]: [{ id: 'p1', box: [0, 0, 100, 100] }],
      }))
      expect(a.primitives, `failed for field ${field}`).toHaveLength(1)
    }
  })

  it('parses label from ref or label', () => {
    const a = parseAnalysisResponse(JSON.stringify({
      image_overview: 'T',
      visual_primitives: [
        { ref: 'via ref', box: [0, 0, 10, 10] },
        { label: 'via label', box: [0, 0, 10, 10] },
      ],
    }))
    expect(a.primitives[0]?.label).toBe('via ref')
    expect(a.primitives[1]?.label).toBe('via label')
  })

  it('parses fenced JSON', () => {
    const a = parseAnalysisResponse('```json\n{"image_overview":"x","visible_text":"y"}\n```')
    expect(a.note.imageOverview).toBe('x')
    expect(a.primitives).toHaveLength(0)
  })

  it('returns empty primitives when none present', () => {
    const a = parseAnalysisResponse('{"image_overview":"Just text"}')
    expect(a.note.imageOverview).toBe('Just text')
    expect(a.primitives).toHaveLength(0)
  })

  it('parses visible_text as array joined with semicolons', () => {
    const a = parseAnalysisResponse(JSON.stringify({ image_overview: 'x', visible_text: ['a', 'b'] }))
    expect(a.note.visibleText).toBe('a; b')
  })

  it('normalises inverted bounding boxes', () => {
    const a = parseAnalysisResponse(JSON.stringify({
      image_overview: 'x',
      visual_primitives: [{ id: 'v1', box: [500, 600, 100, 200] }],
    }))
    expect(a.primitives).toHaveLength(1)
    expect(a.primitives[0]?.box).toEqual({ x1: 100, y1: 200, x2: 500, y2: 600 })
  })

  it('strips <think> reasoning blocks before parsing', () => {
    const a = parseAnalysisResponse('<think>let me reason</think>\n{"image_overview":"y"}')
    expect(a.note.imageOverview).toBe('y')
  })
})

describe('formatVisionContext', () => {
  it('formats with primitives', () => {
    const a: VisionAnalysis = {
      note: { imageOverview: 'Test.', objectsAndLayout: 'One box.', visibleText: '' },
      primitives: [{ id: 'v1', type: 'box', label: 'Obj', box: createBBox(10, 20, 300, 400), confidence: 0.9 }],
    }
    const ctx = formatVisionContext(a)
    expect(ctx).toContain('<visual_primitives coord="norm-1000"')
    expect(ctx).toContain('v1 | type: box | box: [10,20,300,400]')
    expect(ctx).not.toContain('<evidence>')
    expect(ctx).not.toContain('<visible_text>')
  })

  it('shows unavailable when no primitives', () => {
    const a: VisionAnalysis = {
      note: { imageOverview: '', visibleText: '', objectsAndLayout: '' },
      primitives: [],
    }
    expect(formatVisionContext(a)).toContain('unavailable')
  })
})

describe('stripMarkdownFences', () => {
  it('strips json fences', () => {
    expect(stripMarkdownFences('{"a":1}')).toBe('{"a":1}')
    expect(stripMarkdownFences('```json\n{"a":1}\n```')).toBe('{"a":1}')
  })
})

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

describe('primitivesAnalysisPrompt', () => {
  it('contains key instructions', () => {
    const p = primitivesAnalysisPrompt()
    expect(p).toContain('visual_primitives')
    expect(p).toContain('bbox_2d')
    expect(p).toContain('0-1000')
  })

  it('produces a parseable JSON shape', () => {
    const p = primitivesAnalysisPrompt()
    const block = p.slice(p.indexOf('{'), p.lastIndexOf('}') + 1)
    expect(() => JSON.parse(block)).not.toThrow()
  })
})

describe('normalizeContent', () => {
  it('passes strings through', () => {
    expect(normalizeContent('hi')).toBe('hi')
  })

  it('normalises array content to a string', () => {
    expect(normalizeContent([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }])).toBe('a\nb')
  })

  it('returns empty string for undefined/null', () => {
    expect(normalizeContent(undefined)).toBe('')
    expect(normalizeContent(null)).toBe('')
  })
})
