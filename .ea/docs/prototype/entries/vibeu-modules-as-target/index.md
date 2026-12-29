---
kind: idea
slug: vibeu-modules-as-target
title: 把 vibeU 的模块契约变成 specbook 的一种构建形式
pitch: Demo 不再只能是静态页：给它一个受限的数据 SDK，就能存东西、能长期用
status: captured
added: 2026-12-29
ratings:
  - {at: 2026-12-29, state: want}
tags: [area/apps, specbook, build-target, sdk]
links: []
relations:
  - {relation: borrows, to: vibeu}
  - {relation: extends, to: specbook}
---

## 为什么

现在 specbook 的 Demo 只能是自包含的静态页，刷新就丢数据，做不了"每天会打开"的东西。vibeU 已经想清楚了一个受限模块该有什么（manifest、卡片、页面、数据、动态），并且设计了沙箱 iframe + 数据 SDK 的方案。

## 核心机制

- 构建形式版本化：`static@1`（现在）→ `module@1`：一个 iframe 页面 + `sdk.kv`（按 Demo 隔离的键值存储，由平台提供）。
- QA 按构建形式的规则检查：`module@1` 额外检查"写入后刷新还在"。

## 验收项

- [ ] 一个 `module@1` 的 Demo 写入数据后刷新页面，数据还在。
- [ ] 两个 Demo 之间读不到对方的数据。
- [ ] 旧的 `static@1` 发版不受影响。

## 开放问题

- SDK 放在 specbook 里，还是等 vibeU 真正实现后两边共用（以后进 jig）？
