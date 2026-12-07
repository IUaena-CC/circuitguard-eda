# 《CircuitGuard》参赛演示视频逐秒脚本与发布模板（约 4 分 30 秒）

> **参赛话题（视频简介必含）**：`#嘉立创EDA AI生态热身赛` ｜ `#嘉立创EDA CLI API AI硬件开发工具生态热身赛`  
> **官方评审视频 4 大硬核要求核对**：① 痛点场景与目标；② 真实输入 / 真机操作 / 可核验结果（正常闭环自动修复）；③ **条件变化或异常冲突边界处理（必演：冲突无损回滚 + 离线防幻觉）**；④ 对照立项目标的完成情况、现有限制与一键复现方法。

---

## 一、视频录制前准备清单

1. **窗口布局**：左半屏置顶 **嘉立创 EDA 专业版（`v4.1.123`）** 或预览图窗口，右半屏打开终端（字体放大至 `16px+`，高对比深色主题，工作目录 `circuitguard-eda/`）。
2. **环境清理**：提前关闭多余测试窗口，运行一次 `node bin/circuitguard.mjs doctor --json` 确认 `connected: true`、`activeSessionCount: 0`。
3. **快速演练**：可直接用仓库自带的一键分段演示脚手架逐幕暂停讲解，或手动按下方时间轴执行真实命令：
   ```bash
   node scripts/demo-walkthrough.mjs
   ```

---

## 二、逐秒分镜脚本（总时长 `04:30`）

| 时间轴 | 阶段目标 | 屏幕画面内容 | 终端执行命令 / 展示文件 | 口播 / 字幕核心要点 |
| --- | --- | --- | --- | --- |
| **`00:00 – 00:35`** | **场景 1：痛点与项目定位** | 展示 GitHub 首页 [README.md](../README.md) 顶部 Before/After 对比图与 11 家厂商徽章栏 | 打开在线展厅或展示 `Case-01` 原理图 | “硬件工程师和开源复刻玩家最怕‘ERC=0、DRC=0 却一上电就烧板’。常规 EDA 只查语法连线，查不出分压按错基准芯片导致的 `4.81V` 过压、`12V` 供电端错用 `6.3V` 电容、或去耦电容甩在 `26mm` 外。今天展示面向嘉立创 EDA 专业版的语义审查与事务级自动修复 Agent —— **CircuitGuard**。” |
| **`00:35 – 01:25`** | **场景 2A：环境自检 + 语义定位 + 图审高亮** | 终端运行 `doctor` 与 `audit --highlight`，切换查看导出的原理图/PCB 红框截图 | `node bin/circuitguard.mjs doctor`<br>`node bin/circuitguard.mjs audit examples/01_ldo_dcdc_overvoltage --highlight --export-report tmp/demo01` | “CircuitGuard 通过 `lceda-pro` CLI 和纯离线 `.eprj3` 墓碑流解析器联合构建硬件语义图（HSG），内置 5 大类 15 条确定性规则和 68 类芯片规格库。以 Case-01 为例，毫秒级检出 `PWR_FB_OVER_VOLTAGE`（推导出 `4.81V > 3.6V`）和 `CAP_DERATING_VIOLATION`，并调用 `generateIndicatorMarkers` 在原理图与 PCB 双画布上原位红框高亮精准标出缺陷器件 `U2/R1/R2/U3/C1`。” |
| **`01:25 – 02:15`** | **场景 2B：正常闭环自动修复（Case-01 + Case-02）** | 终端对隔离副本执行 `--fix`，展示 `FIXED_VERIFIED` 与五重门禁全部 `true`；展示修复前后对比截图 | `node bin/circuitguard.mjs run examples/01_ldo_dcdc_overvoltage --fix --copy-to tmp/fix01`<br>`node bin/circuitguard.mjs run examples/02_typec_i2c_power_track --fix --copy-to tmp/fix02` | “开启 `--fix` 后，它不是粗暴删器件改图，而是调用异步 `SCH_Source*` API，**严格保留 `Unique ID`** 原位替换为立创基础库精密电阻和 `25V` 耐压电容，并在 Case-02 中自动解除 Type-C CC 引脚 NC 标记、补全 `5.1kΩ / 4.7kΩ` 电阻连线、写回 `PCB_Drc` ≥20.6mil 线宽规则并触发局部重连。修复后强制经过 `format validate`、原理图 ERC、PCB DRC、飞线检查与网表 Diff **五重门禁**，全部通过才落盘。” |
| **`02:15 – 03:10`** | **场景 3（必演）：异常冲突回滚 + 离线防幻觉 + 零误报基线** | 终端对 `Case-05A` 强制 `--min-pwr-width 45` 触发冲突回滚，再展示 `Case-05B` 与 `Case-04` | `node bin/circuitguard.mjs run examples/05a_conflict_rollback --fix --copy-to tmp/rb05a --min-pwr-width 45`<br>`node bin/circuitguard.mjs run examples/05b_unknown_part_offline --audit`<br>`node bin/circuitguard.mjs run examples/04_clean_reference_board --fix` | “面对异常边界：当我们在极窄布线通道 `Case-05A` 上强行要求 `45mil` 线宽导致无法布通，五重门禁拦截到 DRC 与飞线恶化，立即执行 `undoLastCommandGroup` 与 SHA-256 快照恢复，返回 `ROLLBACK_SAFE`，工程文件逐字节无损回滚。在 `Case-05B` 断网遇到未知冷门芯片时，强制标为 `UNKNOWN` 绝不编造参数；而在规范板 `Case-04` 上实现 0 Critical、0 Warning 零误报。” |
| **`03:10 – 04:00`** | **场景 4：真实开源板实战 + 11 家模型与双宿主** | 展示 [REAL_WORLD_SHOWCASE.md](REAL_WORLD_SHOWCASE.md)（6 块真实 `.eprj3`/`.epro2` 板卡 + 单文件 HTML 报告）、[multi_model_matrix.md](../benchmarks/multi_model_matrix.md) 及 Claude Code MCP 实测 | `npm run bench:list`<br>`npm run preflight` | “我们也在官方 `Candis-ESP32S31.epro2`、`prompt-badge-4layer` 等 6 块真实开源 `.eprj3`/`.epro2` 工程上完成体检验证，毫秒级完成解析且零崩溃，并支持离线导出单文件 HTML 报告；同时同一源码版本（`8b3455d`）下已完成 OpenAI、Anthropic、Google Gemini、DeepSeek、Qwen、GLM、Kimi、MiniMax、混元、阶跃星辰、xAI Grok **共 11 家厂商 66/66 全通过实测**，并实现 CLI + 12 工具 stdio MCP + `SKILL.md` 在多宿主无缝集成。” |
| **`04:00 – 04:30`** | **场景 5：现有限制、复现方式与开源结尾** | 切换回 README 已知限制章节与 GitHub Pages 在线展厅画面 | 展示仓库地址与 `npm run verify-cases` | “最后如实说明现有限制：CircuitGuard 专注于审图与局部事务级修复，不从零‘许愿画整板’，亦不替代 SPICE/SI-PI 仿真；受当前公开桌面版 CLI 边界限制，默认单实例串行调度。完整源码、11 家实测原始日志与 6 套基准案例均已开源在 GitHub，欢迎克隆复现并试用！” |

