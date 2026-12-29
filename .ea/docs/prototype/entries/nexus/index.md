---
kind: project
slug: nexus
title: nexus
pitch: 只有原生 Mac App 才做得到的事：把专注、时间、前台 App 和内存压力变成人和 agent 都能用的上下文
status: active
source: baton:nexus
added: 2026-10-20
ratings:
  - {at: 2026-10-20, state: using}
tags: [area/apps, macos, native, context]
links:
  - {label: "brew install --cask lightblues/tap/nexus", url: "https://github.com/Lightblues/nexus#install", kind: install}
  - {label: Releases, url: "https://github.com/Lightblues/nexus/releases", kind: install}
  - {label: Repo, url: "https://github.com/Lightblues/nexus", kind: repo}
  - {label: Docs, url: "https://github.com/Lightblues/nexus/tree/main/.ea/docs", kind: docs}
relations:
  - {relation: uses, to: baton}
  - {relation: similar, to: iris}
---

## 有意思在哪

- **定位来自"只有原生才行"。** 菜单栏番茄钟、时间追踪、图床都只是入口；真正的理由是 dispatch source、按进程统计内存、通知、Accessibility、EventKit、Shortcuts 这些网页和 ssh 都拿不到的能力。
- **对 baton 是"可选的额外来源"，不是它的一部分。** baton 照样用 ssh 监控每台 Mac；nexus 只在内存吃紧那一刻把事件写到 `~/.baton/machine-events/`（格式由 baton 定）。两边谁缺了谁都能单独工作。
- **和 iris 是一对。** iris 是浏览器那一侧的传感器，nexus 是 Mac 那一侧的；两者都通过 sonar 的 export 协议把数据交给 intake。
- **不做的事写得很清楚。** 杀进程和清理留给活动监视器和 Mole，菜单栏监控留给 Stats。

## 可以借用的点

- "可选来源 + 由消费方定义格式 + 双方都能独立运行"这一套，适合任何"给中枢补一个本地传感器"的场景。
- 没有 Apple 开发者证书时的自签名分发（brew cask + beta 通道每次 push 自动更新）。

## 开放问题

- 一天的专注和前台 App 记录，怎样变成 agent 真正用得上的上下文（日总结？还是实时查询？）。
