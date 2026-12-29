---
kind: project
slug: iris
title: iris
pitch: 浏览器侧边栏里的个人 AI 助手，顺便成为别的 agent 读取登录态页面的中继
status: active
source: baton:iris
added: 2026-10-24
ratings:
  - {at: 2026-10-24, state: using}
tags: [area/agent-infra, browser, extension, agent, relay]
links:
  - {label: Releases, url: "https://github.com/Lightblues/iris/releases", kind: install}
  - {label: Repo, url: "https://github.com/Lightblues/iris", kind: repo}
  - {label: Docs, url: "https://github.com/Lightblues/iris/tree/main/.ea/docs", kind: docs}
relations:
  - {relation: used_by, to: sonar}
  - {relation: similar, to: nexus}
---

## 有意思在哪

- **主业是自己浏览器里的助手。** 侧边栏 agent 能读当前页面（按需拉取正文，而不是整页塞进上下文）、跑技能、写 userscript，对话、技能、脚本和设置由服务端同步。
- **中继是顺带的，而且刻意保持很薄。** 外部 agent（经 sonar 的 `browser_*`）通过 iris 读取用户已登录的页面：一问一答，service worker 里不跑 LLM，不做自主浏览循环。要真正"操作浏览器"，用专门给 agent 的那台浏览器和标准工具（Playwright / CDP），不去加厚中继。
- **页面补丁存成标准 userscript**，并支持 WebMCP 的 AgentScripts：网站把能力暴露给 agent 的方向。

## 可以借用的点

- "一个已有权限的组件顺带承担新职责，但划清边界"：中继复用了 iris 已有的 `tabs`/`scripting` 权限，淘汰了单独的中继扩展，同时明确不做 `debugger`、不做自主循环。
- 按需拉取页面正文，而不是默认注入整页。

## 开放问题

- WebMCP 普及后，"读登录页面"这件事是否该由网站自己暴露的工具来做，而不是抓取页面？
