---
title: 导出协议（export）
---

各 App 把自己的数据交给别的程序读的唯一方式：HTTP 上的变更流，用游标读取。原文：sonar 仓库 `.ea/docs/export.md`。

```
GET /export/kinds                                   → { app, kinds: [{kind, description}] }
GET /export/changes?since=<cursor>&kinds=&limit=    → { items: [{kind, id, updatedAt, deleted, data}], cursor, more }
```

```mermaid
sequenceDiagram
  participant R as 读者（intake 同步任务）
  participant A as App（iris / forge / nexus）
  R->>A: changes?since=（空 = 从头读）
  A-->>R: items + cursor=1234, more=true
  R->>A: changes?since=1234
  A-->>R: items + cursor=1290, more=false
  Note over R: 按 (kind, id) upsert；deleted=true 时由读者决定怎么处理
```

几条规则，每一条都是为了"读者永远不漏数据"：

| 规则 | 含义 |
|---|---|
| 按写入顺序 | 最老的变更先出来 |
| 游标不透明 | 原样传回 `since`，不解析 |
| 不跳号 | 读过某个游标之后，之前的写入绝不会再冒出来；App 必须按游标顺序提交写入 |
| 变更会重复 | 记录每改一次就再出现一次，带完整的当前 `data` |
| 删除 | `deleted: true`，`data: null` |
| 从服务器导出 | 只从 App 的服务器数据库导出，不从某一台设备 |

为什么值得记：它小到一页就能讲完，却把"多个 App 之间同步"这件事收敛成一个客户端。specbook 自己以后要把条目给别的项目读，也应该实现这个协议。
