# dsh-tool-accurate-vision

[![Awesome DSH Plugin](https://awesome-dsh-plugin.com/badge.svg)](https://awesome-dsh-plugin.com)

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的 `accurate_vision` 工具:通过 OpenAI 兼容视觉模型对图片文件做精确空间推理。从 [`pi-accurate-vision`](https://github.com/imkingjh999/pi-accurate-vision) 移植。

视觉模型读取图片后返回结构化笔记加 **归一化到 0–1000 的包围盒图元**,本工具将其格式化为 `<vision-context>` 块供下一轮模型读取——让纯文本 agent 获得精确的对象位置、布局和 OCR,而不丢失空间保真度。

[English](README.md) | 中文

## 安装

```sh
dsh plugin --profile web add dsh-tool-accurate-vision
```

或从源码安装:

```sh
dsh plugin --profile web add github:你的用户名/dsh-tool-accurate-vision
```

设置视觉 API key(与 `DEEPSEEK_API_KEY` 相互独立):

```sh
export VISION_API_KEY=sk-...
```

## 工作原理

```
图片文件 ──► base64 data URL ──► 视觉 chat/completions ──► JSON 笔记 + 图元
                                                                    │
                                                        <vision-context> XML ──► 下一轮模型
```

纯视觉核心([`src/bridge.ts`](src/bridge.ts))与供应商无关:任何 OpenAI 兼容的多模态 `chat/completions` 端点均可。Cordis 宿主([`src/index.ts`](src/index.ts))负责配置、凭据解析和工具注册。

## 配置

在 profile 的 `cordis.patch.yml` 中覆盖:

```yaml
- id: tool-accurate-vision
  config:
    model: gpt-4o              # 任意 OpenAI 兼容多模态模型
    baseURL: https://api.openai.com/v1
    apiKeyEnv: VISION_API_KEY  # 凭据引用
    primitives: true           # 是否请求包围盒图元
    maxTokens: 8192
    timeoutSecs: 120
    temperature: 0
```

## 起源

忠实移植自 `pi-accurate-vision`(后者又提取自 DeepSeek-TUI 的 `crates/tui/src/vision/bridge.rs`)。解析、提示词和格式化逻辑逐字保留;仅宿主集成迁移到 Cordis `ctx.tools` 注册表,辅以 schemastery 配置和 credentials 缝。

## 许可证

MIT
