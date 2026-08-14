# dsh-tool-accurate-vision

[![Awesome DSH Plugin](https://awesome-dsh-plugin.com/badge.svg)](https://awesome-dsh-plugin.com)

Model-facing `accurate_vision` tool for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness): precise spatial reasoning over an image file via an OpenAI-compatible vision model. Ported from [`pi-accurate-vision`](https://github.com/imkingjh999/pi-accurate-vision).

A vision model reads the image and returns a structured note plus **bounding-box primitives normalised to 0–1000**; this tool formats them as a `<vision-context>` block the next model turn reads — giving a text-only agent exact object positions, layout, and OCR without losing spatial fidelity.

English | [中文](README.zh.md)

## Install

```sh
dsh plugin --profile web add dsh-tool-accurate-vision
```

Or from source:

```sh
dsh plugin --profile web add github:your-username/dsh-tool-accurate-vision
```

Set the vision API key (separate from `DEEPSEEK_API_KEY`):

```sh
export VISION_API_KEY=sk-...
```

## How it works

```
image file ──► base64 data URL ──► vision chat/completions ──► JSON note + primitives
                                                                      │
                                                          <vision-context> XML ──► next model turn
```

The pure vision core ([`src/bridge.ts`](src/bridge.ts)) is provider-agnostic: any OpenAI-compatible multimodal `chat/completions` endpoint works. The Cordis host ([`src/index.ts`](src/index.ts)) owns config, credential resolution, and the registered tool.

## Configuration

Override in your profile's `cordis.patch.yml`:

```yaml
- id: tool-accurate-vision
  config:
    model: gpt-4o              # any OpenAI-compatible multimodal model
    baseURL: https://api.openai.com/v1
    apiKeyEnv: VISION_API_KEY  # credential reference
    primitives: true           # request bounding-box primitives
    maxTokens: 8192
    timeoutSecs: 120
    temperature: 0
```

## Origin

Faithful port of `pi-accurate-vision` (which itself extracted DeepSeek-TUI's `crates/tui/src/vision/bridge.rs`). The parsing, prompt, and formatting logic is preserved verbatim; only the host integration targets the Cordis `ctx.tools` registry with schemastery config and the credentials seam.

## License

MIT
