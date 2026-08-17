/**
 * Unit coverage for the pure parsing core: box validation, response parsing
 * (alternative field names, fenced JSON, inverted corners, think blocks),
 * markdown fence stripping, and content normalisation.
 * @module @deepseek-ai/dsh-tool-accurate-vision
 */

import { describe, it, expect } from 'vitest'
import {
  createBBox,
  bboxEdgeDistance,
  parseAnalysisResponse,
  stripMarkdownFences,
  normalizeContent,
} from '../src/parse.ts'

describe('createBBox', () => {
  it('accepts valid coordinates', () => {
    expect(createBBox(0, 0, 1000, 1000)).toEqual({ x1: 0, y1: 0, x2: 1000, y2: 1000 })
  })

  it('rejects out-of-range coordinates', () => {
    expect(() => createBBox(1001, 0, 1000, 1000)).toThrow()
    expect(() => createBBox(-1, 0, 100, 100)).toThrow()
  })
})

describe('bboxEdgeDistance', () => {
  // Regression fixture from the physicists-diagram case study: 居里夫人 with
  // 皮卡尔德 up-right of it. The facing edges are 皮卡尔德's LEFT (810) vs
  // 居里夫人's RIGHT (720) → dx 90, and 居里夫人's TOP (420) vs 皮卡尔德's
  // BOTTOM (400) → dy 20; hypot(90, 20) ≈ 92.20.
  const curie = { x1: 565, y1: 420, x2: 720, y2: 480 }
  const piccard = { x1: 810, y1: 345, x2: 945, y2: 400 }

  it('pairs facing edges on both axes (case-study fixture)', () => {
    expect(bboxEdgeDistance(curie, piccard)).toBeCloseTo(92.20, 2)
  })

  it('is symmetric regardless of argument order', () => {
    expect(bboxEdgeDistance(piccard, curie)).toBeCloseTo(92.20, 2)
  })

  it('never pairs two left edges or two bottoms', () => {
    // Wrong pairings would give hypot(810-565, 480-400) ≈ 253 or similar;
    // the facing-edge result is exact.
    expect(bboxEdgeDistance(curie, piccard)).not.toBeCloseTo(253.5, 0)
  })

  it('returns the pure vertical gap when x intervals overlap', () => {
    // 郎之万 sits directly below 居里夫人: x ranges overlap, dy = 500-480.
    const langevin = { x1: 475, y1: 500, x2: 615, y2: 555 }
    expect(bboxEdgeDistance(curie, langevin)).toBe(20)
  })

  it('returns the pure horizontal gap when y intervals overlap', () => {
    const left = { x1: 100, y1: 100, x2: 200, y2: 200 }
    const right = { x1: 350, y1: 120, x2: 450, y2: 220 }
    expect(bboxEdgeDistance(left, right)).toBe(150)
  })

  it('combines axis gaps diagonally', () => {
    const a = { x1: 0, y1: 0, x2: 100, y2: 100 }
    const b = { x1: 130, y1: 140, x2: 200, y2: 200 }
    expect(bboxEdgeDistance(a, b)).toBe(50) // hypot(30, 40)
  })

  it('returns 0 for overlapping boxes', () => {
    const a = { x1: 0, y1: 0, x2: 200, y2: 200 }
    const b = { x1: 100, y1: 100, x2: 300, y2: 300 }
    expect(bboxEdgeDistance(a, b)).toBe(0)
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

describe('stripMarkdownFences', () => {
  it('strips json fences', () => {
    expect(stripMarkdownFences('{"a":1}')).toBe('{"a":1}')
    expect(stripMarkdownFences('```json\n{"a":1}\n```')).toBe('{"a":1}')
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
