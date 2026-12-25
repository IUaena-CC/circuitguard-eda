# CircuitGuard：面向嘉立创EDA的跨手册深度语义审查、画布定位与事务级自动修复 Agent

> 本地候选版包含扩展 **0.2.5**（可复现打包与旧真机实装仅换行不同，已独立重建 SHA 相同）与全新真实多窗口连续录屏成片（总时长 `04:27`，基于 `ae64a5b` / `89387b4` 全新实录 9 份真机录像精剪、零复用旧画面；静音配底部单行克制中文字幕，无合成旁白/假动画；本轮两宿主只读实测均 `3/3 工具底层协议成功，11 器件、6 网络、1 Critical、0 Warning，原工程与副本哈希一致`），**当前尚未推送，公开发布待用户**。CLI、Sidecar、MCP 与扩展统一为 0.2.5。[最新实录记录](docs/DEMO_RECORDING_025.md) · [成片分镜](docs/DEMO_VIDEO_SCRIPT.md) · [赛道终审与已知限制](docs/FINAL_REVIEW.md) · [独立终审记录](docs/FINAL_JUDGE_ACCEPTANCE.md)

## 从候选 ZIP 开始

[独立验收与问题修复记录](docs/JUDGE_REVIEW.md) · [八个实测案例](docs/reports/cases-d189f59.json)

> 公开 GitHub `main` 仍是旧版；本地候选 `0.2.5`（CLI、Sidecar、MCP、扩展）尚未推送或发布。候选 ZIP 不含 `.git`、`.env`。

1. **解压并离线自检**：先解压 RC 外层包，再解压其中的 `CircuitGuard-<提交号>-source.zip`，进入其中的 `circuitguard-eda` 源码目录（外层根目录所附 Markdown 为快速预览副本，点击文内相对链接与附图请在解压后的 `circuitguard-eda/` 内打开）。需 Node.js `22.18+`（22.x）或 `23.6+`，推荐 24 LTS。依次运行 `npm ci`、`npm run typecheck`、`npm run preflight`（预检已支持 ZIP 并在独立解压目录通过）、`node scripts/check-release-evidence.mjs`（默认核验 `89387b4`；核验录像历史基线 `93d9f89` 加 `--revision 93d9f89`）、`npm run test:offline`。最终回归全量 `199/199`、独立源码 ZIP 离线 `188/188`，零失败、零跳过；Case-03 连续 `3/3`，归档工具专项 `31/31`；当前 `89387b4` 严格校验 8 工程 24 文件 0 错误 19 警告（[`strict-89387b4.json`](docs/reports/strict-89387b4.json)）。
2. **无密钥可演示**：离线审计（Case-01、04、05B）、报告与 `fix --dry-run` 预演。确定性修复与五重门禁需本机嘉立创 EDA 专业版 `4.1.118+` 及其 `lceda-pro` CLI；先运行 `node bin/circuitguard.mjs doctor` 确认。
3. **模型与报价需自备凭据**：`agent`、小窗 AI 对话、模型横向实测和嘉立创开放平台报价需在本地 `.env` 复制 `.env.example` 为 `.env`，按需填入自己的凭据，重新启动 Sidecar 后刷新小窗。模型调用可能产生费用，报价仅查询；密钥不随 ZIP 或 `.eext` 发布。
4. **扩展**：`npm run build:ext` 生成 `circuitguard-eda-assistant-0.2.5.eext` 后导入，见[插件手册](extensions/circuitguard-jlc-ext/README.md)。当前 0.2.5 扩展采用 LF 规范化可复现打包，SHA-256 为 `7815B943BC7DF09AB407C0A7D7DE16DE0274930B27E66358830F312EC556B301`；与旧真机实装包 `8D4722E8D4EE9AADDC068C01775797CA2507EA5226D3B3C17F07494FCF6D28AF` 仅文本换行格式不同，五项归档条目规范化后完全一致且已在独立源码解包环境中独立重建得到相同 SHA-256（见[复现证据](docs/reports/eext-repro-evidence.json)）。
5. **指标口径**：已完成 [M1–M4 独立量化](docs/QUANTITATIVE_VALIDATION.md)（含 [M4 微线段根因与严格全板对照](docs/M4_MICRO_TRACE.md)）、[`89387b4` 最新 12 家 × 7 例多模型同版实测](benchmarks/89387b4/README.md)（原始 12 家调度 `60/84` / 8 家完整；智谱经已配置 TokenHub 整套 `7/7` 替换后选定首轮 `67/84`；Anthropic 定向复测两轮 2/3 → 3/3 后最终 `70/84` / 10 家完整；Gemini 与 Qwen 各 7 项 HTTP 403 计入分母，详见[证据选择记录](benchmarks/89387b4/attempts/selection.json)）与 [A1 历史独立复验](docs/HOST_INTEGRATION_025.md)（2026-12-20，12/12 工具、两宿主闭环）。样本统计、适用边界与原始 JSON 均可复核；历史录像基线 `93d9f89` 及历史 `8a63201`、`0780eaf`、`8b3455d` 各自单独归档不混计。

