/**
 * Unit coverage for context formatting and the primitives prompt shape.
 * @module @deepseek-ai/dsh-tool-accurate-vision
 */

import { describe, it, expect } from 'vitest'
import { formatVisionContext } from '../src/bridge.ts'
import { createBBox, primitivesAnalysisPrompt, type VisionAnalysis } from '../src/parse.ts'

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