---

## 三、视频发布标题与简介模板（B站 / 抖音 / 公众号 / OSHWHub 通用）

### 推荐标题
> `【开源防烧板 AI Agent】ERC=0 却一上电烧板？CircuitGuard 接入嘉立创EDA实现跨手册审图、双画布红框定位与回滚级自动修图（11家大模型66/66实测）`

### 复制即用视频简介正文
```text
CircuitGuard 是面向嘉立创EDA专业版（lceda-pro CLI + .eprj3）的跨手册深度语义审查、双画布高亮定位与事务级自动修复 AI Agent（TypeScript / Node.js 零运行时依赖）。

【本视频演示内容】
00:00 痛点场景：为什么 ERC=0 / DRC=0 仍会烧板？
00:35 正常闭环：Case-01 / Case-02 双画布红框高亮 + 保 Unique ID 替料补电阻 + PCB_Drc 写回重连 + 五重门禁
02:15 异常与边界：Case-05A 规则冲突触发 SHA-256 字节级无损回滚（ROLLBACK_SAFE）、Case-05B 未知芯片防幻觉、Case-04 零误报
03:10 实战与生态：真实开源板卡（含官方 295 器件 4 层板）体检 + 11 家大模型同版本 66/66 全通过矩阵 + CLI/MCP/SKILL.md 多宿主集成
04:00 现有限制说明与 30 秒本地一键复现指南

【开源仓库与在线展厅】
- GitHub 开源仓库：https://github.com/IUaena-CC/circuitguard-eda
- 在线交互对比展厅：https://iuaena-cc.github.io/circuitguard-eda/
- 本地复现：git clone 后运行 `npm install && npm run preflight && npm run verify-cases`

#嘉立创EDA AI生态热身赛 #嘉立创EDA CLI API AI硬件开发工具生态热身赛
```
