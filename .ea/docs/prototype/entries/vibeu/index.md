---
kind: project
slug: vibeu
title: vibeU
pitch: 只给两个人用的手机 App：主屏是一格格共享小模块，以后用一句话生成新模块
status: active
source: baton:vibeu
added: 2026-10-22
ratings:
  - {at: 2026-10-22, state: using}
tags: [area/apps, pwa, couple, modules, vibe-build]
links:
  - {label: App, url: "https://vibeu.easonsi.site", kind: try, private: true}
  - {label: Repo, url: "https://github.com/Lightblues/vibeu", kind: repo}
  - {label: Docs, url: "https://github.com/Lightblues/vibeu/tree/main/.ea/docs", kind: docs}
relations:
  - {relation: similar, to: specbook}
---

## 有意思在哪

- **价值排序写死在 vision 里。** ① 两个人每天都在用的 App；② vibe build 的实验场；③ 练产品品味。AI 只是加分，不能是前提：每个模块不用 AI 也得值得用。
- **模块契约。** 主屏、"最近"动态和以后的聊天生成器把所有模块一视同仁：每个模块有 manifest、卡片、页面、数据、操作、动态、分享。内置模块用真表；以后生成的模块跑在沙箱 iframe 里，数据走共享 `docs` 表和 SDK，不需要服务端代码和数据库迁移。
- **模块之间只通过"动态"和"分享"连接**，没有模块写进另一个模块的数据。
- **小U 有自己的电脑。** 内置助手可以在 AGS 的 microVM 里跑 bash、算数、画图，按小组或私聊各自保留一台。
- **模块的生命周期**：draft → spec（v1 / 以后 / 不做，每个页面的 ASCII 稿）→ confirmed → built → in use（真实用一周后）。

## 可以借用的点

- 模块契约 + 沙箱 SDK 正是 specbook 的 Demo 想要的"受限但能存数据"的构建形式，见 [vibeu-modules-as-target](../vibeu-modules-as-target/index.md)。
- "zero docs for bei"：一个不看文档的真实用户，比任何设计原则都更能逼出好的空状态和命名。

## 开放问题

- 让不写代码的人用一句话生成模块（build room），生成结果怎么验收、怎么撤销？

> App 链接是私有的：里面是两个人的真实数据，agent 接口不返回这个链接。
