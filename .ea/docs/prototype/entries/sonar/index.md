---
kind: project
slug: sonar
title: sonar
pitch: 一个给所有 agent 用的工具服务：一处注册，CLI / MCP / HTTP 三种入口同时可用
status: active
source: baton:sonar
added: 2026-10-23
ratings:
  - {at: 2026-10-23, state: using}
tags: [area/agent-infra, agent-tools, protocol, service]
links:
  - {label: Console, url: "https://sonar.easonsi.site/app", kind: try}
  - {label: CLI, url: "https://www.npmjs.com/package/@lightblues/sonar", kind: install}
  - {label: Repo, url: "https://github.com/Lightblues/sonar", kind: repo}
  - {label: Docs, url: "https://github.com/Lightblues/sonar/tree/main/.ea/docs", kind: docs}
relations:
  - {relation: spun_off, to: intake}
  - {relation: uses, to: iris}
  - {relation: uses, to: forge}
  - {relation: uses, to: nexus}
---

## 有意思在哪

- **一次定义，三种入口。** 一个工具就是一次 `defineTool`：zod 输入同时生成 MCP 的 `inputSchema`、`/call/<name>` 的 HTTP 接口和 CLI 参数。加一个工具，所有 agent（Claude Code、Codex、Hermes、浏览器里的 iris）同时就能用。
- **给模型看的输出也是给人看的。** 每个工具返回同一份 `data`，`render` 决定模型和终端读到的文本；控制台页面显示的就是模型读到的东西，所以"agent 看到了什么"可以直接检查。输出有长度上限（默认 24k 字符），超了就截断并说明。
- **App 之间的数据只走一条协议。** iris、forge、nexus 都用同一个 `/export/changes?since=` 变更流把数据交出来，intake 用同一个客户端读。细节见专题 [export-protocol](export-protocol.md)。
- **依赖单向。** intake 调用 sonar，sonar 从不调用 intake；sonar 只做"取数据的手"，不存用户的资料库。

## 可以借用的点

- 想给某个服务加"agent 能调用的能力"时，先看能不能做成 sonar 的一个 toolkit，而不是再写一个 MCP server。
- 任何"一个 App 要把数据给另一个 App"的需求，用 export 协议，不要点对点同步。
- `needs` 字段：工具声明自己要哪些环境变量，缺了就返回 `unavailable` 而不去调用上游，错误信息里自动遮掉这些值。

## 开放问题

- 工具越来越多（现在十几个 toolkit），agent 怎么在其中选对工具？只靠描述文本够不够？
- 登录态浏览器读取（经 iris）的权限边界画在哪：哪些站点、哪些 agent 可以用。
