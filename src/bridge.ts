/**
 * Vision analysis bridge — coordinate-based region detection (0–1000 normalised).
 *
 * Faithful port of the `pi-accurate-vision` vision core (itself a TypeScript
 * extraction of DeepSeek-TUI's `crates/tui/src/vision/bridge.rs`). Pure,
 * dependency-free, and provider-agnostic: it speaks any OpenAI-compatible
 * vision `chat/completions` endpoint. The {@link ./index.ts} host plugin wires
 * it to the DeepSeek Harness tool registry.
 * @module @deepseek-ai/dsh-tool-accurate-vision/bridge
 */

// ── Constants ────────────────────────────────────────────────────────

/** Bounding-box coordinates are normalised to `0..NORM_MAX`. */
export const NORM_MAX = 1000

/** Maximum accepted image size in bytes (20 MB). */
export const MAX_IMAGE_BYTES = 20_000_000

/** User-Agent sent to the vision provider; kept in sync with package.json. */
export const USER_AGENT = 'dsh-tool-accurate-vision (+https://github.com/deepseek-ai/deepseek-harness)'

// ── Types ────────────────────────────────────────────────────────────

/** Normalised bounding box `[x1, y1, x2, y2]` in the 0–1000 coordinate space. */
export interface BBox {
  x1: number
  y1: number
  x2: number
  y2: number
}

/**
 * Create a BBox with validation.
 * @param x1 - top-left x in 0..1000.
 * @param y1 - top-left y in 0..1000.
 * @param x2 - bottom-right x in 0..1000.
 * @param y2 - bottom-right y in 0..1000.
 * @throws when any coordinate is outside 0..1000.
 * @returns the validated box.
 */
export function createBBox(x1: number, y1: number, x2: number, y2: number): BBox {
  if (x1 < 0 || y1 < 0 || x2 < 0 || y2 < 0) {
    throw new Error(`coordinates must be >= 0, got (${x1},${y1},${x2},${y2})`)
  }
  if (x1 > NORM_MAX || y1 > NORM_MAX || x2 > NORM_MAX || y2 > NORM_MAX) {
    throw new Error(`coordinates must be 0..${NORM_MAX}, got (${x1},${y1},${x2},${y2})`)
  }
  return { x1, y1, x2, y2 }
}

/** A detected visual primitive (object / region). */
export interface VisualPrimitive {
  id: string
  type: string
  label: string
  box: BBox
  confidence: number
}

/** Structured image description (the "note" portion). */
export interface ImageNote {
  imageOverview: string
  visibleText: string
  objectsAndLayout: string
  chartsOrData?: string
  userRequest?: string
  userRequestAnswer?: string
  evidence?: string
  uncertainty?: string
}

/** Full analysis result: text note plus optional primitives. */
export interface VisionAnalysis {
  note: ImageNote
  primitives: VisualPrimitive[]
}

/** Parameters for the vision analysis HTTP call. */
export interface VisionAnalysisParams {
  apiKey: string
  baseUrl: string
  model: string
  maxTokens: number
  temperature: number
  timeoutSecs: number
  imageDataUrl: string
  userQuestion?: string
  /** Whether to request bounding-box primitives. Defaults to true. */
  primitives: boolean
  /** Optional abort signal from the caller (e.g. the tool execution signal). */
  signal?: AbortSignal
}

// ── Prompt construction ──────────────────────────────────────────────

const NOTE_JSON_SHAPE = `
{
  "image_overview": "basic description of what the image is",
  "visible_text": ["important OCR or readable text"],
  "objects_and_layout": "important objects, positions, counts, and relationships",
  "charts_or_data": "chart/table/data details if present; otherwise none",
  "user_request": "restate the user request in one short sentence",
  "user_request_answer": "answer the user request using the image when possible",
  "evidence": "visual evidence supporting that answer",
  "uncertainty": "anything unclear, hidden, or guessed"`

/** Prompt that asks only for the text note (no primitives). */
function noteOnlyPrompt(): string {
  return ''
    + 'Analyze this image for another text-only model.\n'
    + 'Return only one valid JSON object. Do not wrap it in Markdown.\n'
    + `Use this exact shape:${NOTE_JSON_SHAPE}\n`
    + '}\n'
    + 'Do not mention that you are a tool or a separate model.'
}

