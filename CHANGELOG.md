# Changelog

## 0.1.0 (2026-08-17)

Initial release, ported from `pi-accurate-vision` into the DeepSeek Harness
tool registry.

- `accurate_vision` model-facing tool: structured note + bounding-box
  primitives (normalised 0-1000) via any OpenAI-compatible vision model
- Grounding-hardened prompt: 10x10 grid calibration, per-axis four-extreme
 定位, whole-shape coverage rule
- `annotatedImage`: every call writes a self-contained SVG with all boxes
  drawn on the original image (`annotate` config, default on)
- `bboxEdgeDistance` helper (facing-edge AABB distance) with regression
  fixtures; exported from the standalone `lib/parse.js` entry
- `disableThinking` config (MiniMax `thinking:{type:disabled}`): ~2.5x
  faster and steadier boxes in A/B measurements
- 44 tests across parse/format/image/http suites; audit score 90/100