> **参赛话题**：`#嘉立创EDA AI生态热身赛` ｜ `#嘉立创EDA CLI API AI硬件开发工具生态热身赛`  
> **参赛赛道**：AI Agent 赛道 ｜ **最新 A2 评测源码**：`89387b4` ｜ **多模型实测**：[`89387b4` 12×7 汇总（选定首轮 67/84 · 原始 60/84 · 最终 70/84 · 10 家完整）](benchmarks/89387b4/README.md) ｜ **严格格式校验**：[8 工程 24 源文件 0 错误 19 警告](docs/reports/strict-89387b4.json) ｜ **在线交互展厅**：[GitHub Pages Showcase](https://iuaena-cc.github.io/circuitguard-eda/) ｜ **历史材料（非本版）**：[`93d9f89` 历史录像基线归档](benchmarks/93d9f89/README.md) · [`8a63201` 历史 12×7 归档](benchmarks/8a63201/README.md) · [旧发布包 v0.2.3 (未发新版)](https://github.com/IUaena-CC/circuitguard-eda/releases/tag/v0.2.3) · [B站历史演示视频 (02:18)](https://www.bilibili.com/video/BV1NwCbz2EjN/) · [旧版 8b3455d 矩阵](benchmarks/multi_model_matrix.md) ｜ **实测文档**：[独立终审记录](docs/FINAL_JUDGE_ACCEPTANCE.md) · [安全验证记录](docs/LOCAL_SAFETY_VERIFICATION.md) · [真实开源板体检](docs/REAL_WORLD_SHOWCASE.md) · [A1 独立宿主报告](docs/HOST_INTEGRATION_025.md) · [M1–M4 独立量化](docs/QUANTITATIVE_VALIDATION.md) · [M4 微线段专项](docs/M4_MICRO_TRACE.md) · [A1 历史宿主报告](docs/HOST_INTEGRATION_REPORT.md) · [量化目标验收表](docs/ACCEPTANCE.md) · [API 验证报告](docs/API_VERIFICATION_REPORT.md) · [插件手册](extensions/circuitguard-jlc-ext/README.md) · [SKILL.md](SKILL.md)

[![CI](https://github.com/IUaena-CC/circuitguard-eda/actions/workflows/ci.yml/badge.svg)](https://github.com/IUaena-CC/circuitguard-eda/actions/workflows/ci.yml)
[![JLCEDA Extension Historical](https://img.shields.io/badge/Historical%20Release-v0.2.3%20.eext%20(%E6%9C%AA%E5%8F%91%E6%96%B0%E7%89%88)-64748b)](https://github.com/IUaena-CC/circuitguard-eda/releases/tag/v0.2.3)
[![Bilibili Historical Demo](https://img.shields.io/badge/Bilibili-%E5%8E%86%E5%8F%B2%E6%BC%94%E7%A4%BA%E8%A7%86%E9%A2%91%2002%3A18-fb7299)](https://www.bilibili.com/video/BV1NwCbz2EjN/)
[最新七例模型实测（89387b4）](benchmarks/89387b4/README.md) · [历史录像基线归档（93d9f89）](benchmarks/93d9f89/README.md) · [历史归档（8a63201）](benchmarks/8a63201/README.md) · [历史模型矩阵（8b3455d）](benchmarks/multi_model_matrix.md)
![Protocols](https://img.shields.io/badge/Protocols-OpenAI%20%7C%20Anthropic%20%7C%20Gemini-blue)
[严格校验与安全验证记录](docs/LOCAL_SAFETY_VERIFICATION.md)
![MCP Tools](https://img.shields.io/badge/MCP%20Tools-12%20Deterministic-blueviolet)
![IC Specs](https://img.shields.io/badge/IC%20Library-69%20Verified%20Families-informational)
![Zero Deps](https://img.shields.io/badge/Runtime%20Deps-Zero-success)
![License](https://img.shields.io/badge/License-Apache--2.0-lightgrey)

**当前版本状态与修图边界**
- **修图边界**：默认在小窗隔离副本中试修；只允许写入板、原理图、图页与 PCB 一一对应的单板工程；原始 `Case-01` 必须保留 `100 µF` 的 `C1` 并返回 `MANUAL_REVIEW_REQUIRED` 提示人工复核。
- **独立量化**：M1 241/241 已连接引脚－网络对；M2 46/46 参数检查、8/8 UNKNOWN；M3 10/10 去除完全重复项的高危实例（9 个严格根场景），Case-04 零误报；M4 14/14 VBUS 目标线段与去耦目标定位，最大数值误差 `0.0042 mm`，两板全板 ID 严格一致（Case-02 `87/87`、Case-03 `98/98`，已在 `4.1.123` 实测确认微线段阈值与等价性）。[微线段根因与修复](docs/M4_MICRO_TRACE.md) · [最新严格校验 `strict-89387b4.json`](docs/reports/strict-89387b4.json) · [报告与原始数据](docs/QUANTITATIVE_VALIDATION.md)。
- **A1 多宿主独立复验（2026-12-20 保留）**：本机 Antigravity CLI（Gemini Helium Extra High）和 Codex CLI 均完成审查、预演、隔离试修及独立五门禁复检，原始工程哈希一致；真实 stdio `12/12` 工具调用通过。[宿主报告](docs/HOST_INTEGRATION_025.md)。
- **严格校验与最终测试计数**：五重门禁首关已改用严格 `format validate`（不加 `--lenient`）。8 套基准工程已按样例同层 `ALL.display` 补齐 `DRC` / `PROHIBITEDREGION` / `PARTITION` 与现有空串 `preferenceConfig`，经 `npm run verify:strict` 校验 **8 工程 24 源文件全部通过（0 错误、19 警告）**（最新证据：[`docs/reports/strict-89387b4.json`](docs/reports/strict-89387b4.json)）。最终全量 `199/199`、独立源码 ZIP 离线 `188/188`（零失败、零跳过）；Case-03 连续 `3/3` 五门禁通过，归档工具专项 `31/31`。
- **A2 最新同版实测（`89387b4`）**：0.2.5 含有界原生布线重试引擎 `89387b4` 已完成 12 家 × 7 例实测并入库，严格区分原始首轮与选定首轮（不将 `67/84` 称为原始一次性首轮）：
  - **原始首轮（12 家调度）**：`60/84`、8 家完整 `7/7`（[`scheduler-manifest.json`](benchmarks/89387b4/attempts/scheduler-manifest.json)）；智谱原网关 7 次 HTTP 503（`0/7`，原日志保留于 [`attempts/raw-original/zhipu.json`](benchmarks/89387b4/attempts/raw-original/zhipu.json)），Anthropic 3 例 HTTP 400（`4/7`），Gemini 与 Qwen 各 7 项 HTTP 403 计入分母；
  - **选定首轮**：智谱 `glm-5.4` 经已配置的腾讯云 TokenHub 完整七例重跑 `7/7` 整套替换（同厂商同引擎、无跨路由拼接，见 [`attempts/zhipu-tokenhub.json`](benchmarks/89387b4/attempts/zhipu-tokenhub.json) 与 [`first/zhipu.json`](benchmarks/89387b4/first/zhipu.json)），选定首轮 `67/84`；
  - **定向复测与最终累计**：Anthropic 针对首轮失败的 3 例（`Case-03`、`Case-05A`、`Case-05B`）第 1 轮定向复测 `2/3`（[`attempts/raw-retest/anthropic-1.json`](benchmarks/89387b4/attempts/raw-retest/anthropic-1.json)）、第 2 轮三例整体 `3/3`（[`retest/anthropic.json`](benchmarks/89387b4/retest/anthropic.json)），累计 `7/7`；最终累计 **`70/84`、10 家完整 `7/7`**，Gemini 和 Qwen 各 7 项 HTTP 403 计入分母。[逐厂商日志、实测型号和复现步骤](benchmarks/89387b4/README.md) · [证据选择记录](benchmarks/89387b4/attempts/selection.json)；历史录像基线 [`93d9f89`](benchmarks/93d9f89/README.md) 与更早 [`8a63201`](benchmarks/8a63201/README.md) 单独归档不混计。
- **最新真机实录与历史材料区分**：当前参赛实录（总时长 `04:27`，实测 `266.700 s` / `5334` 帧 / `38` 条单行底部中文字幕，静音无合成旁白/假动画，零复用旧画面）基于 **`ae64a5b` / `89387b4` 全新 9 份真实原始录像** 19 段精剪而成：① `00:00` 嘉立创 EDA 专业版 `4.1.123` Case-01 `0.2.5` 小窗实录（保留 `70.20s`，前 `37.45s` 小窗路径框深色遮罩，移除末尾 `9.10s` 重复 PCB 尾帧：`quick_audit_highlight`、2 项 Critical、双画布 5+5 标记与新导出双 PNG/HTML/JSON/MD）；② `01:10` 无弹窗单文件 HTML 报告（`8.00s`）；③ `01:18` **Case-03 隔离副本真实五门禁修复与有界补布证明**（`33.50s`，省略 `36s` 与 `8s` 等待：直读 `src/fixer/auto-fixer.ts:L1046–L1140` + 实跑 `4/4` 离线回归 + Case-03 实机 `52.52s` `FIXED_VERIFIED`、Critical `3→0`、飞线 `0`、C3 移至 `~2.17 mm`、越界 `0`、原样例未变，原版日志无轮次字段不宣称本轮触发重试）及 `01:52` Case-03 真实前后 PCB/原理图对比（`24.00s`）；④ `02:16` M4 双板原生复验（`Case-02` 87/87、`Case-03` 98/98，最大误差 `0.0042 mm`）及 Case-05A 45 mil 冲突回滚（`ROLLBACK_SAFE`，1 条 DRC 违例 + 2 条飞线，逐字节恢复、Pin-Net 差异 `0`）；⑤ `02:47` Codex CLI 与 `03:17` Antigravity CLI（Gemini Neon High）隔离 Case-01B 只读三工具 MCP 实测（均 `3/3` 底层协议成功，11 器件、6 网络、1 Critical、0 Warning、预演 1 项，原样与副本哈希一致——两宿主本轮均为纯只读实测，不得称为新五门禁闭环，完整五门禁闭环仍为 2026-12-20 A1 归档）；⑥ `03:49` 终端连续实跑 `show-evidence.ps1` 核验 `89387b4`（原 `60/84` → 智谱 TokenHub 替换后选定 `67/84` → Anthropic 复测后最终 `70/84`、10 家 7/7、Gemini/Qwen 两家 403 计入分母）与 M1–M5、2026-12-20 A1 及 `ae64a5b` 最终回归 `199/199`（独立 ZIP 离线 `188/188`）（见[最新实录记录](docs/DEMO_RECORDING_025.md)与[视频简介](docs/VIDEO_DESCRIPTION.txt)）。最终交付仅保留本次 `04:27` 实际成片；此前 `93d9f89` 的 `03:42` 实录、`03:05` 合成旁白演示视频、B 站 `02:18` 演示视频（`BV1NwCbz2EjN`）、`v0.2.3` `.eext` 发布包、`8b3455d` 的 `66/66` 日志、`8a63201` 与 `93d9f89` 归档均各自独立保留，**不与最新 `89387b4` 混计，且当前尚未推送或发布新版安装包与新视频**。详情见[安全验证记录](docs/LOCAL_SAFETY_VERIFICATION.md)。

**`ERC = 0`、`DRC = 0` ≠ 上电不烧板。**  
常规 EDA 检查只校验语法连通与线距规则，查不出“DC-DC 反馈按 `0.8V` 错算导致 `4.81V` 击穿 `3.3V` MCU”、“`12V` 电源端误贴 `6.3V` 电容”、“`5V→3.3V` 非耐压 IO 直连”、“Type-C CC 标 `NC`”、“去耦电容甩在 `26mm` 外”等致命硬件隐患。

**CircuitGuard** 深度接入 **嘉立创 EDA 专业版 CLI（`lceda-pro`）**、**`.eprj3` 解压工程** 与 **`.epro2` / `.epru` 官方单文件压缩工程**，在 **15 条确定性电气/版图求解器** 与 **69 类芯片电气规则库**之上，完成：
- **真定位**：在原理图（`0.01inch`）与 PCB（`mil`）双画布上调用 `generateIndicatorMarkers` 原位标出缺陷器件与走线，并导出高清图审与 **零外链单文件交互式 HTML 报告（`--html`）**；
- **真语义**：支持 **`0Ω`/低阻跳线、磁珠（`FB`）、电子保险丝（`Fuse/eFuse`）与 `P-MOS` 跨节点电源轨透传**，以及 **SPI/I2C 复用引脚消歧** 与 **Type-C DRP（如 `FUSB303`）识别**；
- **真修图**：以 **保 `Unique ID` 原位替料**、精准正交补电阻连线及 **`PCB_Drc` 线宽规则写回 + 自动重连** 闭环修复；
- **真兜底**：强制执行 **五重门禁**（严格 `format validate` + `SCH ERC` + `PCB DRC` + `Ratlines` + `原理图引脚与 PCB 焊盘比对`），遇冲突自动触发 **SHA-256 字节级无损回滚**。

---

## 一、真机实拍效果：画布高亮定位 → 事务级自动修复闭环

> 以下对比图均由本机 `lceda-pro 4.1.123.e61f456f` 通过 [`scripts/generate-showcase-assets.mjs`](scripts/generate-showcase-assets.mjs) 实机渲染导出（可在 [GitHub Pages 在线展厅](https://iuaena-cc.github.io/circuitguard-eda/) 交互切换查看高清大图）。

### 1. Case-01 反馈电压过高，输入电容耐压不足

在原始样例中，C1 是 100 µF、6.3 V、1206，接在 12 V 网络上。当前候选库没有满足原容量、封装和耐压条件的器件，整笔修复返回 `MANUAL_REVIEW_REQUIRED`，CLI 退出码为 `2`。两个严重问题均保留，禁止将此板视为已修好。

- Case-01B 是独立的反馈电阻测试。它的 C1 起始值为 4.7 µF，测试只调整分压电阻，要求所有走线和过孔维持原状。
- Case-01C 检查电容容量与封装匹配、符号尺寸不同的情况。EDA 拒绝换料时必须恢复原文件。

M5 在 `b894c1d` 上重新导出原理图和 PCB。两个问题涉及 C1、U2、R1、R2、U3，双画布各有五处圆形标记。[查看真机验收及标记清除对照](docs/M5_VERIFICATION.md) · [PCB 原图](docs/assets/case01_before_pcb.png)

![Case-01 原理图五处高亮](docs/assets/case01_before_sch.png)

### 2. Case-02：Type-C 缺 CC 下拉 + I2C 缺上拉 + `1.5A VBUS` 仅 `6mil` 细线
- **自动修复**：自动解除 Type-C `CC1/CC2` NC 标记并补全 `2×5.1kΩ` + `2×4.7kΩ` 立创基础库电阻连线，保留 VBUS 所属的单网络类并写回 `≥20.6mil` 线宽规则并触发局部重连（`0` 飞线、`0` DRC）。

| Before：原理图与 PCB 缺陷定位（`3 Critical`） | After：补电阻连线 + 规则加粗重布（`FIXED_VERIFIED`） |
| :---: | :---: |
| ![Case-02 Before Schematic](docs/assets/case02_before_sch.png) | ![Case-02 After Schematic](docs/assets/case02_after_sch.png) |
| ![Case-02 Before PCB](docs/assets/case02_before_pcb.png) | ![Case-02 After PCB](docs/assets/case02_after_pcb.png) |

### 3. Case-03：`5V→3.3V` IO 过压 + PMOS 源漏反接 + `C3` 去耦电容超距 `26mm`
- **自动修复**：插入 `10kΩ/20kΩ` 电阻分压保护并调换 `Q1` S/D 极性，在 PCB 上将超距去耦电容 `C3` 自动移至距 `U3.4` 焊盘 `≤4.0mm` 无碰撞坐标并局部重布线。

| Before：PCB 去耦超距标记定位（`>25mm`） | After：移近至 `≤4mm` 并局部重布（`0 DRC / 0 Ratlines`） |
| :---: | :---: |
| ![Case-03 Before PCB](docs/assets/case03_before_pcb.png) | ![Case-03 After PCB](docs/assets/case03_after_pcb.png) |

---

## 二、嘉立创 EDA 专业版内嵌 AI 悬浮小窗（本地候选版 `v0.2.5`）

> 直接在嘉立创 EDA 专业版（`V4.1.118+`）画布旁开启非模态悬浮小窗：点击缺陷条目即飞镜定位原理图/PCB 并绘制圆形标记（颜色由画布决定），同步集成 **8 项 PCB 几何工艺评分**、**内置 AI 对话**、**一键五重门禁（含首关严格格式校验、覆铜重建与严格 DRC）事务修图** 与 **嘉立创开放平台实时打样估价**。
> **实机核验与构建说明**：嘉立创 EDA 专业版 `4.1.123` 实机已核验 `0.2.5` 安装、体检、报价与双画布圆形定位；升级后若小窗卡在 `检测中`，存好工程并重新打开工程窗口可恢复。2026-12-25 在 `CircuitGuard-6fae197-RC.zip` 覆盖安装 `0.2.5` 后完成冷启动小窗在线补验（`Case-01` 隔离副本，Sidecar 运行 `6fae197` 源码；DeepSeek `deepseek-chat` 只读审计对话 3 轮完成 4 项工具调用并返回 `ByteIdentical=true`；嘉立创开放平台 5 片 2 层约 `5.33 × 3.05 cm` 绿油与白油对照均返回 PCB 预估 ¥22.00、单板 BOM ¥11.76、5 片批量 BOM ¥58.81，`C20504437` 缺料且未复现白油计价错误；4 个工程文件 SHA-256 不变，小窗与开放平台专项回归 `26/26` 通过；金额与库存为实测当时返回值，在线对话与报价需自备凭据，仅查询未下单），详见[在线补验记录](docs/STABILITY_025.md#6fae197-封版覆盖安装后的在线补验)。[GitHub Release `v0.2.3` (`circuitguard-eda-assistant-0.2.3.eext`)](https://github.com/IUaena-CC/circuitguard-eda/releases/tag/v0.2.3) 为历史发布包，**当前尚未发布新版 `.eext`**；如需体验本地候选版 `0.2.5`，请执行 `npm run build:ext` 打包。核验记录见 [`docs/STABILITY_025.md`](docs/STABILITY_025.md)，详细说明见 [extensions/circuitguard-jlc-ext/README.md](extensions/circuitguard-jlc-ext/README.md)。

<table>
  <tr>
    <th width="33%" align="center">缺陷体检 + PCB 几何工艺评分</th>
    <th width="33%" align="center">嘉立创开放平台实时报价 &amp; 缺料预警</th>
    <th width="33%" align="center">五重门禁 &amp; SHA-256 快照</th>
  </tr>
  <tr>
    <td width="33%" align="center"><img src="docs/assets/v025/audit.png" alt="CircuitGuard v0.2.5 Floating Panel Audit &amp; PCB Craft Score" width="100%" /></td>
    <td width="33%" align="center"><img src="docs/assets/v025/quote.png" alt="CircuitGuard v0.2.5 Floating Panel Live JLC Quote &amp; SMT Stock" width="100%" /></td>
    <td width="33%" align="center"><img src="docs/assets/v025/gates.png" alt="CircuitGuard v0.2.5 Floating Panel 5-Gate &amp; Snapshot" width="100%" /></td>
  </tr>
</table>

[原理图定位](docs/assets/v025/sch.png) · [PCB 定位](docs/assets/v025/pcb.png) · [DeepSeek 工具调用](docs/assets/v025/deep.png) · [完整实测与智谱 ERC 修复](docs/STABILITY_025.md)

### 3 步接入嘉立创 EDA 专业版

1. **启动本机 Sidecar 后端**：双击仓库根目录 [`start-circuitguard-sidecar.cmd`](start-circuitguard-sidecar.cmd)（或终端运行 `npm run serve`），默认监听 `http://127.0.0.1:18432`（支持浏览器打开 `http://127.0.0.1:18432/preview` 独立预览）。
2. **导入 `.eext` 扩展**：先使用本地封版包或运行 `npm run build:ext` 生成新版扩展。在嘉立创 EDA 专业版 `4.1.123` 点击 **高级 → 扩展管理器 → 导入**，选择 `circuitguard-eda-assistant-0.2.5.eext`。
3. **授权并呼出小窗**：在扩展管理器进入 **已安装 → CircuitGuard AI 防烧板助手 → 配置 → 允许外部交互**，打开工程并打开任意原理图或 PCB 图页后，点击顶部菜单 **CircuitGuard → 打开 AI 防烧板助手小窗** 即可使用。

### 小窗与引擎新增工程闭环能力

- **原理图 / PCB 双画布飞镜定位 + PCB 工艺评分（8 项规则）**：点击审计条目自动调用 `openDocument` + `doCrossProbeSelect` + `generateIndicatorMarkers` + `zoomToRegion` 居中定位；新增 [`src/auditor/pcb-craft.ts`](src/auditor/pcb-craft.ts) 量化检查 `<0.5mm` 碎线、`>3mm` 长斜线、非45°/90°/锐角、穿阻容中心、`T` 型分叉、悬空死端、换层回流地孔 `>1mm` 与普通 SMD 盘中孔。
- **AI 对话 + 一键事务修图 + Gate 3 覆铜重建**：通过非阻塞 Sidecar 子进程（[`src/server/job-worker.ts`](src/server/job-worker.ts)）实时推送五重门禁进度，在 `PCB_Drc` 前自动容错执行 `eda.pcb_PrimitivePour.rebuildAllCopperRegions()`；复用 GUI 窗口时先保存磁盘再建快照，失败触发 SHA-256 字节级回滚且**绝不关闭用户窗口**。
- **嘉立创开放平台（`open.jlc.com`）实时核验 + Gerber 一致性闸门 + PDF 手册直读**：本地 `.env` 配置开放平台密钥后实时查询 PCB 实付总价与 SMT 缺料；新增 [`gerber-gate.ts`](src/auditor/gerber-gate.ts) 校验 Gerber 图层/板框尺寸/PTH 钻孔总数，以及 [`pdf-reader.ts`](src/specs/pdf-reader.ts) 零依赖直读芯片 PDF 手册电气极限与带页码 Layout Guidelines（无布局章严格返回 `blocked` 防编造）。

---

## 三、安装 Skill 与复制即用实战提示词

### 1. 一键安装渐进式 Skill（`SKILL.md` + 5 大按需领域模块）

> 评审本地候选 ZIP 时，公开 GitHub `main` 尚未同步 `0.2.5` 新版；如需测试候选版 Skill，请直接从已解压 `circuitguard-eda/` 目录复制 `SKILL.md` 与 `references/` 到目标宿主的 `skills/circuitguard/` 目录。公开同步后可使用下方一键安装命令：

```bash
# 方式 A：npx skills 跨宿主一键安装（Claude Code / Codex / Cursor / Windsurf / Trae）
npx skills add IUaena-CC/circuitguard-eda
```

```powershell
# 方式 B：Windows PowerShell 一键安装（默认装入 Claude Code；设 $env:CIRCUITGUARD_SKILL_TARGET='codex'|'local' 切换宿主）
irm https://raw.githubusercontent.com/IUaena-CC/circuitguard-eda/main/scripts/install-skill.ps1 | iex
```

```bash
# 方式 C：macOS / Linux 一键安装（设 CIRCUITGUARD_SKILL_TARGET=codex|local 切换宿主）
curl -fsSL https://raw.githubusercontent.com/IUaena-CC/circuitguard-eda/main/scripts/install-skill.sh | bash
```

<details>
<summary>展开渐进式 SKILL.md 按需加载路由表（省上下文 Token · 零规则遗漏）</summary>

| 模块路径 | 适用硬件场景与触发时机 |
|---|---|
| [`SKILL.md`](SKILL.md) | 主入口核心：Phase 回执纪律、只读审板 P0/P1/P2 分级、12 工具速查与防幻觉铁律 |
| [`references/power_and_stackup.md`](references/power_and_stackup.md) | DC-DC/LDO 分压、电容降额、0Ω/磁珠/保险丝透传、4/6 层分地与载流 |
| [`references/interfaces_and_esd.md`](references/interfaces_and_esd.md) | USB Type-C CC 5.1kΩ、I2C/SPI 消歧、5V↔3.3V 跨域 IO、P-MOS 极性与 ESD 顺序 |
| [`references/pcb_craft_and_jlc_dfm.md`](references/pcb_craft_and_jlc_dfm.md) | 8 项 PCB 几何工艺判据与**嘉立创经济工艺免加价基线对照表** |
| [`references/high_speed_rf_analog.md`](references/high_speed_rf_analog.md) | 高速差分防跨分割、射频天线全层净空、24-bit ADC 与 `Via→Cap→Pin` |
| [`references/cli_and_extension_ops.md`](references/cli_and_extension_ops.md) | `cli`/`pdf`/`gerber-check` 流水线、覆铜重建与悬浮小窗安全复用约定 |

</details>

### 2. 复制即用 AI 实战提示词

- **只读审板模式（严禁直接改图，出 P0/P1/P2 三级整改表）**：
  ```text
  请加载 CircuitGuard SKILL.md 进入只读审板模式：对目标工程运行 run_electrical_audit(includePcbCraftFindings=true)，按需查阅 references/ 中的电源/接口/嘉立创工艺模块；严禁修改工程文件，输出含位号、网络、坐标与数学证据的 P0/P1/P2 三级整改清单，未贴出工具实测计数前禁止宣称通过。
  ```
- **防烧板自动体检 + 事务修图模式（副本安全试修 + 五重门禁）**：
  ```text
  请加载 CircuitGuard SKILL.md，先执行 audit 报告 Critical/Warning 与 PCB 工艺评分；经我确认后，优先复制到隔离副本执行 apply_atomic_autofix，必须运行五重门禁（含覆铜重建与严格 DRC），贴出 FIXED_VERIFIED 或 ROLLBACK_SAFE 的 SHA-256 与门禁实测 JSON。
  ```

---

## 四、快速复现

> **环境要求**：Node.js `22.18+（22.x）或 23.6+，推荐 24 LTS`（零第三方运行时依赖）；如需跑画布高亮与自动修复真机闭环，需安装嘉立创 EDA 专业版桌面客户端 **`v4.1.118+`**（已验证于 `lceda-pro 4.1.123.e61f456f`）。

```bash
# 1. 在本次候选源码 ZIP 解压后的 circuitguard-eda 目录逐行运行（纯离线，兼容 PowerShell 5.1 / cmd / bash）
npm ci
npm run typecheck
npm run preflight
node scripts/check-release-evidence.mjs
npm run test:offline

# 无需 EDA 或模型密钥。依次检查两个严重风险、零严重风险、未知器件提示与 Case-01 人工复核预演
node bin/circuitguard.mjs audit examples/01_ldo_dcdc_overvoltage --json
node bin/circuitguard.mjs audit examples/04_clean_reference_board --json
node bin/circuitguard.mjs audit examples/05b_unknown_part_offline --json
node bin/circuitguard.mjs fix examples/01_ldo_dcdc_overvoltage --dry-run

# 2. 对 Case-01 执行语义审计、双画布高亮并导出报告（需要 EDA）
node bin/circuitguard.mjs audit examples/01_ldo_dcdc_overvoltage --highlight --export-report tmp/r01

# 3. 严格格式校验全部 8 套基准工程 24 个源文件（需要本机 lceda-pro）
npm run verify:strict

# 4. 一键隔离复现 Case-01 ~ Case-05B 全部 8 套标准工程（自动修复 + 零误报 + 冲突字节级回滚）
npm run verify-cases
```

---

## 五、多模型横向实测与历史存档

### 1. 0.2.5 最新实测 `89387b4` · 12 家厂商 × 7 个场景

0.2.5 含有界原生布线重试引擎 `89387b4` 完成 12 家 × 7 例同版实测，严格区分**原始首轮**、**选定首轮**与**定向复测后累计**（不将 `67/84` 称为原始一次性首轮）：
- **原始 12 家调度（原始首轮）**：全部 12 家完成（[`scheduler-manifest.json`](benchmarks/89387b4/attempts/scheduler-manifest.json)），通过 `60/84`、**8 家完整 `7/7`**（DeepSeek、Tencent Hunyuan、Moonshot Kimi、MiniMax、OpenAI、StepFun、xAI Grok、小米 MiMo）；智谱 `glm-5.4` 原网关 7 例全部 HTTP 503（`0/7`，原失败日志 [`attempts/raw-original/zhipu.json`](benchmarks/89387b4/attempts/raw-original/zhipu.json)）；Anthropic 首轮 `4/7`（`Case-03`、`Case-05A`、`Case-05B` 出现 3 例 HTTP 400）；Gemini 和 Qwen 各 7 项 HTTP 403 均计入分母。
- **选定首轮（整套换路由复跑）**：智谱 `glm-5.4` 经已配置的腾讯云 TokenHub 路由完整重跑七例 `7/7`，整套替换同厂商同引擎结果（无跨路由拼接，保留原失败日志、[`attempts/zhipu-original.json`](benchmarks/89387b4/attempts/zhipu-original.json)、[`attempts/zhipu-tokenhub.json`](benchmarks/89387b4/attempts/zhipu-tokenhub.json) 与 [`first/zhipu.json`](benchmarks/89387b4/first/zhipu.json)），选定首轮 `67/84`。
- **Anthropic 定向复测与最终累计**：对 Anthropic 首轮失败的 3 例执行定向复测，第 1 轮 `2/3`（[`attempts/raw-retest/anthropic-1.json`](benchmarks/89387b4/attempts/raw-retest/anthropic-1.json)），第 2 轮三例整体 `3/3`（[`attempts/raw-retest/anthropic-2.json`](benchmarks/89387b4/attempts/raw-retest/anthropic-2.json) 与最终选定复测 [`retest/anthropic.json`](benchmarks/89387b4/retest/anthropic.json)），累计 `7/7`。最终累计 **`70/84`、10 家完整 `7/7`**，Gemini 和 Qwen 各 7 项 HTTP 403 计入分母。

通过厂商包括 Anthropic、DeepSeek、Tencent Hunyuan、Moonshot Kimi、MiniMax、OpenAI、StepFun、xAI Grok、小米 MiMo、Zhipu GLM。其中 DeepSeek 请求 `deepseek-chat`、实际返回 `deepseek-flash`（`Case-03` 有一次 `apply_atomic_autofix` 工具异常同轮重试恢复）；Kimi `Case-02`、MiniMax `Case-01B` 各有一次 `apply_atomic_autofix` 工具异常同轮重试恢复；Anthropic 返回 `anthropic/claude-sonnet-5-5` / `claude-sonnet-5-5`。`Case-01C` 仅用于本地回滚验收。

| 阶段 | 通过场景 | 完整通过厂商 | 证据 |
| --- | ---: | ---: | --- |
| 原始首轮（`89387b4`，12 家原始一次调度） | 60/84 | 8/12 | [原始调度清单](benchmarks/89387b4/attempts/scheduler-manifest.json) · [智谱原 503 日志](benchmarks/89387b4/attempts/raw-original/zhipu.json) |
| 选定首轮（智谱经已配置 TokenHub 整套 7/7 替换） | 67/84 | 9/12 | [12 份选定首轮日志](benchmarks/89387b4/first/) · [TokenHub 重跑调度](benchmarks/89387b4/attempts/zhipu-tokenhub.json) |
| 定向复测后最终累计（Anthropic 第 1 轮 2/3、第 2 轮 3/3） | 70/84 | 10/12 | [Anthropic 最终复测](benchmarks/89387b4/retest/anthropic.json) · [证据选择记录](benchmarks/89387b4/attempts/selection.json) |

运行 `node scripts/check-release-evidence.mjs` 可离线核验最新 `89387b4` 归档（`firstPass=67`、`passed=70/84`、`complete=10`）。运行 `node scripts/bench-release.mjs` 可预览 12 条复现命令。加 `--run` 才会请求模型并可能计费。[逐厂商日志、实测型号和复现步骤](benchmarks/89387b4/README.md)。

历史录像基线 [93d9f89 归档](benchmarks/93d9f89/README.md) 以及更早的 [8a63201 归档](benchmarks/8a63201/README.md)、[b894c1d 归档](benchmarks/b894c1d/README.md) 与 [0780eaf 归档](benchmarks/0780eaf/README.md) 可分别通过 `node scripts/check-release-evidence.mjs --revision 93d9f89`、`--revision 8a63201` 与 `--revision 0780eaf` 单独核验，各轮结果严格隔离、未合并。

### 2. 历史存档：`8b3455d` 旧版 6 例多模型评测（不代表当前版本）

> 以下记录仅反映历史源码提交 **`8b3455d`** 与旧版 6 套用例（`examples/01..05b`，含当时已被现版安全修订否决的 `Case-01` 自动换料逻辑），**作为历史版本记录**。完整历史表格与 16 家配置清单保留于 [`benchmarks/multi_model_matrix.md`](benchmarks/multi_model_matrix.md) 及 [`benchmarks/logs/`](benchmarks/logs/)（11 厂商 · 66/66 PASS 历史存档，保持原样未改）。

---

## 六、与嘉立创原生 ERC/DRC 及官方工具的清晰边界

| 能力维度 | 嘉立创原生 ERC / DRC | 官方 `easyeda-cli-skill` | **CircuitGuard（本项目）** |
| --- | --- | --- | --- |
| **定位** | 单文件语法与几何规则引擎 | 通用编辑器 CLI/API 操作指令集 | **专业硬件防烧板审查 + 事务级自动修复 Agent** |
| **跨芯片电气语义** | ❌ 不核算分压公式、IO 耐压与降额 | ❌ 不含领域规则，由宿主自由拼 JS | ✅ **5 大类 15 条确定性规则 + 69 类芯片规格库** |
| **跨原理图-PCB 协同** | ❌ DRC 不查去耦物理距离、不按负载电流算线宽 | 需模型自行拼接底层 API | ✅ **双端坐标联合核算 + IPC-2221 载流线宽计算** |
| **自动修复安全性** | 仅报错提示，无自动替料/补电阻 | 无内置快照与多门禁事务回滚 | ✅ **保 `Unique ID` 替料 + 5 重门禁 + SHA-256 字节级回滚** |
| **模型兼容与抗幻觉** | 不适用 | 复杂脚本极依赖顶级模型编码能力 | ✅ **12 个确定性原子 Tool，未知芯片强制标 `UNKNOWN` 拒编造** |

---

## 七、系统架构与工作闭环

```mermaid
flowchart TD
    A["输入：本地 .eprj3 工程目录 + 自然语言指令"] --> B["环境探针 (lceda-pro doctor / mode / session)"]
    B --> C["硬件语义图构建器 HSG Builder<br/>(.esch2/.epcb2 墓碑流重建 + 立创器件库 + 69 类芯片库)"]
    C --> D["五大类 15 项确定性求解器<br/>电源树 · 跨压域 · 总线外围 · 降额极性 · PCB去耦/IPC-2221"]
    D --> E["双画布原位高亮 & 图文审计报告<br/>(generateIndicatorMarkers + PNG 截图 + JSON/MD)"]
    D --> F["Multi-Vendor Agent / 12-Tool MCP / CLI<br/>(OpenAI · Anthropic · Gemini 三协议适配)"]
    F --> G["原子事务改图与规则写回<br/>(SCH_Source* 保 ID 修复 + PCB_Drc NetClass + 重布线)"]
    G --> H{"五重闭环门禁校验<br/>严格 format validate + SCH ERC + PCB DRC + Ratlines + 引脚、焊盘和改动范围核对"}
    H -- "全部通过 (ERC=0, DRC=0, 飞线=0)" --> I["waitForPersistReady + save() -> FIXED_VERIFIED"]
    H -- "冲突或恶化" --> J["undoLastCommandGroup + SHA-256 快照恢复 -> ROLLBACK_SAFE"]
```

---

## 八、8 套标准可运行测试工程与定量验收

> 全部 **8 套工程、24 个源文件（`.esch2` / `.epcb2` / `.epan2`）** 已按样例同层 `ALL.display` 补齐 `DRC` / `PROHIBITEDREGION` / `PARTITION` 与现有空串 `preferenceConfig`，通过严格校验 `npm run verify:strict`（**0 错误、19 警告**，最新报告见 [`docs/reports/strict-89387b4.json`](docs/reports/strict-89387b4.json)）；最终全量 `199/199`、独立源码 ZIP 离线 `188/188`，Case-03 连续 `3/3`，归档工具专项 `31/31`。

| 案例 ID | 工程目录 | 场景类型 | 核心缺陷 / 边界条件 | 验证结果（机检断言） |
| --- | --- | --- | --- | --- |
| **Case-01** | `examples/01_ldo_dcdc_overvoltage` | 人工复核 | 反馈过压及电容耐压不足 | `MANUAL_REVIEW_REQUIRED`，保留 100 µF、无写入 |
| **Case-01B** | `examples/01b_feedback_only` | 反馈电阻 | 保持 C1 和所有布线 | 输出计算值为 3.30 V ±2%，五关通过 |
| **Case-01C** | `examples/01c_symbol_mismatch` | 换料失败 | C1 符号外框不一致 | `REPLACE_REJECTED`，逐字节恢复 |
| **Case-02** | `examples/02_typec_i2c_power_track` | 正常闭环 | Type-C CC 标 NC + I2C 缺上拉 + `1.5A VBUS` 走线 `6mil` | 自动解除 NC 并补 `2×5.1kΩ` + `2×4.7kΩ` 连通，写回 `≥20.6mil` NetClass 规则重布，五重门禁全过 |
| **Case-03** | `examples/03_level_mismatch_decoupling` | 正常闭环 | `5V→3.3V` IO 直连 + PMOS 反接 + `C3` 去耦超距 `>25mm` | 插分压电阻、调换 `Q1` S/D 极性、搬移 `C3` 至 `≤4mm` 内并重连，五重门禁全过 |
| **Case-04** | `examples/04_clean_reference_board` | 零误报基线 | 基于官方 `BREATH-555` 规范增强板（25 器件 / 19 网络） | 0 Critical、0 Warning；触发 `NO_CHANGES_NEEDED`，SHA-256 逐字节零修改 |
| **Case-05A** | `examples/05a_conflict_rollback` | 异常冲突回滚 | 拥挤通道下强制要求 `45mil` 电源线宽引发无法布通 | 五重门禁拦截并自动触发回滚，`ROLLBACK_SAFE`，SHA-256 与初始工程逐字节一致 |
| **Case-05B** | `examples/05b_unknown_part_offline` | 离线防幻觉 | 含私有冷门芯片 `CUSTOM_ASIC_X1`（无网/无规格书） | 标为 `PART_SPEC_UNKNOWN (confidence: low)`，Critical=0，严禁大模型幻觉改图 |

### 真实开源工程实战体检（6 块 GitHub 公开 `.eprj3` / `.epro2` 板）

在未做任何规则定制前提下，对 **6 块真实社区与官方开源板**（覆盖 `.eprj3` 与 `.epro2` 双格式，最高 **295 器件 / 3,850 条走线 / 613 过孔**）执行 `node scripts/audit-real-boards.mjs` 离线全图体检（详见 [`docs/REAL_WORLD_SHOWCASE.md`](docs/REAL_WORLD_SHOWCASE.md) ｜ [在线体验单文件 HTML 报告 `usbhub_audit.html`](https://iuaena-cc.github.io/circuitguard-eda/reports/usbhub_audit.html)）：

| 开源工程 | 格式与规模（器件 / 走线） | HSG / 审计耗时 | 结果 (`C/W/I`) | 实测工程发现 |
| --- | --- | --- | --- | --- |
| `xunjra/USB-Hub-2.0` | `.eprj3` · 20 / 214 | `28.3ms / 1.6ms` | `1 / 0 / 2` | **真检出**：`USBC1.B5 (CC2)` 所接 `R2` 漏填阻值与料号（[HTML 报告](https://iuaena-cc.github.io/circuitguard-eda/reports/usbhub_audit.html)） |
| `easyeda/Candis-ESP32S31` | **`.epro2`** · 292 / 3,850 | `220.3ms / 8.0ms` | `0 / 0 / 24` | 零解压直读立创官方 11 页 `.epro2`，识别 `FUSB303BTMX` OTG 控制器并零误报 |
| `easyeda/prompt-badge-4layer` | `.eprj3` · 295 / 2,475 | `196.9ms / 12.6ms` | `0 / 0 / 3` | SPI 模式 `LSM6DS3TR-C` 自动消歧告别伪报；`HT16K33A` 严格防幻觉降级 |
| `UnCrash-ORG/esp32_s3_central_control` | `.eprj3` · 80 / 543 | `128.1ms / 4.7ms` | `0 / 0 / 4` | 精准识别电子保险丝 `LS0504EVT233`；`A4988`/`SCT2432STER` 防幻觉降级 |
| `easyeda/RA6E2.epro2` | **`.epro2`** · 35 / 485 | `50.6ms / 1.3ms` | `0 / 0 / 1` | 与 `RA6E2-eprj3` 同源器件/网络/引脚 100% 对等并额外还原 485 条走线 |
| `easyeda/RA6E2-eprj3` | `.eprj3` · 35 / 0 | `40.0ms / 2.1ms` | `0 / 0 / 1` | 未布线早期原理图同样完成 `R7FA6E2BB3CNE#BA0` 降级边界标注 |

<img src="docs/assets/real_usbhub_pcb.svg" alt="USB-Hub-2.0 CircuitGuard Real Board Audit SVG" width="760" />

---

## 九、三位一体集成（CLI + 12-Tool MCP + `SKILL.md`）

> [旧版宿主集成记录](docs/HOST_INTEGRATION_REPORT.md)中的 Case-01 自动换料结果已被本次安全复核否决。当前测试将原板保留不动，并用独立 Case-01B 检查反馈电阻修复。

在 **Claude Code、Google Antigravity、Trae、Codex、Cursor 或嘉立创专用 Agent** 中挂载标准 stdio MCP：

```json
{
  "mcpServers": {
    "circuitguard": {
      "command": "node",
      "args": ["/absolute/path/to/circuitguard-eda/bin/circuitguard-mcp.mjs"]
    }
  }
}
```

暴露的 12 个确定性工具：`check_eda_environment`、`inspect_project_hsg`、`query_lcsc_specs`、`extract_datasheet_constraints`、`run_electrical_audit`、`highlight_eda_markers`、`clear_eda_markers`、`export_visual_audit_report`、`plan_auto_fixes`、`apply_atomic_autofix`、`verify_five_gates`、`diff_project_netlists`。接入规范见 [`SKILL.md`](SKILL.md)。

<details>
<summary>展开完整 CLI 命令速查与多厂商 Bench 复现命令</summary>

```bash
# 本地环境检查与在线立创器件补全
node bin/circuitguard.mjs doctor
node bin/circuitguard.mjs inspect examples/04_clean_reference_board --out tmp/hsg.json
node bin/circuitguard.mjs enrich tmp/hsg.json

# M3-M5：跨手册语义审计 + 单文件 HTML 报告 + 画布高亮 + 图文报告导出
node bin/circuitguard.mjs audit examples/01_ldo_dcdc_overvoltage --html tmp/report01.html
node bin/circuitguard.mjs audit examples/01_ldo_dcdc_overvoltage --highlight --export-report tmp/report01

# M6-M7：自动修复 + 五重门禁校验 + 冲突字节级回滚
node bin/circuitguard.mjs fix examples/01_ldo_dcdc_overvoltage --dry-run
node bin/circuitguard.mjs run examples/01b_feedback_only --fix --copy-to tmp/fixed01b
node bin/circuitguard.mjs run examples/05a_conflict_rollback --fix --copy-to tmp/rb05a --min-pwr-width 45
node bin/circuitguard.mjs run examples/05b_unknown_part_offline --audit

# 大模型 Tool-Calling Agent 与横向评测
node bin/circuitguard.mjs providers
node bin/circuitguard.mjs agent examples/01b_feedback_only --provider deepseek --fix --copy-to tmp/agent01
npm run bench:list
# 可能产生 API 费用。默认写入 tmp/bench-current，保留原有历史日志
npm run bench -- --providers all --cases all

# PCB 几何工艺评分 + 原生 PDF 手册抽取 + Gerber 一致性闸门
node bin/circuitguard.mjs audit examples/02_typec_i2c_power_track --pcb-craft --html tmp/report02.html
node bin/circuitguard.mjs enrich examples/05b_unknown_part_offline --datasheet part.pdf --part TPS54302
node bin/circuitguard.mjs gerber-check examples/02_typec_i2c_power_track tmp/gerber.zip

# 嘉立创开放平台供应链报价 + 本地 Sidecar 与扩展打包
node bin/circuitguard.mjs quote examples/02_typec_i2c_power_track --qty 5 --html tmp/quote02.html
npm run serve
npm run build:ext

# 全量测试（最终 199 项通过；归档工具 31 项通过）需要已启动的嘉立创 EDA 专业版及可用器件库。仅离线测试用 npm run test:offline
npm run typecheck
npm run verify:strict
npm run verify:eprj3
npm test
```

</details>

---

## 十、已知限制、防幻觉边界与嘉立创 CLI 实机避坑总结（如实告知）

- 自动修图前核对清单、`.ecfg`、图页、PCB 源文件与实时文档 UUID。多板、多图页、目标不明或关联缺失时停止自动写入。离线解析的多板汇总不能用来判定每块板都合格。
- 布线限于预先确定的网络。仅换料时不启动布线器。按网络限制仍可能改变目标网络上的原有路径，包括电源和地线。对阻抗、等长、回流、隔离等有约束的设计，使用副本并人工复核。
- `--copy-to` 需要独立的新目录或空目录。CLI 直接修复现有工程前请先保存并关闭该工程。小窗默认读取已保存的文件。

1. **防幻觉与能力边界（不做什么）**：
   - 本项目定位为 **审查与局部事务修复 Copilot**，**不从零“许愿画整板”**，亦不替代 SPICE 瞬态波形仿真或高速 SI/PI 全波电磁场仿真；
   - 对未收录规则库的未知冷门芯片（见 `Case-05B`），只提示 `PART_SPEC_UNKNOWN` 等待用户补充规格书或确认，**绝不猜测耐压阈值或执行高风险自动改图**。
2. **嘉立创 EDA 公开客户端 API 边界与实机避坑**：
   - **绕开私有化限制**：经实测确认 `PCB_Dfm` 在公开桌面版 `4.1.123` 为私有化受限接口，`PCB_Source*` / `SCH_SourceDrc` 处于 Alpha 阶段，因此原理图改图全走稳定的 `SCH_Source*` 异步 Source API，PCB 侧以 `.epcb2` 解析 + 稳定 `PCB_Primitive*` + `PCB_Drc` 规则写回为核心实现；
   - **防命令行 32KB 截断与中文路径问题**：所有远端 JS 注入一律走 `--code-file -` 管道传输，Windows 下统一使用正斜杠并清理临时副本；
   - **单编辑实例串行调度与会话隔离**：多个无头 CLI 会话并发抢占同一个嘉立创 EDA 实例会造成加载超时或布线冲突，因此 [`package.json`](package.json#L14) 默认以 `--test-concurrency=1` 串行运行全套测试，且自建无头会话用完必执行 `closeSession(sid, true)` 销毁，**绝不触碰用户手动打开的 `origin: "user"` 窗口**。

---

<details>
<summary>展开完整仓库目录结构（点击查看）</summary>

```text
circuitguard-eda/
├── .github/workflows/ci.yml        # GitHub Actions 离线全量单测 + Preflight CI
├── start-circuitguard-sidecar.cmd  # Windows 一键启动本机 Sidecar HTTP + WS 服务
├── extensions/circuitguard-jlc-ext/# 嘉立创 EDA 专业版悬浮小窗扩展 (v0.2.5 .eext 源码与 iframe UI)
├── references/                     # 5 大渐进式硬件规范按需模块 (电源/接口ESD/PCB工艺DFM/高速射频/CLI)
├── docs/
│   ├── index.html                  # GitHub Pages 零依赖在线交互展厅
│   ├── assets/                     # Case-01~03 真机对比 PNG + 最新实录 (demo025/，2 张) + 0.2.5 小窗截图 (v025/，13 张) + 评委验收 (judge025/，8 张) + 开源板 SVG
│   ├── reports/                    # 严格格式校验 (strict-89387b4.json 及历史 strict-93d9f89.json / strict-8a63201.json) + 扩展复现证据 (eext-repro-evidence.json) + 实录核验/媒体清单 (demo-025-live.json / demo-025-media.json) + HTML 体检报告 (usbhub_audit.html)
│   ├── PROPOSAL.md                 # 立项申报书与系统架构设计
│   ├── ACCEPTANCE.md               # 量化目标验收表与 8 个标准测试案例
│   ├── QUANTITATIVE_VALIDATION.md  # M1–M4 独立量化复验报告
│   ├── M4_MICRO_TRACE.md           # M4 Case-02 微线段根因、4.1.123 阈值实测与生成器窄化守卫报告
│   ├── HOST_INTEGRATION_025.md     # A1 2026-12-20 两宿主与 12 工具独立复验报告
│   ├── FINAL_JUDGE_ACCEPTANCE.md   # 0.2.5 评委视角独立终审记录（含 eext 复现与 89387b4 同步）
│   ├── FINAL_REVIEW.md             # AI Agent 赛道终审记录与已知限制
│   ├── JUDGE_REVIEW.md             # 0.2.5 候选包评委视角模拟验收与同步记录
│   ├── LOCAL_SAFETY_VERIFICATION.md # 0780eaf 严格首关、本地安全修订与真机复测记录
│   ├── STABILITY_025.md            # 0.2.5 小窗稳定性真机验收与 6fae197 覆盖安装后在线补验
│   ├── REAL_WORLD_SHOWCASE.md      # 6 块真实开源板 (.eprj3/.epro2) 实战体检与分析报告
│   ├── HOST_INTEGRATION_REPORT.md  # A1 历史宿主集成实测报告 (Claude Code + Antigravity + MCP)
│   ├── DEMO_RECORDING_025.md       # 0.2.5 最新真实多窗口连续录屏采集记录与相对时间轴
│   ├── DEMO_VIDEO_SCRIPT.md        # 0.2.5 最新真机实录按场次分镜与复现步骤（静音克制中文字幕）
│   └── API_VERIFICATION_REPORT.md  # 6 大核心嘉立创EDA API 实机验证报告（含 0780eaf 严格校验补充）
├── examples/                       # 8 套真实可运行 .eprj3 基准工程 (Case-01 ~ Case-05B)
├── src/
│   ├── bridge/                     # lceda-pro CLI 检测、会话隔离与 --code-file - 管道执行器
│   ├── parser/                     # .eprj3/.epro2(ZIP+.epru) 墓碑流解析与 100% 离线 HSG 重建
│   ├── specs/                      # 工程单位解析、69 类芯片规则库、零依赖 PDF 解析与布局抽取
│   ├── auditor/                    # 电源树/跨压域/IPC-2221 + 8 项 PCB 几何工艺评分 + Gerber 一致性闸门
│   ├── report/                     # 双画布高亮标注 + 零依赖单文件交互式 HTML/SVG 报告导出
│   ├── fixer/                      # 保 Unique ID 替料补线 + Gate 3 覆铜重建 DRC + 五重门禁与字节级回滚
│   ├── jlc-open/                   # 嘉立创开放平台 (open.jlc.com) HMAC-SHA256 实时 PCB 计价与 SMT 库存
│   ├── server/                     # 非阻塞 Sidecar HTTP + RFC 6455 WebSocket 实时推流服务
│   ├── tools/                      # CLI 与 MCP 共享的 12 个确定性硬件工具注册表
│   ├── mcp/                        # circuitguard-mcp 标准 stdio JSON-RPC 2.0 服务
│   ├── agent/                      # OpenAI / Anthropic / Gemini 三协议 Tool-Calling Agent 循环
│   └── cli/                        # circuitguard CLI 主入口
├── benchmarks/
│   ├── run_multi_model_bench.mjs   # 同版本同用例多厂商自动化横向评测 Runner
│   ├── 89387b4/                    # 当前 0.2.5 含有界原生布线重试引擎 12 家同版实测 (README.md、first/、retest/、attempts/ 与 selection.json)
│   ├── 93d9f89/                    # 历史录像基线 0.2.5 引擎 12 家同版实测归档（03:42 录像画面对应基线，不与 89387b4 混计）
│   ├── 8a63201/                    # 历史 0.2.5 引擎 12 家实测归档（不与 89387b4 混计）
│   ├── b894c1d/                    # 历史 M5 修复后的 12 家同版模型实测与日志
│   ├── 0780eaf/                    # 历史归档基线 0780eaf 的 12×7 实测汇总 (README.md) 与首轮日志 (first/)
│   ├── multi_model_matrix.md       # 历史 8b3455d 11 家 66/66 存档 + 16 家适配总览表
│   └── logs/                       # 历史 8b3455d 11 家厂商原始运行 JSON 日志（保持未改）
├── bin/                            # circuitguard CLI 与 circuitguard-mcp 可执行入口
├── scripts/
│   ├── audit-real-boards.mjs       # 6 块真实 GitHub .eprj3/.epro2 开源板离线审计与 SVG/HTML 渲染
│   ├── build-eext.mjs              # 零依赖 .eext 扩展构建与清单/签名自检脚本
│   ├── demo-walkthrough.mjs        # 6 幕评审演示全流程跑通脚本（支持 --dry-run / --auto）
│   ├── generate-showcase-assets.mjs # 一键真机抓取 Before/After 高亮对比截图脚本
│   ├── install-skill.ps1/.sh       # Windows/macOS/Linux 一键安装渐进式 SKILL.md + references/
│   ├── preflight-check.mjs         # 提交合规、密钥防泄露与日志一致性预检脚本
│   └── verify-cases.mjs            # 一键全量复现 Case-01~05B 验收脚本
├── tests/                          # 含 parser/hsg/specs/auditor/fixer/cli-mcp/agent/jlc-open/extension-sidecar/craft-gerber-pdf
└── SKILL.md                        # 渐进式多平台 Agent Skill 核心规范
```

</details>

---

## 十一、研发路线图

- [x] **Milestone 0–1**：完成立项契约、`BREATH-555` 基线闭环、6 大核心嘉立创 EDA API 实机验证与 `.eprj3` 纯离线 100% 网表等价 HSG 底座
- [x] **Milestone 2–3**：69 类芯片规格库、五大类 15 项跨手册与版图审查求解器、`M5` 双画布高亮 PNG 导出、`M6` 保 `Unique ID` 自动修复与 `M7` 五重门禁/SHA-256 字节级回滚
- [x] **Milestone 4A–4B**：`circuitguard` CLI + `circuitguard-mcp`（12 工具 stdio MCP）+ `SKILL.md` 三位一体封装，支持 16 家厂商及三大原生协议
- [x] **历史多模型评测存档（`8b3455d` 旧版 6 例）**：保留旧版源码（`8b3455d`）下 11 家厂商 6 组旧用例 66/66 历史日志归档（不代表当前版本）
- [x] **可视化展示与工程化**：真机 Before/After 标记对比截图、GitHub Pages 在线展厅、单文件无外链 HTML 报告与 GitHub Actions 自动化 CI 上线
- [x] **真实开源板体检与多宿主实测（`A1`）**：完成 6 块真实公开 `.eprj3` / `.epro2` 开源板体检与矢量 SVG 输出（[`docs/REAL_WORLD_SHOWCASE.md`](docs/REAL_WORLD_SHOWCASE.md)）、历史宿主实测报告（[`docs/HOST_INTEGRATION_REPORT.md`](docs/HOST_INTEGRATION_REPORT.md)，历史 Claude Code / Antigravity 记录保留；本轮使用 Codex CLI 与 Antigravity CLI 复验见 [A1 本轮报告](docs/HOST_INTEGRATION_025.md)，旧版 Case-01 自动换料已被现版安全修订调整为人工复核）及本版演示脚本（[`docs/DEMO_VIDEO_SCRIPT.md`](docs/DEMO_VIDEO_SCRIPT.md)）
- [x] **历史参赛演示视频与 `v0.2.3 .eext` 发布包**：已完成 1080p 演示视频并发布于 [Bilibili (BV1NwCbz2EjN)](https://www.bilibili.com/video/BV1NwCbz2EjN/)、发布 `v0.2.3 .eext` 悬浮小窗与 `open.jlc.com` 计价/库存核验（上述发布包与视频均属历史版本，**尚未发布新版**）
- [x] **PCB 几何工艺评分 + 覆铜重建 + Gerber 闸门 + PDF 直读 + 渐进式 Skill**：上线 8 项 PCB 几何工艺检查、Gate 3 覆铜重建、离线 Gerber 一致性校验、零依赖 PDF 手册 Layout Guidelines 提取、`SKILL.md + references/` 渐进模块与一键安装脚本
- [x] **安全边界修订、严格首关与有界原生布线加固（历史 `b894c1d` → `93d9f89` → 最新 `89387b4`）**：默认隔离副本试修、单板严格校验、`Case-01` 人工复核与 `Case-01B`/`01C` 拆分、五重门禁首关切换严格 `format validate` 并完成 M4 Case-02 `87/87`、Case-03 `98/98` 全板 ID 严格一致复验（[`docs/M4_MICRO_TRACE.md`](docs/M4_MICRO_TRACE.md)）；`89387b4` 新增有界原生布线重试，Case-03 连续 `3/3` 五门禁全过，8 工程 24 源文件通过 `npm run verify:strict`（0 错误 19 警告，[`docs/reports/strict-89387b4.json`](docs/reports/strict-89387b4.json)）
- [x] **A2 最新同版实测达标（`89387b4`）**：12 家 × 7 例在 `89387b4` 引擎上完成归档，原始 12 家调度 `60/84`（8 家完整；智谱原网关 7 次 HTTP 503；Anthropic 3 例 HTTP 400；Gemini/Qwen 各 7 项 HTTP 403 计入分母）；智谱经已配置 TokenHub 完整七例 `7/7` 整套替换后选定首轮 `67/84`；Anthropic 定向复测第 1 轮 `2/3`、第 2 轮 `3/3` 累计 `7/7`；最终 `70/84`、10 家完整 `7/7`。[89387b4 逐厂商日志、实测型号和复现步骤](benchmarks/89387b4/README.md) · [selection.json](benchmarks/89387b4/attempts/selection.json)（历史录像基线 [`93d9f89`](benchmarks/93d9f89/README.md) 与历史 [`8a63201`](benchmarks/8a63201/README.md) 各自单独归档）
- [x] 本地封装扩展 0.2.5（可复现打包采用 LF 规范化、SHA-256 `7815B943BC7DF09AB407C0A7D7DE16DE0274930B27E66358830F312EC556B301`，与旧实装 `8D4722E8D4EE9AADDC068C01775797CA2507EA5226D3B3C17F07494FCF6D28AF` 仅换行不同且已独立重建 SHA 相同），并完成 `ae64a5b` / `89387b4` 全新 9 份真实多窗口连续录屏精剪成片（总时长 `04:27`、静音底部单行克制中文字幕、无合成旁白/假动画、零复用旧画面；涵盖 Case-01 扩展高亮、Case-03 隔离五门禁修复与前后对比、M4+Case-05A 回滚、两宿主只读 MCP 边界及 `89387b4` `60/84→67/84→70/84` 实跑核验，详见 [`docs/DEMO_RECORDING_025.md`](docs/DEMO_RECORDING_025.md)；此前 `93d9f89` 的 `03:42` 与 `03:05` 合成旁白视频退为历史存档）。
- [ ] 推送公开仓库、发布新版扩展与最新成片视频并完成赛事提交（当前未推送，发布待用户）。


本机 Sidecar 默认绑定回环地址。若经非回环地址使用，或由 file/null 等不透明浏览器来源访问，请配置 `CIRCUITGUARD_SIDECAR_TOKEN`，在小窗设置中填同一令牌，并重启服务后刷新。本机原生 EDA 通常无需令牌。不要向公网暴露未经保护的服务。