/** Prompt that additionally requests normalised bounding-box primitives. */
export function primitivesAnalysisPrompt(): string {
  return ''
    + 'Analyze this image for another text-only model.\n'
    + 'Return only one valid JSON object. Do not wrap it in Markdown.\n'
    + `Use this exact shape:${NOTE_JSON_SHAPE},\n`
    + '  "visual_primitives": [\n'
    + '    {"id":"v1","type":"box","ref":"short label","bbox_2d":[100,200,500,600],"confidence":0.95}\n'
    + '  ]\n'
    + '}\n'
    + 'IMPORTANT RULES:\n'
    + '- visual_primitives is REQUIRED. You MUST output one entry for EVERY distinguishable object.\n'
    + '- NEVER group multiple people or objects into a single box. Each person gets their own box.\n'
    + '- For UI screenshots: one box per clickable element, text block, image, and distinct region.\n'
    + '- bbox_2d uses [x1,y1,x2,y2] normalised to 0-1000, (0,0) top-left, (1000,1000) bottom-right.\n'
    + '- Each box must tightly enclose ONLY the single detected object.\n'
    + '- Do not mention that you are a tool or a separate model.'
}

function analysisUserMessage(desc: string, question?: string): string {
  let msg = `Analyze this image: ${desc}`
  if (question) {
    msg += `\n\nUser request:\n${question}`
  }
  return msg
}

// ── Response parsing ─────────────────────────────────────────────────

/**
 * Parse the vision model's JSON response into a {@link VisionAnalysis}.
 * Handles `<think>` reasoning blocks, markdown fences, and multiple field-name
 * conventions (ported from bridge.rs).
 * @param raw - the raw text returned by the model.
 * @returns the parsed analysis.
 * @throws when no JSON object can be extracted.
 */
export function parseAnalysisResponse(raw: string): VisionAnalysis {
  // Strip <think>...</think> reasoning blocks emitted by thinking models
  // (MiniMax-M3, DeepSeek-R1, Qwen-thinking, …) before JSON extraction.
  let t = raw.replace(/<think>[\s\S]*?<\/think>\s*/gi, '')
  // Handle an unclosed <think> (truncated/aborted output)
  t = t.replace(/<think>[\s\S]*$/gi, '').trim()
  t = stripMarkdownFences(t)
  // Extract the outermost JSON object in case the model wrapped it in prose
  const firstBrace = t.indexOf('{')
  const lastBrace = t.lastIndexOf('}')
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    t = t.slice(firstBrace, lastBrace + 1)
  }
  let json: unknown
  try {
    json = JSON.parse(t)
  } catch (error) {
    throw new Error(`parse VisionAnalysis: ${error instanceof Error ? error.message : error}`)
  }
  return {
    note: parseNoteFromValue(json),
    primitives: parsePrimitivesFromValue(json),
  }
}

function parseNoteFromValue(json: unknown): ImageNote {
  const root = json as Record<string, unknown>
  // bridge.rs: `let o = json.get("note").unwrap_or(json);`
  const o = (root.note as Record<string, unknown> | undefined) ?? root

  const note: ImageNote = {
    imageOverview: strField(o, ['image_overview', 'description']),
    visibleText: strField(o, ['visible_text', 'ocr_text']),
    objectsAndLayout: strField(o, ['objects_and_layout', 'layout']),
  }
  // Optional fields: assign only when present so exactOptionalPropertyTypes holds.
  setOptional(note, 'chartsOrData', optStrField(o, ['charts_or_data']))
  setOptional(note, 'userRequest', optStrField(o, ['user_request']))
  setOptional(note, 'userRequestAnswer', optStrField(o, ['user_request_answer', 'answer']))
  setOptional(note, 'evidence', optStrField(o, ['evidence']))
  setOptional(note, 'uncertainty', optStrField(o, ['uncertainty']))
  return note
}

/** Assign `value` to `note[key]` only when it is a non-empty string. */
function setOptional<K extends keyof ImageNote>(note: ImageNote, key: K, value: string | undefined): void {
  if (value !== undefined) {
    note[key] = value as ImageNote[K]
  }
}

function parsePrimitivesFromValue(json: unknown): VisualPrimitive[] {
  const root = json as Record<string, unknown>
  const keys = ['visual_primitives', 'visual_anchors', 'anchors', 'primitives']

  let items: unknown[] | undefined
  for (const k of keys) {
    const val = root[k]
    if (Array.isArray(val)) {
      items = val
      break
    }
  }

  if (!items) return []

  return items
    .map((raw, i) => normalizePrimitive(raw, i))
    .filter((p): p is VisualPrimitive => p !== null)
}

