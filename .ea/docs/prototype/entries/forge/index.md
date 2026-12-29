---
kind: project
slug: forge
title: forge
pitch: 以 issue 文件为单位把活派给任意机器上的 coding agent，审核后关闭
status: active
source: baton:forge
added: 2026-10-27
ratings:
  - {at: 2026-10-27, state: using}
tags: [area/agent-infra, agent, workflow, issues]
links:
  - {label: Board, url: "https://forge.easonsi.site", kind: board}
  - {label: CLI, url: "https://www.npmjs.com/package/@lightblues/forge", kind: install}
  - {label: Repo, url: "https://github.com/Lightblues/forge", kind: repo}
  - {label: Docs, url: "https://github.com/Lightblues/forge/tree/main/.ea/docs", kind: docs}
relations:
  - {relation: uses, to: paseo}
  - {relation: used_by, to: sonar}
---

## 有意思在哪

- **只做第二层。** 第一层是"人在桌前一轮轮指挥一个 agent"，由 Paseo 提供；第二层是"讨论清楚后整件交出去"，由 forge 提供。每个派出去的 issue 都变成一个普通的 Paseo session，人随时能打开、阅读、回复。
- **issue 是仓库里的文件**（`.ea/issues/<status>/<id>.md`），和代码一起有版本；server 只负责同步和看板。
- **只写能"蒙眼执行"的 issue。** 调试、调研、还没定的设计留在普通对话里，Objective 清楚到能盲做时才写成 issue。
- **用状态代替团队功能。** 没有指派、角色、收件箱：等人审核 = `review`，等人拍板 = `blocked` 并点名，跨项目依赖 = `blocked_by`。

## 可以借用的点

- specbook 的 Idea 成熟后最常见的去处就是变成某个项目的 forge issue（关系 `graduated_to`）。
- "不是什么"清单写进 overview：Not an agent runtime / Not a team tool / Not a memory system，比"是什么"更能防止范围膨胀。

## 开放问题

- 一个 issue 的结果怎么回流成可复用的经验（skill、决策），而不是停在 Outcome 里？
