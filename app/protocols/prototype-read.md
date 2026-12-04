# 原型读取协议

本协议约束 HTML 原型读取。工具是独立的 Yinmo 目录，不放进具体 Java 项目。它替换各项目里「调用蓝湖 MCP、把响应存成 `01_蓝湖原文缓存`」那一步。

契约、风险和 Java 编码仍在 `配置.json` 所写的 Java 项目里。本工具不写业务组 bundle，不写 contract，不改业务 Java，不新增正式 Agent。

## 配置

`配置.json` 至少包含：

- `java项目目录`：Java 项目根目录，必须是已存在的目录
- `原型地址`：该项目的 HTML 原型地址
- `访问码`：打开原型的密码，四位数字

换项目时改这三个字段。访问码只放在 `配置.json`，不得写入运行记录、当前运行指针或 Java 仓库。

一次运行的正文落在：

```text
运行/{Java项目文件夹名}/RD-{yyyyMMdd}_{当日三位递增序号}/
```

文件夹名取 `java项目目录` 的最后一级。不同项目的运行互不覆盖。

## 这一步做什么

用 Playwright 打开 `原型地址`，勾选「只看二期页面」，逐页读取：

- 本页需求说明
- 该页可选的演示账号
- 每个演示账号下、每个评审情景点击之后的手机或后台画面正文

画面正文来自页面文字和无障碍树。截图只可作人工抽查，不能代替正文。

每个评审情景都从「重置全部样例」之后的状态单独点一次，不把多个情景叠在同一次画面上。业务日期保持原型当前值，只记录，不逐日扫描。

## 怎么反复运行

```text
node app/scripts/read-prototype.mjs
```

访问码读取 `配置.json` 的 `访问码`。

每次运行新建一个目录，不覆盖、不合并旧运行。序号按该 Java 项目运行目录下当天已有最大序号加一。

带 `--role`、`--page`、`--max-pages`、`--max-actors`、`--max-scenarios` 的运行是部分运行，`scope=partial`，不能当作完整原文。

## 一次运行的文件

```text
运行/{项目名}/RD-.../00_运行记录.json
运行/{项目名}/RD-.../01_原型原文/页面清单.json
运行/{项目名}/RD-.../01_原型原文/状态索引.json
运行/{项目名}/RD-.../01_原型原文/页面/{角色}/{页面编号}/需求说明.md
运行/{项目名}/RD-.../01_原型原文/页面/{角色}/{页面编号}/情景/{账号}/{情景}.md
```

`00_运行记录.json` 至少包含：`schema_version`、`run_id`、`status`、`scope`、`source`、`java项目目录`、`filter`、`tool`、`started_at`、`finished_at`、`page_count`、`state_count`、`errors`。

`status` 只使用 `running`、`completed`、`failed`。

状态索引的 `path`、页面清单的 `requirement_path` 都相对该次 `RD-...` 目录。每条状态至少包含：`role`、`page_id`、`actor_id`、`action`、`path`、`sha256`、`body_status`、`changed`、`captured_at`。`body_status` 为 `present` 或 `empty`。

需求说明面板没有文字时，`需求说明.md` 写 `原文缺失`，索引记 `requirement_status=missing`。没有抓到不等于该页没有需求说明。

## 可消费条件

只有同时满足下面四条，才是可消费的原型原文：

- 该 Java 项目的 `doc/ai/原型读取/当前运行.json` 存在，且 `status=completed`
- 它的 `run_root` 指向的目录存在，`00_运行记录.json` 的 `scope=full`、`status=completed`、`errors` 为空，且 `java项目目录` 就是这份配置
- `01_原型原文/页面清单.json` 与 `状态索引.json` 存在
- 索引里的每个 `path` 都能在该次 `run_root` 内打开，且文件 sha256 与索引一致

工具目录里的 `运行/{项目名}/当前运行.json` 与 Java 项目里的指针内容相同。部分运行、失败运行，都不得当作原型原文，也不得用来补全另一次运行。

完整运行成功后，脚本才更新这两处指针。失败和部分运行不移动指针。

## 和旧蓝湖证据的关系

Java 项目历史 workspace 里已经落盘的 `.mcp.json`、`.prd.md`、`.raw.json` 仍只服务那些历史运行。新的读取不再生成这些文件，也不再调用蓝湖 MCP。