function normalizePrimitive(raw: unknown, index: number): VisualPrimitive | null {
  if (typeof raw !== 'object' || raw === null) return null
  const obj = raw as Record<string, unknown>

  const id = typeof obj.id === 'string' && obj.id.length > 0 ? obj.id : `v${index + 1}`
  const type = typeof obj.type === 'string' ? obj.type : 'box'
  const label = typeof obj.ref === 'string' ? obj.ref : typeof obj.label === 'string' ? obj.label : ''

  // bridge.rs BOX_KEYS: &["box", "bbox", "bbox_2d", "box_2d"]
  const boxKeys = ['box', 'bbox', 'bbox_2d', 'box_2d']
  let rawBox: unknown[] | undefined
  for (const k of boxKeys) {
    const v = obj[k]
    if (Array.isArray(v) && v.length === 4) {
      rawBox = v
      break
    }
  }
  if (!rawBox) return null

  const nums = rawBox.map((v) => (typeof v === 'number' ? v : Number(v)))
  if (nums.some((n) => Number.isNaN(n))) return null

  const clamp = (v: number | undefined): number => Math.max(0, Math.min(NORM_MAX, Math.round(v ?? 0)))
  // Clamp to 0..NORM_MAX, then normalise the two corner points so that
  // x1<=x2 and y1<=y2 regardless of the order the model returned them in.
  const ax = clamp(nums[0])
  const ay = clamp(nums[1])
  const bx = clamp(nums[2])
  const by = clamp(nums[3])
  const box: BBox = {
    x1: Math.min(ax, bx),
    y1: Math.min(ay, by),
    x2: Math.max(ax, bx),
    y2: Math.max(ay, by),
  }

  const rawConfidence = typeof obj.confidence === 'number' ? obj.confidence : 0
  const confidence = Math.max(0, Math.min(1, rawConfidence))

  return { id, type, label, box, confidence }
}

function strField(obj: Record<string, unknown>, names: string[]): string {
  for (const n of names) {
    const v = obj[n]
    if (typeof v === 'string') return v
    if (Array.isArray(v)) {
      return v.map((x) => (typeof x === 'string' ? x : String(x))).join('; ')
    }
  }
  return ''
}

function optStrField(obj: Record<string, unknown>, names: string[]): string | undefined {
  for (const n of names) {
    const v = obj[n]
    if (typeof v === 'string' && v.length > 0) return v
  }
  return undefined
}

// ── Image helpers ────────────────────────────────────────────────────

/** MIME types accepted by the vision bridge. */
const MIME_BY_EXT: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
}

/** Detect the MIME type from a file extension. Returns `undefined` for unsupported formats. */
export function mimeTypeForPath(path: string): string | undefined {
  const ext = path.split('.').pop()?.toLowerCase()
  return ext === undefined ? undefined : MIME_BY_EXT[ext]
}

/** Convert image bytes to a base64 data URI. */
export function buildDataUrl(mime: string, bytes: Uint8Array | Buffer): string {
  const base64 = typeof Buffer !== 'undefined'
    ? Buffer.from(bytes).toString('base64')
    : btoa(String.fromCharCode(...bytes))
  return `data:${mime};base64,${base64}`
}

// ── HTTP vision analysis ─────────────────────────────────────────────

/**
 * Run vision analysis against an OpenAI-compatible vision model API.
 *
 * POSTs to `{baseUrl}/chat/completions` with the image as an `image_url`
 * content part. Returns a parsed {@link VisionAnalysis}; on a parse failure it
 * falls back to a note-only analysis carrying the raw model text.
 * @param params - connection facts, the image data URL, and the prompt toggles.
 * @returns the parsed analysis (possibly a note-only fallback).
 * @throws on transport failure, non-2xx, or timeout.
 */
