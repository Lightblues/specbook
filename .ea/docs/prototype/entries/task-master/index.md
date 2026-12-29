---
kind: external
slug: task-master
title: task-master（→ hamster）
pitch: 嵌进 Cursor / Windsurf 等编辑器的 AI 任务管理：先写 PRD，再拆成任务驱动 agent
status: archived
source: "quill:notes/inputs/input.md (26w38)"
added: 2026-09-15
ratings:
  - {at: 2026-07-02, stars: 4, state: using, note: "PRD → 任务的流程很顺，在 Cursor 里天天用", sample: true}
  - {at: 2026-09-15, stars: 4, state: dropped, note: "不再维护，但「从 PRD 拆任务」值得借"}
tags: [area/agent-infra, agent, task-management, workflow]
links:
  - {label: Repo, url: "https://github.com/eyaltoledano/claude-task-master", kind: repo}
  - {label: Workflow, url: "https://tryhamster.com/docs/taskmaster/best-practices/index", kind: docs}
  - {label: Hamster Studio, url: "https://tryhamster.com/product/studio", kind: try}
relations:
  - {relation: similar, to: forge}
---

## 有意思在哪

- 以 PRD 为起点、目标导向地拆任务，再交给 coding agent 执行。
- 后来演化成 hamster studio，可以用 CLI 或 MCP 和它通信。

## 可以借用的点

- "基于任务目标导向的协作 / 开发模式"：forge 的 issue 偏执行，task-master 多了从 PRD 拆任务这一层。
