# 《CircuitGuard》3 分 15 秒官方大片节奏演示脚本（对标第 51 集《我用AI画4层板》）

> **设计思路**：借鉴嘉立创官方第 51 集《我用 AI，在嘉立创 EDA，画了块 4 层板》的高燃快节奏剪辑语言——**前 5 秒反常识强钩子、左 1/3 终端 + 右 2/3 画布联动、顶部阶段进度条 + API 胶囊、关键数字放大特写，以及直接对第 51 集同款 4 层板（`prompt-badge-4layer`）做审图联动的彩蛋收口**——同时 100% 踩满官方评测 4 大硬核要求，并锁定当前核心提交 [`8b3455d`](https://github.com/IUaena-CC/circuitguard-eda/commit/8b3455d)。
>
> **参赛话题（视频简介必含）**：`#嘉立创EDA AI生态热身赛` ｜ `#嘉立创EDA CLI API AI硬件开发工具生态热身赛`  
> **官方评审 4 要素核对**：① 痛点场景与目标；② 真实输入 / 真机操作 / 可核验结果（正常闭环修复）；③ **条件变化或异常冲突边界处理（必演：`Case-05A` 无损回滚 + `Case-05B` 离线防幻觉）**；④ 对照目标完成情况、现有限制与一键复现方法。

---

## 一、画面规范与剪辑视觉组件（可直接复用官方同款设计语言）

1. **统一分屏构图（`1920×1080`）**：
   - **左 `1/3`（终端 / Agent 视图）**：深色背景、字体 `16px+`，跑 `node scripts/demo-walkthrough.mjs` 或单条 `circuitguard` 命令；
   - **右 `2/3`（画布 / 证据视图）**：切换 **嘉立创 EDA 专业版 `v4.1.123` 窗口**、[`docs/reports/usbhub_audit.html`](./reports/usbhub_audit.html) 单文件报告、以及 [GitHub Pages 在线展厅](https://iuaena-cc.github.io/circuitguard-eda/)。
2. **顶部常驻状态条（后期剪辑/字幕软件加一行极简顶栏）**：
   - **6 段进度条**：`① 烧板痛点` → `② 双画布红框` → `③ 保ID闭环修图` → `④ 冲突回滚/防幻觉` → `⑤ 联动官板与11模型` → `⑥ 限制与复现`
   - **浮动 API 胶囊（当前执行动作高亮）**：如 `eda.dmt_EditorControl.generateIndicatorMarkers` / `SCH_Source*` / `PCB_Drc` / `undoLastCommandGroup` / `buildHsgFromEpro2`。
3. **关键数字放大特写（对标官方 `DRC: 8 → 1 → 0` 镜头）**：
   - 特写 1：`VDD_MCU: 4.81V (>3.6V 烧片) → 3.30V (±2%)`、`Unique ID: 100% 保留`
   - 特写 2：`VBUS 线宽: 6mil → 20.6mil`、`ERC: 0 · DRC: 0 · 飞线: 0`
   - 特写 3：`Case-05A 强推 45mil → ROLLBACK_SAFE`、`SHA-256 差异: 0 字节`
   - 特写 4：`官宣同款 4 层板 (295 器件): 196.9ms · 0 误报`

---

## 二、录制前 30 秒准备

```powershell
# 1. 确认环境在线且无残留无头会话 (activeSessions 中仅保留 user 窗口)
node bin/circuitguard.mjs doctor --json

# 2. 启动交互式/自动分段演示脚手架（推荐边讲解边按 Enter 切换下一幕）
node scripts/demo-walkthrough.mjs
```

---

## 三、3:15 逐秒分镜与口播词表

| 时间轴 | 顶部进度高亮 & API 胶囊 | 左右屏画面 / 特写镜头 | 实操命令 / 打开页面 | 口播文案（紧凑干练版，语速适中） |
| --- | --- | --- | --- | --- |
| **`00:00 – 00:10`** | **① 烧板痛点**<br>胶囊：`ERC=0 / DRC=0 ≠ 不烧板` | 全屏黑底大字开场 → 秒切 `Case-01` 红框原理图与烧毁警示数字特写 `4.81V > 3.6V` | [GitHub Pages 展厅](https://iuaena-cc.github.io/circuitguard-eda/) 首屏 Case-01 | “很多 AI 或新手画出来的板子 **ERC=0、DRC=0，但一上电，MCU 就烧了。** 因为常规检查看不懂：`SY8089` 按错参考电压输出 **4.81V** 击穿 **3.3V** 芯片、`12V` 轨贴了 **6.3V** 电容。**CircuitGuard —— 就是立创 EDA 上电前的语义审查与回滚级修图闸门。**” |
| **`00:10 – 00:45`** | **② 双画布红框**<br>胶囊：`generateIndicatorMarkers` + `HSG + 15 Rules` | 左终端输出 `PWR_FB_OVER_VOLTAGE` 与 `CAP_DERATING_VIOLATION`；右屏打开 `Case-01` 双画布截图或 JLCEDA 真机红框高亮 | `node bin/circuitguard.mjs doctor`<br>`node bin/circuitguard.mjs audit examples/01_ldo_dcdc_overvoltage --highlight --html tmp/c01.html` | “CircuitGuard 零依赖直读 `.eprj3` 和 `.epro2` 工程源码，毫秒级构建硬件语义图 HSG，基于 `0Ω`/磁珠/保险丝透传规则与 **68 类芯片手册库** 推导出真实压降，调用官方 `generateIndicatorMarkers` 直接在原理图和 PCB 双画布上**原位红框圈出**故障器件与引脚，还能一键离线导出零外链 HTML 体检报告。” |
| **`00:45 – 01:35`** | **③ 保 ID 闭环修图**<br>胶囊：`SCH_Source*` · `PCB_Drc` · `verify_five_gates` | 左终端跑通 `Case-01` + `Case-02` `--fix`，打出 **`FIXED_VERIFIED`**；右屏切 Case-01/02 修复对比图；弹出放大特写数字卡：`4.81V → 3.30V`、`Unique ID 100% 保留`、`VBUS 6mil → 20.6mil`、`ERC=0/DRC=0/飞线=0` | `node bin/circuitguard.mjs run examples/01_ldo_dcdc_overvoltage --fix --copy-to tmp/fix01`<br>`node bin/circuitguard.mjs run examples/02_typec_i2c_power_track --fix --copy-to tmp/fix02` | “开启 `--fix` 后，它不会粗暴删重画，而是调用异步 `SCH_Source*` API **严格保留 `Unique ID`** 原位替换精密反馈电阻与 `25V` 耐压电容，并在 `Case-02` 自动补齐 Type-C `5.1kΩ` 与 I2C 上拉电阻，把 `VBUS` 的 `PCB_Drc` 线宽写回 `20.6mil` 并局部重布。每次修改都必须闯过 **格式校验、ERC、DRC、飞线、前后网表 Diff** 五重门禁才算通过。” |
| **`01:35 – 02:20`** | **④ 冲突回滚 & 防幻觉（必审核心）**<br>胶囊：`undoLastCommandGroup` · `PART_SPEC_UNKNOWN` | 左终端强迫 `Case-05A` `45mil` 引发 DRC/飞线恶化，屏幕弹出 **`ROLLBACK_SAFE`** 与 `SHA-256 Diff = 0B` 特写；随后连续快切 `Case-05B` 与 `Case-04` 零篡改绿灯 | `node bin/circuitguard.mjs run examples/05a_conflict_rollback --fix --copy-to tmp/rb05a --min-pwr-width 45`<br>`node bin/circuitguard.mjs run examples/05b_unknown_part_offline --audit`<br>`node bin/circuitguard.mjs run examples/04_clean_reference_board --fix` | “如果遇到死胡同怎么办？看 **`Case-05A`**：当我们在极窄通道强行要求 `45mil` 线宽导致布不通，五重门禁瞬间拦截到 DRC 与飞线恶化，立即触发 `undoLastCommandGroup` 与目录快照恢复，返回 **`ROLLBACK_SAFE`**，原工程**逐字节零残余**。遇到断网冷门芯片（`Case-05B`）严格标 `UNKNOWN` 拒绝瞎编；对合格板（`Case-04`）保持 0 误报零修改。” |
| **`02:20 – 02:55`** | **⑤ 联动官方 4 层板 & 11 模型 A1/A2**<br>胶囊：`buildHsgFromEpro2` · `66/66 PASS` · `12 MCP Tools` | **联动高光（15s）**：终端扫出第 51 集官方同款 `prompt-badge-4layer`（`196.9ms · 0 误报`）+ 官方 `Candis-ESP32S31.epro2`（`220.3ms`），右屏点开 `usbhub_audit.html` 演示点击 `Critical (1)` 筛出真实 `USBC1.B5` 缺陷；<br>**生态证明（20s）**：切 [GitHub Pages](https://iuaena-cc.github.io/circuitguard-eda/) 滑动展示 `11 家大模型 66/66 PASS (8b3455d)` 与 Claude Code MCP 实测报告 | `node scripts/audit-real-boards.mjs`<br>浏览 `docs/reports/usbhub_audit.html` & 展厅矩阵 | “AI 帮你从零画完板子后，CircuitGuard 负责最后一遍交叉体检：直接扫描**官方第 51 集同款 295 器件 4 层板**，197 毫秒跑完且智能消歧 SPI 模式零误报；同时支持免解压直读官方 `Candis-ESP32S31.epro2`，并在社区开源板真实抓出 Type-C `CC2` 电阻漏填阻值隐患，导出交互式 HTML 报告。目前同一代码版本 `8b3455d` 下已跑通 **OpenAI、Claude、Gemini、DeepSeek、Qwen、GLM、Kimi、MiniMax、混元、StepFun、Grok 共 11 家 66/66 全绿**，并实测接入 Claude Code 与 Antigravity。” |
| **`02:55 – 03:15`** | **⑥ 限制与一键复现**<br>胶囊：`Apache-2.0 · Zero Runtime Deps` | 左屏列出复现命令与 3 条边界卡片；右屏定格 GitHub 仓库首页 + 在线展厅二维码/链接与合规徽章 `39/39 PASS` | `git clone ... && npm install && npm run preflight && npm run verify-cases` | “最后如实汇报边界：CircuitGuard 聚焦**审图与局部事务级修复**，不替代 SPICE/SI-PI 仿真，也不从零‘许愿画整板’，受桌面版 CLI 锁限制默认串行调度。所有源码、11 家原始 JSON 日志与 6 套基准案例已在 GitHub 全量开源，一行 `preflight` + `verify-cases` 即可完整复现！” |

---

## 四、视频发布标题与简介模板（B站 / 抖音 / 公众号 / OSHWHub 通用）

### 推荐标题
> `【开源防烧板 AI Agent】ERC=0 却一上电烧板？给嘉立创EDA加上跨手册审图、.epro2 体检与回滚级修图闸门（11家大模型66/66实测）`

### 复制即用视频简介正文
```text
用 AI 从零画完 4 层板之后，谁来保证上电不烧板？
CircuitGuard 是面向嘉立创EDA专业版（lceda-pro CLI + .eprj3 / .epro2）的跨手册深度语义审查、双画布高亮定位与事务级自动修复 AI Agent（TypeScript / Node.js 零运行时依赖）。

【本视频演示内容（03:15）】
00:00 痛点开场：为什么 ERC=0 / DRC=0 仍会一上电就烧 MCU？
00:10 双画布定位 + 闭环修复：Case-01/02 红框高亮、保 Unique ID 替料补电阻、PCB_Drc 写回重连与五重门禁
01:35 异常边界（必看）：Case-05A 冲突触发 SHA-256 逐字节无损回滚（ROLLBACK_SAFE）、Case-05B 未知芯片拒幻觉
02:20 联动实战与 11 家模型：直扫第 51 集官方同款 4 层板 & Candis-ESP32S31.epro2、单文件 HTML 报告抓真隐患、11 家厂商 66/66 PASS + Claude Code MCP
02:55 现有限制说明与 30 秒本地复现指南

【开源仓库与在线展厅（锁定提交 8b3455d）】
- GitHub 开源仓库：https://github.com/IUaena-CC/circuitguard-eda
- 在线交互对比展厅：https://iuaena-cc.github.io/circuitguard-eda/
- 单文件 HTML 报告示例：https://iuaena-cc.github.io/circuitguard-eda/reports/usbhub_audit.html
- 本地一键复现：git clone 后执行 `npm install && npm run preflight && npm run verify-cases`

#嘉立创EDA AI生态热身赛 #嘉立创EDA CLI API AI硬件开发工具生态热身赛
```
