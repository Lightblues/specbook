---
kind: external
slug: multica
title: multica
pitch: 把人和 AI agent 放进同一个团队：issue 看板、agent 小分队、自动执行
status: active
source: "quill:notes/inputs/input.md (prev.1)"
added: 2026-08-10
ratings:
  - {at: 2026-07-20, stars: 5, state: want, note: "人和 agent 一个看板，正是想要的", sample: true}
  - {at: 2026-08-10, stars: 4, state: tried, note: "issue + 小分队，但对个人太重；forge 刻意没走这条路"}
tags: [area/agent-infra, agent, task-management, team]
links:
  - {label: Repo, url: "https://github.com/multica-ai/multica", kind: repo}
  - {label: Autopilot docs, url: "https://multica.ai/docs/autopilots", kind: docs}
relations:
  - {relation: similar, to: forge}
  - {relation: similar, to: task-master}
---

## 有意思在哪

- issue 机制（类似 Linear）作为人和 agent 协作的单位。
- `squad`：配置一组 agent 组成小分队协作。
- autopilot：按规则自动执行任务。

## 对照自己的项目

- forge 的 overview 里明确写了"不是团队工具：没有指派、小分队、角色、收件箱（这些正是 multica 显得重的原因）"。multica 是 forge 刻意没走的那条路，留着作为对照。
