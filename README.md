# Yinmo · 引码

**从 HTML 原型，走到「可按计划改代码」的本地工程台。**

Yinmo（引码）帮你把「看原型 → 对现状 → 确认需求 → 校验计划」收成一条可重复的流水线。面板跑在本机浏览器里；**不擅自改 Java 业务代码**，编码仍留给人和各自仓库里的 Agent。

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![Node](https://img.shields.io/badge/Node.js-18%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Playwright](https://img.shields.io/badge/Playwright-Chromium-2EAD33?logo=playwright&logoColor=white)](https://playwright.dev/)
[![Panel](https://img.shields.io/badge/Panel-127.0.0.1%3A4731-0A7EA4)](#打开面板)

---

## 它解决什么

| 痛点 | Yinmo 怎么做 |
| --- | --- |
| 原型散落在演示账号 / 情景里 | **10** 用 Playwright 按「只看二期页面」抓正文 |
| 不知道代码里已有什么 | **20** 并行扫 `src/main`，产出代码目录 |
| 需求和现状对不齐 | **30** 写出确认单 + 最终修改执行计划，支持确认回复 |
| 还没确认就动手改代码 | **40** 只做门禁校验，通过前不改 Java |

```text
  原型站点          现有 Java           人 + Cursor
      │                │                    │
      ▼                ▼                    ▼
   ┌─────┐          ┌─────┐             ┌─────┐
   │ 10  │ 并行可与  │ 20  │             │ 30  │ 确认 / 回复
   │读取 │ ──────── │理解 │ ─────────── │复核 │
   └─────┘          └─────┘             └─────┘
                                           │
                                           ▼
                                        ┌─────┐
                                        │ 40  │ 校验计划 → 可编码
                                        └─────┘
```

---

## 快速开始

### 1. 环境（官方只支持 Windows）

面向**个人开发者本机**，约定环境如下；**不考虑 Linux 桌面/服务器作为正式使用环境**。

- **Windows 10/11**（必选）
- [Cursor](https://cursor.com/)（30 自动唤起对话）
- [Node.js](https://nodejs.org/) 18+
- 浏览器打开面板 `http://127.0.0.1:4731/`
- 可选：[Docker Desktop](https://www.docker.com/)（试跑/分发镜像时，在 `deploy/acr.env` 配 `YINMO_DATA_DIR`、`YINMO_JAVA_HOST`，并在 File sharing 授权盘符；完整自动唤起 Cursor 仍以本机 `打开Yinmo.bat` 为准）

### 2. 安装

```bash
cd app/scripts
npm install
npx playwright install chromium
```

国内下载 Chromium 慢时：

```powershell
$env:PLAYWRIGHT_DOWNLOAD_HOST='https://npmmirror.com/mirrors/playwright'
npx playwright install chromium
```

### 3. 配置

复制示例配置（**勿把真实 `配置.json` 提交进 Git**）：

```bash
copy 配置.example.json 配置.json
```

| 字段 | 说明 |
| --- | --- |
| `java项目目录` | 本机 Java 工程绝对路径 |
| `原型地址` | HTML 原型 URL |
| `访问码` | 打开原型的密码；只留在本地配置 |
| `代码规范文件` | 如 `代码规范/Java后端开发规范.md`（相对 Yinmo 根亦可） |

### 4. 打开面板

双击根目录 **`打开Yinmo.bat`**，或：

```bash
node app/scripts/yinmo-server.mjs
```

浏览器打开：**http://127.0.0.1:4731/**

端口默认 `4731`，可用 `YINMO_PORT` 覆盖。Docker 场景下设 `YINMO_HOST=0.0.0.0`。

---

## 目录结构

```text
Yinmo/
├── 打开Yinmo.bat          # Windows 一键开面板
├── 配置.example.json      # 配置模板（提交）
├── 配置.json              # 本地密钥与路径（gitignore）
├── 代码规范/              # 复核时阅读的规范
├── app/                   # 工程本体（英文目录；面板文案仍为中文）
│   ├── panel/             # 本机 Web 面板
│   ├── protocols/         # 原型读取 / 需求复核规则
│   ├── scripts/           # 10–40 与 yinmo-server
│   └── tests/             # 工程测试用例
├── 运行/                  # 各次原型读取原文（gitignore）
└── 项目工作空间/          # 确认单、计划、代码目录（gitignore；内部中文名保留）
```

完整读原型成功后，会把指针写入 Java 项目的：

`doc/ai/原型读取/当前运行.json`

---

## 使用提示

- **初次执行 / 清空重跑**：无成果显示前者，有成果显示后者。
- **清空**（每步右侧）：只删该步成果/状态，不重跑。与「清空重跑」不同。清 **10/20** 且已有 30/40 时会确认并清下游；清 **30** 连带清 40；清 **40** 只清校验态。
- **失败不会自动清盘**：按提示点「清空重跑」或先「清空」再初次执行；清空重跑 **10/20** 且已有 30/40 时同样会确认并清空下游（旧确认单不能再当契约）。
- **确认回复**：只改已有最终修改执行计划，不重读原型。
- **30 与 Cursor**：在 Windows 本机版会自动唤起 Cursor；不要指望 Linux/纯容器环境自动交对话。

只跑 10（命令行）：

```bash
node app/scripts/read-prototype.mjs
```

规则细节见 `app/protocols/`。

---

## Docker（可选，Windows 上分发镜像用）

正式用法仍是本机 `打开Yinmo.bat`。Docker 只方便别人在 **Windows + Docker Desktop** 上少装 Playwright；**不作为 Linux 服务器产品形态**。

镜像与推送说明在本地 `deploy/`（默认 gitignore）。示例：

```bash
docker run --rm -p 4731:4731 --name yinmo <你的镜像地址>
```

打开 http://localhost:4731/ 。要自动唤起 Cursor，请改回本机 Node 面板。

---

## 安全与边界

- 面板默认只监听本机；访问码不会写入运行记录或 Java 仓库。
- **40 通过前不修改业务 Java**；Yinmo 不是自动写码机器人。
- `配置.json`、`运行/`、`项目工作空间/`、`deploy/` 已在 `.gitignore` 中，请勿强行加入版本库。

---

## 许可

[MIT](./LICENSE) © Yinmo contributors
