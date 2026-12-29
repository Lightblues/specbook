---
kind: external
slug: deepseek-harness
title: deepseek-harness（dsh）
pitch: DeepSeek 的 agent harness：插件生态、SDK 调用、通过 MCP 接入记忆
status: active
source: "quill:notes/inputs/input.md (26w34)"
added: 2026-08-20
ratings:
  - {at: 2026-08-20, stars: 5, state: want, note: "插件生态和论文都扎实，harness 方向最值得跟"}
tags: [area/agent-infra, agent-harness, plugins]
links:
  - {label: Repo, url: "https://github.com/deepseek-ai/deepseek-harness", kind: repo}
  - {label: Python SDK, url: "https://deepseek-harness.github.io/deepseek-harness/en/guide/python-sdk", kind: docs}
  - {label: Paper, url: "https://arxiv.org/abs/2608.25512", kind: docs}
relations:
  - {relation: similar, to: paseo-plugins}
  - {relation: similar, to: harness-hooks}
---

## 有意思在哪

- 背后有一篇论文：A Programming Paradigm for Spatiotemporal Composability（基于 cordis）。
- 插件通过 GitHub topic `dsh-plugin` 发现，生态是去中心化的。
- 可以用 SDK 调用，记忆方案通过 MCP 接入。

## 可以借用的点

- 插件发现靠 GitHub topic，不需要自建插件市场。
