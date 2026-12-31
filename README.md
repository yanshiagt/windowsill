# 窗台（Windowsill）

> **看天气 留便条** —— 为 DeepSeek Harness (DSH) 打造的零外部依赖顶部天气天幕、二十四节气、动态标签化提醒与多端同步插件。

[![Version](https://img.shields.io/badge/version-1.1.3-blue.svg)](./CHANGELOG.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](#)

> 包 ID：`@local/dsh-solar-weather`（保留原 ID 与 `~/.dsh/solar-weather/` 数据目录，升级不丢历史数据）

## 效果预览

*(以下截图均使用模拟示例数据渲染，不含任何真实个人数据与账号凭证)*

**1. 顶部天幕条 + 月历快捷浮窗（浅色模式 · 清明）**

![顶部天幕与月历快捷浮窗](./docs/screenshots/top-banner-popover.png)

**2. 事项提醒双栏工作区与动态标签栏**

![事项提醒双栏工作区](./docs/screenshots/reminders-workspace.png)

**3. 天时与天气面板（深色模式 · 大雪）**

![深色模式天时与天气面板](./docs/screenshots/weather-dark.png)

## 核心功能

- **极简嵌入式顶部天幕**：无缝融入窗口标题栏，自动避让 Windows 右上角窗口控制按钮，背景动效实时随今日天气联动；首次安装自动 IP 定位所在城市（离线时平滑回落默认城市），跨零点自动翻日。
- **精准天文二十四节气**：内置 Meeus 太阳视黄经算法，自动计算任意年份（UTC+8）交节时刻，配备 24 枚定制东方微徽章，并以朱砂微标融入月历日期格。
- **中国气象局权威天气 + 关怀提醒**：国内城市优先使用中国气象局（腾讯气象）数据源（自动兜底 Open-Meteo / `wttr.in`），顶栏直呈今明两日天气，单击展开**未来 5 日微缩预报**与一键换城市；降水（含夜间单段降水）提示雨伞，明显降温（`≥ 3°C`）提示保暖外套。
- **金色小铃铛提醒 + 到点提醒闭环**：
  - 紧邻天气右侧平稳轮播（可调 `10s / 15s / 30s / 60s / 关闭`），悬停暂停并支持**顶栏一键 `✓` 打卡**；
  - **到点提醒闭环**：到达设定时间自动脉冲提醒并弹出非阻塞轻浮窗（一键 `✓ 完成`、`推迟 15 分`、`移到明天`），支持系统桌面通知；
  - **逾期未完成保护**：近 7 天内未完成的单次提醒自动归集到琥珀色提醒条，支持一键「全部顺延至今天」；
  - **快捷添加与即时编辑**：直出式迷你月历与双列时分选择器、圆形提交键、点击即开即改自动保存、按钮内二次确认防误删、未完成置顶与已完成折叠。
- **统一平权动态标签体系 + 双栏工作区**：
  - 内置 8 色基础标签（工作 / 生活 / 财务 / 健康 / 学习 / 纪念 / 稍后看 / 其他）；
  - 点击标签栏末尾 **`+ 管理`** 即可自由**新增、内联改名、10 色莫兰迪改色、二次确认安全删除（原提醒自动归入「其他」）与恢复默认**；
  - 快捷添加、`/提醒` 与 AI 对话输入 `#新标签` 均可**随打随建**，并在 CalDAV 同步时保留自定义标签与配色；
  - 支持 5 种提醒规则（特定日 / 每日 / 每周 / 每月 / 每年）与中文自然语言快速识别（附一键「保留原文」防冲突）。
- **开箱即用的 `/提醒` 斜杠命令 + AI 对话管理**：
  - **斜杠命令（零 Token、毫秒级直写）**：输入 `/提醒 明天早上7点发推特 #工作`、`/提醒 每月15号 9:00 还信用卡 #财务`、`/提醒 列表`、`/提醒 完成 关键词`、`/提醒 删除 关键词`（英文别名 `/remind`）；
  - **AI 自然对话管理**：通过 DSH 原生 `tools` 与 `systemPrompt` 注册 `manage_reminders` 工具，在对话中直接说 *「帮我记一下每月 15 号还信用卡」* 即可自动写入并实时刷新顶栏。
- **零服务器多端同步（通用 CalDAV）**：内置 **QQ 邮箱日历、钉钉日历、飞书日历、Apple iCloud 与自定义 CalDAV** 预设，无需自建中转服务器即可多端双向同步（支持离线冲突合并与打卡并集）。

## 安装方式

### 方式一：下载 Release ZIP 本地安装（推荐）

1. 前往本仓库 **Releases** 页面下载 `dsh-Windowsill-1.1.3.zip` 并解压到固定文件夹（如 `D:\dsh-plugins\dsh-Windowsill`）；
2. 打开 DeepSeek Harness → 左侧栏 **插件 → 添加插件 → 安装第三方插件**；
3. 选择或填入解压后的**本地目录路径**，安装后重启 DSH 即可使用。

### 方式二：Git 克隆安装

```powershell
git clone https://github.com/yanshiagt/windowsill.git
```

然后在 DSH 插件页选择该目录安装并重启。

### 方式三：使用 `.tgz` 插件包

可将 Release 中的 `dsh-Windowsill-1.1.3.tgz`（标准 npm 包格式）直接交给 DSH 插件管理器安装。

## 目录结构

```text
.
├── index.js              # 宿主端：节气/天气拉取、提醒与标签 CRUD、HTTP/SSE API、AI 工具与 /提醒 命令
├── client.js             # 客户端：顶部天幕、月历浮窗、标签管理、双栏事项工作区、CalDAV 设置
├── cordis.patch.yml      # DSH 插件默认配置与挂载声明
├── icon.svg              # 插件图标
├── lib/
│   ├── solar-terms.js    # 二十四节气天文算法（UTC+8）
│   ├── weather.js        # 多源天气与出行关怀建议
│   ├── reminders.js      # 提醒规则、自然语言解析与动态标签引擎
│   └── caldav.js         # 零依赖通用 CalDAV / iCalendar 双向同步
├── locale/
│   ├── zh.json           # 中文元数据（窗台 / 看天气 留便条）
│   └── en.json           # 英文元数据（Windowsill / Check the weather, leave a note.）
└── test/
    └── solar-weather.test.mjs
```

## 隐私与数据存储

- 仓库与发行包**不包含任何账号密码或个人数据**；
- 运行后产生的配置、提醒、标签与 CalDAV 凭证仅保存在本机用户目录 `~/.dsh/solar-weather/` 下，不会上传至任何第三方中转服务器；
- 天气定位与查询直连公开气象服务（腾讯气象 / Open-Meteo / `wttr.in`）。

## 开发与测试

要求：Node.js `>= 18`（零外部依赖，无需 `npm install`）。

```powershell
node --test test/*.test.mjs
```

## 许可证

[MIT](./LICENSE)
