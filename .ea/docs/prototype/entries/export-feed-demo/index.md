---
kind: idea
slug: export-feed-demo
title: 导出协议演示页
pitch: 两个模拟 App 不断写入，读者用游标拉取；把"为什么不会漏数据"做成能点的东西
status: captured
added: 2026-12-29
ratings:
  - {at: 2026-12-29, state: want}
tags: [area/agent-infra, protocol, demo, visualization]
links: []
relations:
  - {relation: extends, to: sonar}
---

## 为什么

sonar 的导出协议一页就能讲完，但"游标不透明、不跳号、变更会重复"这几条，读文字很难体会它们各自防住了什么。一个能操作的演示能让人（和以后实现协议的 agent）一眼看懂。

## 核心机制

- 左边两个 App：按按钮新增、修改、删除记录，每次写入得到递增的游标。
- 右边一个读者：每次拉取 `limit` 条，显示返回的 `cursor` 和 `more`，本地按 `(kind, id)` upsert。
- "破坏模式"开关：让 App 不按顺序提交（跳号），演示读者因此漏掉了哪条。

## 验收项

- [ ] 新增、修改、删除三种写入都能在读者一侧正确反映（删除显示为已删除，不消失）。
- [ ] `more: true` 时读者自动再拉，直到 `more: false`。
- [ ] 打开"跳号"开关后，界面明确标出读者漏掉的记录；关闭后不再出现。
- [ ] 手机 390px 宽度下两栏改为上下排列，所有按钮可点。

## 陷阱

- 不能只做动画：读者一侧必须真的执行 upsert 逻辑，"漏数据"要由逻辑算出来，不是写死的演示。

## 不做

- 不连真实的 iris / forge 服务。
