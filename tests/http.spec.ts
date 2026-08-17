/**
 * Unit coverage for the HTTP path of runVisionAnalysis: a mocked global fetch
 * exercises success, provider errors, timeouts, caller cancellation, array
 * content parts, and the note-only fallback for unparseable output.
 * @module @deepseek-ai/dsh-tool-accurate-vision
 */

import { describe, it, expect, vi, afterEach } from 'vitest'
import { runVisionAnalysis, type VisionAnalysisParams } from '../src/bridge.ts'

function baseParams(overrides: Partial<VisionAnalysisParams> = {}): VisionAnalysisParams {
  return {
    apiKey: 'test-key',
    baseUrl: 'https://vision.example.com/v1/',
    model: 'test-model',
    maxTokens: 512,
    temperature: 0,
    timeoutSecs: 30,
    imageDataUrl: 'data:image/png;base64,aGVsbG8=',
    primitives: true,
    ...overrides,
  }
}

function completionResponse(content: unknown, status = 200): Response {
  return new Response(
    JSON.stringify({ choices: [{ message: { content } }] }),
    { status, headers: { 'Content-Type': 'application/json' } },
  )
}

/** A fetch mock whose promise only settles when its request signal aborts. */
function hangingFetch(): ReturnType<typeof vi.fn> {
  return vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
  }))
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('runVisionAnalysis thinking switch', () => {
  it('sends thinking:{type:disabled} when disableThinking is true', async () => {
    const fetchMock = vi.fn(async () => completionResponse('{"image_overview":"x"}'))
    vi.stubGlobal('fetch', fetchMock)

    await runVisionAnalysis(baseParams({ disableThinking: true }))

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    const body = JSON.parse(String(init.body)) as { thinking?: { type?: string } }
    expect(body.thinking).toEqual({ type: 'disabled' })
  })

  it('omits the thinking field by default (providers reject unknown args)', async () => {
    const fetchMock = vi.fn(async () => completionResponse('{"image_overview":"x"}'))
    vi.stubGlobal('fetch', fetchMock)

    await runVisionAnalysis(baseParams())

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    const body = JSON.parse(String(init.body)) as { thinking?: unknown }
    expect(body.thinking).toBeUndefined()
  })
})

describe('runVisionAnalysis', () => {
  it('parses a successful primitives response and sends a well-formed request', async () => {
    const fetchMock = vi.fn(async () => completionResponse(JSON.stringify({
      image_overview: 'A cat',
      visual_primitives: [
        { id: 'v1', type: 'box', ref: 'cat', bbox_2d: [10, 20, 300, 400], confidence: 0.9 },
      ],
    })))
    vi.stubGlobal('fetch', fetchMock)

    const result = await runVisionAnalysis(baseParams())

    expect(result.note.imageOverview).toBe('A cat')
    expect(result.primitives).toHaveLength(1)
    expect(result.primitives[0]?.label).toBe('cat')

    // The mock signature ignores its arguments, so the recorded call tuple is
    // typed empty; recover the real arguments through an unknown cast.
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    // Trailing slashes on baseUrl are trimmed before the endpoint is appended.
    expect(url).toBe('https://vision.example.com/v1/chat/completions')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer test-key')

    const body = JSON.parse(String(init.body)) as {
      model: string
      max_tokens?: number
      temperature?: number
      messages: Array<{ content: Array<{ type: string; text?: string }> }>
    }
    expect(body.model).toBe('test-model')
    expect(body.max_tokens).toBe(512)
    expect(body.temperature).toBeUndefined()
    expect(body.messages[0]!.content[0]!.text).toContain('visual_primitives')
    expect(body.messages[0]!.content[1]!.type).toBe('image_url')
  })

  it('collapses array content parts before parsing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => completionResponse([
      { type: 'text', text: '{"image_overview":' },
      { type: 'text', text: '"split across parts"}' },
    ])))

    const result = await runVisionAnalysis(baseParams())
    expect(result.note.imageOverview).toBe('split across parts')
  })

  it('falls back to a note-only analysis on unparseable content', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => completionResponse('The model rambled, no JSON here.')))

    const result = await runVisionAnalysis(baseParams())
    expect(result.primitives).toHaveLength(0)
    expect(result.note.imageOverview).toContain('rambled')
  })

  it('throws with status and body on a non-2xx response', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('quota exceeded', { status: 429 })))

    await expect(runVisionAnalysis(baseParams())).rejects.toThrow('HTTP 429')
  })

  it('maps a request timeout to a descriptive error', async () => {
    vi.stubGlobal('fetch', hangingFetch())

    await expect(runVisionAnalysis(baseParams({ timeoutSecs: 0.05 })))
      .rejects.toThrow('timed out after 0.05s')
  })

  it('rethrows the original error when the caller aborts', async () => {
    const controller = new AbortController()
    vi.stubGlobal('fetch', hangingFetch())

    const promise = runVisionAnalysis(baseParams({ signal: controller.signal }))
    controller.abort()
    await expect(promise).rejects.toThrow('Aborted')
  })
})
