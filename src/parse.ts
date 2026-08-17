/**
 * Vision parsing core — shared coordinate types, prompts, response parsing,
 * and text normalisation.
 *
 * Extracted from the `pi-accurate-vision` vision bridge (itself a TypeScript
 * port of DeepSeek-TUI's `crates/tui/src/vision/bridge.rs`): pure,
 * dependency-free functions. The HTTP transport, image helpers, and context
 * formatting live in {@link ./bridge.ts}.
 * @module @deepseek-ai/dsh-tool-accurate-vision/parse
 */

// -- Constants --------------------------------------------------------------

/** Bounding-box coordinates are normalised to `0..NORM_MAX`. */
export const NORM_MAX = 1000

// -- Types ------------------------------------------------------------------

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

/**
 * Minimum edge-to-edge distance between two boxes in the same coordinate space.
 *
 * Per axis the gap pairs the FACING edges — the right edge of the left box
 * with the left edge of the right box — and is 0 when the intervals overlap:
 *
 *   dx = max(a.x1 - b.x2, b.x1 - a.x2, 0)
 *   dy = max(a.y1 - b.y2, b.y1 - a.y2, 0)
 *   dist = hypot(dx, dy)
 *
 * Pairing non-facing edges (e.g. both left edges) is the classic mistake this
 * helper exists to prevent.
 * @param a - first box.
 * @param b - second box.
 * @returns the shortest distance between the box perimeters.
 */
export function bboxEdgeDistance(a: BBox, b: BBox): number {
  const dx = Math.max(a.x1 - b.x2, b.x1 - a.x2, 0)
  const dy = Math.max(a.y1 - b.y2, b.y1 - a.y2, 0)
  return Math.hypot(dx, dy)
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

// -- Prompt construction ----------------------------------------------------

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
export function noteOnlyPrompt(): string {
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
    + '- Each box must tightly enclose ONLY the single detected object.\n'
    + '- Do not mention that you are a tool or a separate model.\n'
    + 'COORDINATE SYSTEM (read carefully):\n'
    + '- bbox_2d is [x1,y1,x2,y2] normalised to 0-1000 per axis: x = round(left_px / width * 1000),\n'
    + '  y = round(top_px / height * 1000). (0,0) is the top-left corner, (1000,1000) the bottom-right.\n'
    + '- Normalisation is PER AXIS: a tall or wide image still spans the full 0-1000 range on both axes.\n'
    + '- NEVER output pixel coordinates; convert to 0-1000 first.\n'
    + 'HOW TO DRAW EACH BOX (do this reasoning step by step first, then write the JSON):\n'
    + '- Imagine a 10x10 grid over the image; cell borders sit at 0,100,200,...,1000 on each axis.\n'
    + '- For every object, locate FOUR extremes independently: the leftmost pixel of the object\n'
    + '  (x1), the rightmost pixel (x2), the topmost pixel (y1), and the bottommost pixel (y2).\n'
    + '  Derive each from the grid lines, not from a guess of the center.\n'
    + '- The box edges must TOUCH those four extremes. Never cut through the object, and never\n'
    + '  include a neighbouring object.\n'
    + '- For diagram nodes (circles, ellipses, rounded boxes with text inside): the box must cover\n'
    + '  the ENTIRE shape, touching the outer border of the circle/ellipse on all four sides —\n'
    + '  boxing only the inner text is WRONG.\n'
    + '- Check each box before outputting: x1 < x2, y1 < y2, the box contains the whole object,\n'
    + '  and it does not overlap a different object more than marginally.'
}

/** Wrap the analysis instruction with the caller's optional question. */
export function analysisUserMessage(desc: string, question?: string): string {
  let msg = `Analyze this image: ${desc}`
  if (question) {
    msg += `\n\nUser request:\n${question}`
  }
  return msg
}

// -- Response parsing -------------------------------------------------------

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
  let label = ''
  if (typeof obj.ref === 'string') label = obj.ref
  else if (typeof obj.label === 'string') label = obj.label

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

// -- Text helpers -----------------------------------------------------------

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