export async function runVisionAnalysis(params: VisionAnalysisParams): Promise<VisionAnalysis> {
  const systemPrompt = params.primitives ? primitivesAnalysisPrompt() : noteOnlyPrompt()
  const userText = `${systemPrompt}\n\n${analysisUserMessage('see attached image', params.userQuestion)}`

  const body: Record<string, unknown> = {
    model: params.model,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: userText },
          { type: 'image_url', image_url: { url: params.imageDataUrl } },
        ],
      },
    ],
  }
  if (params.maxTokens > 0) {
    body.max_tokens = params.maxTokens
  }
  const temp = Math.round(params.temperature * 10) / 10
  if (temp > 0) {
    body.temperature = temp
  }

  const url = `${params.baseUrl.replace(/\/+$/, '')}/chat/completions`

  // Combine the request timeout with the caller's cancellation signal (Node 22
  // supports AbortSignal.any); fall back to the timeout signal alone otherwise.
  const timeoutController = new AbortController()
  const timeout = setTimeout(() => timeoutController.abort(), params.timeoutSecs * 1000)
  const signals: AbortSignal[] = [timeoutController.signal]
  if (params.signal !== undefined) signals.push(params.signal)
  const combined = typeof AbortSignal.any === 'function'
    ? AbortSignal.any(signals)
    : timeoutController.signal

  let responseText: string
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
        'Content-Type': 'application/json',
        'User-Agent': USER_AGENT,
      },
      body: JSON.stringify(body),
      signal: combined,
    })
    responseText = await resp.text()
    if (!resp.ok) {
      throw new Error(`Vision API HTTP ${resp.status}: ${responseText}`)
    }
  } catch (error) {
    const aborted = timeoutController.signal.aborted
      || (params.signal?.aborted ?? false)
      || (error instanceof Error && error.name === 'AbortError')
    if (aborted && !params.signal?.aborted) {
      throw new Error(`Vision request timed out after ${params.timeoutSecs}s`)
    }
    throw error
  } finally {
    clearTimeout(timeout)
  }

  // Extract content from the OpenAI-format response
  let content: string
  try {
    const parsed = JSON.parse(responseText) as { choices?: Array<{ message?: { content?: unknown } }> }
    content = normalizeContent(parsed.choices?.[0]?.message?.content)
  } catch {
    throw new Error(`Failed to parse vision API response: ${responseText.slice(0, 200)}`)
  }

  // Try structured parse; fall back to raw text (matches bridge.rs behavior)
  try {
    return parseAnalysisResponse(content)
  } catch {
    const fallbackNote: ImageNote = {
      imageOverview: content.length > 0
        ? stripMarkdownFences(content)
        : 'Image processed but vision model returned empty.',
      visibleText: '',
      objectsAndLayout: '',
    }
    return { note: fallbackNote, primitives: [] }
  }
}

// ── Context formatting ───────────────────────────────────────────────

/** Format a {@link VisionAnalysis} into structured XML-like text for a downstream model. */
export function formatVisionContext(analysis: VisionAnalysis): string {
  const parts: string[] = []

  parts.push(`<vision-context>\n<image_overview>\n${analysis.note.imageOverview}\n</image_overview>`)

  if (analysis.note.visibleText) {
    parts.push(`<visible_text>\n${analysis.note.visibleText}\n</visible_text>`)
  }
  if (analysis.note.objectsAndLayout) {
    parts.push(`<objects_and_layout>\n${analysis.note.objectsAndLayout}\n</objects_and_layout>`)
  }

  pushOptTag(parts, 'charts_or_data', analysis.note.chartsOrData)
  pushOptTag(parts, 'user_request', analysis.note.userRequest)
  pushOptTag(parts, 'user_request_answer', analysis.note.userRequestAnswer)
  pushOptTag(parts, 'evidence', analysis.note.evidence)

  parts.push('<visual_primitives coord="norm-1000" box_order="xyxy">')

  if (analysis.primitives.length === 0) {
    parts.push('- unavailable | reason: no valid coordinates')
  } else {
    for (const prim of analysis.primitives) {
      parts.push(`- ${prim.id} | type: ${prim.type} | box: [${prim.box.x1},${prim.box.y1},${prim.box.x2},${prim.box.y2}] | ref: ${prim.label} | confidence: ${prim.confidence.toFixed(2)}`)
    }
  }

  parts.push('</visual_primitives>')

  pushOptTag(parts, 'uncertainty', analysis.note.uncertainty)
  parts.push('</vision-context>')

  return parts.join('\n')
}

function pushOptTag(parts: string[], tag: string, val: string | undefined): void {
  if (val && val.length > 0) {
    parts.push(`<${tag}>\n${val}\n</${tag}>`)
  }
}

// ── Helpers ──────────────────────────────────────────────────────────

/**
 * Normalise an OpenAI-format `content` field to a plain string.
 *
 * Some providers return `content` as an array of parts
 * `[{type:"text",text}, ...]` instead of a plain string; this collapses such
 * arrays (and tolerates `undefined`/`null`) into one string.
 */
export function normalizeContent(raw: unknown): string {
  if (typeof raw === 'string') return raw
  if (Array.isArray(raw)) {
    return raw
      .map((p) => (typeof p === 'string' ? p : ((p as { text?: string } | null)?.text ?? '')))
      .join('\n')
  }
  return ''
}

/** Strip ```json ... ``` markdown fences from a string. */
export function stripMarkdownFences(s: string): string {
  const t = s.trim()
  if (t.startsWith('```')) {
    let inner = t.replace(/^```(?:json)?\n?/, '')
    const endIdx = inner.lastIndexOf('```')
    if (endIdx !== -1) {
      inner = inner.slice(0, endIdx).trim()
    }
    return inner
  }
  return t
}
