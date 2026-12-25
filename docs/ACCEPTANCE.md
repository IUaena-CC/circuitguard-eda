# 《CircuitGuard》量化目标验收表（Acceptance Criteria & Benchmark Matrix）

> **用途说明**：本表既是第 2 阶段（人工立项审核）的工程承诺基线，也是第 4 阶段（AI 逐项比对运行证据、核验加权完成度 ≥ 80%）的机器可判定验收契约。  
> **建议提交位置**：立项表单填写核心验收指标，并在开源 GitHub 仓库根目录保留本验收表（`ACCEPTANCE.md` / `README.md`）。

---

## 本轮审查与修复顺序

按[嘉立创官方活动页](https://activity.jlc-bbs.com/activity-detail/26120400562)核对公开仓库、中文说明、目标表、连续开发记录、至少三个可运行案例及演示视频。下表权重与目标由项目制定。模型兼容性按实测材料展示。

| 优先级 | 风险与处理 | 复核方式 |
| --- | --- | --- |
| P0 | 小窗初始设置可能写原图。默认使用副本，保留明确保存的用户设置。无头工程启动时先确认就绪，失败则关闭新会话。 | `npm test` 检查小窗配置、事务、跨板保护和回滚（最终全量 `199/199`、Case-03 连续 `3/3`、归档工具 `31/31`） |
| P1 | 首关原先使用 `--lenient` 宽松校验。基线 `0780eaf` 首关已改严格 `format validate`，并按样例同层 `ALL.display` 补齐 `DRC`/`PROHIBITEDREGION`/`PARTITION` 与现有空串 `preferenceConfig`。 | `npm run verify:strict` 核验 8 工程 24 源文件 0 错误 19 警告（最新 [`docs/reports/strict-89387b4.json`](reports/strict-89387b4.json)） |
| P1 | 网关就绪后后台仍走直连。小窗显示并传递路由，Sidecar 和 Worker 分别解析。 | `npm run test:offline` 使用本地模拟服务 |
| P1 | 克隆后环境版本或示例关联不全。校正 Node 版本，预检逐一核对八套工程的清单和源文件。 | `npm ci && npm run typecheck && npm run preflight`。候选 ZIP 无 `.git`，预检已支持 ZIP 并在独立解压目录通过；最终独立源码 ZIP 离线 `188/188`，归档工具专项 `31/31`，当前 `89387b4` 严格校验 24/24 通过 |
| P1 | 子集跑分或复测可能被算作首轮完整通过。区分历史六例（`8b3455d`）、历史七例（`0780eaf` / `8a63201` / 历史录像基线 `93d9f89`）、当前最新七例（`89387b4`，明确区分原始首轮与选定首轮）和本地八例（独立复验），校验版本与逐项结果。 | `node scripts/check-release-evidence.mjs` 核验最新 [`89387b4` 选定首轮日志](../benchmarks/89387b4/first/)、[最终复测](../benchmarks/89387b4/retest/anthropic.json)、[原始 12 家调度清单](../benchmarks/89387b4/attempts/scheduler-manifest.json) 与 [证据选择记录](../benchmarks/89387b4/attempts/selection.json)：原始 12 家调度 `60/84`（8 家完整；智谱原网关 7 次 HTTP 503；Anthropic 3 例 HTTP 400；Gemini/Qwen 各 7 项 HTTP 403 计入分母）；智谱经已配置 TokenHub 完整七例 `7/7` 整套替换后选定首轮 `67/84`；Anthropic 定向复测第 1 轮 `2/3`、第 2 轮三例整体 `3/3`（累计 `7/7`）；[最终累计 70/84、10 家完整 7/7](../benchmarks/89387b4/README.md)；历史录像基线 [`93d9f89`](../benchmarks/93d9f89/README.md) 与历史 [`8a63201`](../benchmarks/8a63201/README.md) 单独归档不混计 |
| P2 | 提交前核对 `04:27` 全新真机实录（基于 `ae64a5b` / `89387b4` 9 份全新原始录像 19 段精剪，零复用历史 `93d9f89` 视频；两宿主只读实测均 `3/3 协议成功，11 器件、6 网络、1 Critical、0 Warning，原工程与副本哈希一致`，静音底部单行克制中文字幕、无合成旁白/假动画，小窗路径框已做深色遮罩，最终仅保留实际成片）与历史视频（此前 `93d9f89` 的 `03:42` 实录、旧 `03:05` 合成旁白视频、B 站 `02:18`）、旧发布包（`v0.2.3`，未发布新版）、只读 MCP 与 2026-12-20 完整五门禁 A1 归档边界及未推送状态。 | 对照下方清单、[最新实录记录](DEMO_RECORDING_025.md)、[成片分镜](DEMO_VIDEO_SCRIPT.md)、[视频简介](VIDEO_DESCRIPTION.txt)、[独立终审记录](FINAL_JUDGE_ACCEPTANCE.md)及[0.2.5 独立解包八例复验](reports/cases-d189f59.json)；旧日志/旧发布包/旧 `03:42`、`03:05` 与 `02:18` 视频均标注历史、不计入本版；0.2.5 当前可复现 `.eext`（SHA-256 `7815B943BC7DF09AB407C0A7D7DE16DE0274930B27E66358830F312EC556B301`）与旧真机实装包（`8D4722E8D4EE9AADDC068C01775797CA2507EA5226D3B3C17F07494FCF6D28AF`）仅文本换行不同，已独立重建 SHA 相同（[`eext-repro-evidence.json`](reports/eext-repro-evidence.json)）；本次录屏中的多宿主只读 MCP 实测不计为新五门禁闭环；当前未推送，发布待用户 |

## 一、总体权重与验收判据原则

- **权重分配**：核心目标 **M1–M8 共 8 项（总权重 85%）** + 进阶目标 **A1–A2 共 2 项（总权重 15%）** = **100%**（达标线 ≥ 80%，研发冲刺目标 95%–100%）。
- **可核验原则**：每项目标均绑定**可复现 CLI 命令**与**客观机器判据**（JSON 字段断言、`lceda-pro format validate`、`SCH_Drc`/`PCB_Drc` 退出状态、跨域引脚与焊盘差异、受保护铜线和过孔几何、磁盘文件校验及实际运行日志），拒绝任何“截图摆拍或口头自评”。

---

## 二、量化目标验收明细表

| 编号 | 类别 | 权重 | 目标名称 | 量化功能指标与技术要求 | 一键复现验证方式与通过判据 |
| --- | --- | --- | --- | --- | --- |
| **M1** | 核心 | **10%** | 环境自检、CLI 会话管理与 `.eprj3` 硬件语义图（HSG）解析 | 1. 自动识别 `lceda-pro` / `easyeda-pro` 安装路径、版本号（`≥4.1.118`）与运行模式；<br>2. 安全接管或创建 CLI 会话并在用完后无残留销毁自建会话（不触碰 `origin:user` 窗口）；<br>3. 解析任意多图页 `.eprj3` 的 `.esch2` 与 `.epcb2`，构建包含器件、引脚、网络拓扑、板框及走线的结构化 HSG JSON。 | 执行 `circuitguard inspect <project.eprj3> --out hsg.json`：<br>① 退出码为 `0`；<br>② 输出器件数、网络数与 EDA 导出网表（`Protel2`）对比**引脚连接关系准确率 = 100%**。 |
| **M2** | 核心 | **12%** | 立创器件属性拉取与跨手册电气参数结构化提取 | 1. 通过 `LIB_Device.search` / `getByLcscIds` 自动补全工程器件的立创编号（`Cxxxx`）、额定电压、阻容值、Part Class（Basic/Extended）；<br>2. 支持内置规则库 + Datasheet PDF/文本提取关键约束（电源 `Vref`/绝对耐压、MCU IO 耐压、电容额定电压、MOS/二极管极性），支持本地 JSON 缓存；<br>3. 对缺失参数的冷门器件强制标注 `confidence: low` 与 `UNKNOWN`，严禁编造参数。 | 执行 `circuitguard enrich <hsg.json>`：<br>① 基准测试集内已知料号电气参数抽取准确率 **≥ 95%**；<br>② 人工注入未知冷门料号时，100% 返回 `UNKNOWN` 标记而非幻觉数值。 |
| **M3** | 核心 | **15%** | 原理图跨手册深度语义审查引擎 | 覆盖四大类 **≥ 10 种**传统 ERC 查不出的致命/高危设计缺陷：<br>① 电源树（分压 `Vout` 算错超标、使能浮空、充电电流 `PROG` 异常）；<br>② 跨电压域（`5V→3.3V` 非耐压 IO 直连）；<br>③ 接口与总线（I2C 漏上拉、Type-C 漏双 `5.1kΩ` CC、复位脚无上拉/RC）；<br>④ 降额与极性（电容耐压 `< 1.25x` 或 `> 额定电压`、防反接 MOS/LED 极性反接）。 | 在基准测试工程（Case 01–05B）上运行 `circuitguard audit <project.eprj3>`：<br>① 预设致命隐患**召回率 ≥ 90%**（基准集 ≥ 10/10 检出）；<br>② 合格基线板（Case 04）致命级（Critical）**误报率 = 0%**。 |
| **M4** | 核心 | **10%** | 跨原理图-PCB 物理版图联合审查 | 不依赖私有化 `PCB_Dfm`，通过 `.epcb2` 与 `PCB_Primitive*` 精确计算：<br>① 芯片电源脚到对应去耦电容焊盘的实际物理距离（`mil` / `mm`），判定超距风险（如 `> 10mm`）；<br>② 大电流电源网络实际最细走线宽度 vs 基于 IPC-2221 / IPC-2152 1oz 外层温升公式估算所需安全线宽，精确输出违规线段 `primitiveId` 与坐标。 | 在含去耦过远与细线大电流隐患的 Case 02/03 上运行审查：<br>① 100% 精准定位 `14/14` VBUS 目标线段与去耦超距目标；<br>② 与嘉立创 EDA `4.1.123` 原生测量最大误差 **`0.0042 mm`**（`< 0.1 mm`），两板全板 ID 严格一致（Case-02 `87/87`、Case-03 `98/98`），见 [M4 专项报告](M4_MICRO_TRACE.md)。 |
| **M5** | 核心 | **8%** | 画布原位可视化高亮与图文审计报告生成 | 1. 自动调用 `DMT_EditorControl.generateIndicatorMarkers` 在原理图（`0.01inch`）和 PCB（`mil`）画布上请求红（Critical）/橙（Warn）圆形标记，最终颜色由画布渲染并支持一键清除；<br>2. 导出包含问题根因、计算公式、整改建议及定位截图（`getPngFile` / `getCurrentRenderedAreaImage`）的 Markdown + JSON 报告。 | 运行带 `--highlight --export-report` 参数的审计命令：<br>① 编辑器画布成功渲染高亮标记且 `generateIndicatorMarkers` 返回 `true`；<br>② 本地生成非空 `audit_report.md`、`audit_report.json` 及原理图/PCB PNG 截图，并逐图核对器件与标记。[M5 证据](M5_VERIFICATION.md)记录 5+5 处圆圈及零标记对照。 |
| **M6** | 核心 | **15%** | 限定修改范围 | 先核对唯一板、原理图、图页和 PCB 的 UUID。按计划保留器件 ID，按目标网络重连，锁定图元和其他网络保持原样。 | Case-01 保留原始 100 µF。Case-01B 仅调反馈。Case-02、03 检查网络、器件位置和铜线变化。多板禁止自动写入。 |
| **M7** | 核心 | **10%** | 五重验证与回滚 | 严格格式校验（首关已关闭 `--lenient`）、原理图 ERC、覆铜重建与 PCB DRC、飞线、跨域连接及语义审查。缺少结果即停止。 | `npm run verify:strict` 确认 8 工程 24 源文件 0 错误 19 警告（[`docs/reports/strict-89387b4.json`](reports/strict-89387b4.json)）；Case-01B、02、03 的五关必须全部通过（`89387b4` 中 Case-03 连续 3/3 通过）；Case-01C 由编辑器拒绝，Case-05A 必须有真实 DRC 违例或飞线，两者均要求原始文件 SHA-256 与引脚网络保持一致。 |
| **M8** | 核心 | **5%** | 开源交付规范与可复现基准案例集 | GitHub 公开仓库包含完整中文 `README.md`、本验收表、保留参赛话题、一键安装指引、≥ 5 个独立 `.eprj3` 测试工程及自动化测试脚本，且有从立项开始的连续开发 Commit/PR 记录。 | 克隆仓库执行 `npm ci && npm run test:offline`，安装并启动 EDA 后执行 `npm run verify:strict`、`npm test`（最终全量 `199/199`、独立 ZIP 离线 `188/188`，归档工具 `31/31`）与 `npm run verify-cases`：<br>① 至少 **5 个测试案例全部可一键运行**（现含 8 套基准工程）；<br>② README 命令与实际 CLI 输出完全一致。 |
| **A1** | 进阶 | **8%** | 三位一体多生态封装（CLI + MCP + `SKILL.md`） | 除独立命令行 `circuitguard` 外，同时封装标准 `circuitguard-mcp`（stdio）以及符合规范的 `SKILL.md`（支持被 Claude Code / Antigravity / Trae / 嘉立创专用 Agent 等宿主直接调用）。 | ① MCP 客户端成功列举并调用全部 12 个审查修复 Tool；<br>② 在至少 2 个不同 Agent 宿主中通过 `SKILL.md` 自然语言触发全闭环通过（2026-12-20 独立复验 Codex CLI / Antigravity CLI 两宿主原生 MCP 闭环与 12/12 工具通过并保留归档，见 [A1 实测](HOST_INTEGRATION_025.md)；更早 Claude Code 报告保留历史）。 |
| **A2** | 进阶 | **7%** | 多模型厂商横向兼容性实测验证 | 使用**同一代码版本**与**同一组标准测试案例（历史旧版 `8b3455d` 为 6 例；历史 `8a63201`、历史录像基线 `93d9f89` 与最新 `89387b4` 均为 7 例，另有 01C 仅做本地回滚测试）**，横向接入并实测国内外主流大模型厂商（目标 **≥ 10 家**），每家记录模型准确名称+版本号、路由、运行命令、日志与通过率。 | 0.2.5 含有界原生布线重试引擎 `89387b4` 完成 12 家 × 7 例实测并入库（区分原始首轮与选定首轮）：原始 12 家调度 `60/84`、8 家完整 `7/7`（智谱原网关 7 次 HTTP 503；Anthropic 3 例 HTTP 400；Gemini/Qwen 各 7 项 HTTP 403 计入分母）；智谱经已配置 TokenHub 完整七例 `7/7` 整套替换后选定首轮 `67/84`；Anthropic 定向复测第 1 轮 `2/3`、第 2 轮三例整体 `3/3`（累计 `7/7`）；最终累计 `70/84`、10 家完整 `7/7`。[89387b4 实测明细](../benchmarks/89387b4/README.md) · [证据选择记录](../benchmarks/89387b4/attempts/selection.json)（历史录像基线 [`93d9f89`](../benchmarks/93d9f89/README.md) 与历史 [`8a63201`](../benchmarks/8a63201/README.md) 单独保留不混计） |

---

## 独立量化实测（2026-12-20 / 22）

| 项目 | 复验结果 | 样本范围与原始证据 |
| --- | --- | --- |
| M1 | 241/241 连接对，器件 87/87、网络 55/55，100% | 八套样例原生 Protel2 对照，[JSON](../benchmarks/quantitative/m1-result.json) |
| M2 | 46/46 已知参数检查，8/8 UNKNOWN，5/5 文本提取与阴性对照 | 19 料号、17 厂商，独立来源已核查；文本提取不等同 PDF OCR 或在线库测试，[JSON](../benchmarks/quantitative/m2-result.json) |
| M3 | 10/10 去重复高危实例（12/12 原始，9/9 严格根场景），Case-04 零误报 | 覆盖 8 类缺陷规则，尚未覆盖全部规则，[JSON](../benchmarks/quantitative/m3-result.json) |
| M4 | 14/14 VBUS 违规线段与去耦目标定位，最大误差 0.0042 mm | 两板原生 PCB API（`4.1.123` 确认）；Case-02 87/87、Case-03 98/98，全板 ID 严格一致。[微线段根因与修复](M4_MICRO_TRACE.md) · [最新严格校验 `strict-89387b4.json`](reports/strict-89387b4.json) · [JSON](../benchmarks/quantitative/m4-result.json) |
| A1 | 12/12 工具真实 stdio，两宿主闭环与独立二次五门禁最终通过（2026-12-20 历史独立复验保留） | Codex CLI、Antigravity CLI；原工程哈希不变，[报告](HOST_INTEGRATION_025.md) |

详见 [M1–M4 独立量化报告](QUANTITATIVE_VALIDATION.md)。这些结果为自设验收指标的限定样本实测；2026-12-23 已在最新有界布线加固引擎 `89387b4` 上完成 12 家 × 7 例实测归档（[89387b4 汇总](../benchmarks/89387b4/README.md) · [selection.json](../benchmarks/89387b4/attempts/selection.json)），并与严格校验 [`strict-89387b4.json`](reports/strict-89387b4.json) 同属当前版本基线；历史录像基线 `93d9f89`、历史 `8a63201` 与 A1 2026-12-20 独立复验各自独立保留归档。

## 三、8 套可运行的验收工程

用 `npm run verify-cases` 在临时副本中执行下列场景。原始示例请勿原位修改。按每项预期分别判断修复、拒绝、回滚与只读结果。当前版本的范围及记录见[本地安全验证](LOCAL_SAFETY_VERIFICATION.md)。

| 案例 ID | 工程目录名 | 场景类型 | 植入缺陷 / 边界条件 | 运行命令 | 预期量化结果（Machine Assertions） |
| --- | --- | --- | --- | --- | --- |
| **Case-01** | `01_ldo_dcdc_overvoltage` | 人工复核 | 4.81 V 反馈过压，12 V 输入端 C1 为 100 µF、6.3 V、1206 | `npm run verify-cases` | 子命令退出码 2（验证脚本通过时为 0），两个严重问题保留，文件不变 |
| **Case-01B** | `01b_feedback_only` | 调反馈 | 仅反馈电阻故障 | `npm run verify-cases` | 3.30 V ±2%，C1 和全部布线不变 |
| **Case-01C** | `01c_symbol_mismatch` | 符号不兼容 | 相同标称容量、封装，符号外框宽度不一致 | `npm run verify-cases` | EDA 4.1.123 拒绝替换，原样回滚 |
| **Case-02** | `02_typec_i2c_power_track` | 正常闭环 | ① Type-C 16P CC1/CC2 悬空未接下拉电阻；② I2C（SDA/SCL）总线漏上拉；③ `VBUS` 走线宽度仅 `6mil`（目标电流 `1.5A`） | `node bin/circuitguard.mjs run examples/02_typec_i2c_power_track --fix --copy-to tmp/02_typec_i2c_power_track` | - 检出 `TYPEC_MISSING_CC_PD`、`I2C_MISSING_PULLUP`、`PCB_TRACE_CURRENT_UNDERSIZE`<br>- 原理图自动补全 2×`5.1kΩ` + 2×`4.7kΩ` 基础库电阻并连通<br>- PCB 写入 `PWR` 规则（`≥20.6mil`）并重布线<br>- `ERC Error = 0`，`DRC Error = 0`，`Ratlines = 0` |
| **Case-03** | `03_level_mismatch_decoupling` | 正常闭环 | ① `5V` 传感器 TX 直连 `3.3V` 非耐压 MCU RX；② 防反接 PMOS 源漏接反；③ MCU 去耦电容 `100nF` 在 PCB 上距 `VDD` 脚 `26mm` | `node bin/circuitguard.mjs run examples/03_level_mismatch_decoupling --fix --copy-to tmp/03_level_mismatch_decoupling` | - 检出 `IO_LEVEL_EXCEED_MAX`、`MOS_BODY_DIODE_REVERSE`、`PCB_DECOUPLING_TOO_FAR`<br>- 修复电平接口与 PMOS 连接方向，PCB 移动去耦电容至距 `VDD ≤ 4mm` 并重连<br>- `ERC Error = 0`，`DRC Error = 0`，`Ratlines = 0` |
| **Case-04** | `04_clean_reference_board` | 正常-零误报基线 | 基于实测通过的 `BREATH-555` 规范增强工程（双 `5.1kΩ` CC、足额耐压电容、合规电源线宽、0 ERC/DRC） | `node bin/circuitguard.mjs run examples/04_clean_reference_board --fix --copy-to tmp/04_clean_reference_board` | - 致命级（Critical）检出数 `= 0`<br>- 触发“无需修改”分支，`.esch2`/`.epcb2` 修改次数 `= 0`<br>- 修复前后网表 `pinNetDiffFromInitialCount` 差异 `= 0` |
| **Case-05** | `05a_conflict_rollback` / `05b_unknown_part_offline` | 异常与边界容错 | ① 子工程 A：锁定周围铺铜与极窄通道的 PCB 强制要求电源扩至 `45mil` 引发无法布通与 DRC 违例；<br>② 子工程 B：含无本地参数的私有冷门芯片 `CUSTOM_ASIC_X1`（无网断联模式） | `node bin/circuitguard.mjs run examples/05a_conflict_rollback --fix --min-pwr-width 45 --copy-to tmp/05a_conflict_rollback`<br>`node bin/circuitguard.mjs run examples/05b_unknown_part_offline --audit` | - 子工程 A：五关失败后通过快照恢复工程，退出提示 `ROLLBACK_SAFE`，回滚后原工程文件零变更；<br>- 子工程 B：器件参数标 `UNKNOWN (Low Confidence)`，严禁幻觉修改 |

---

## 四、提交阶段合规核对清单（Checklist）

- [x] **赛期内新建公开仓库**：GitHub 从第 1 周起保持真实连续 Commit/PR，不临近截止日一次性传成品。
- [x] **必需文档完备**：仓库包含中文 `README.md`、本《目标验收表》、安装步骤、运行命令、各案例预期结果与 `0780eaf` 本地安全验证说明。
- [x] **严格格式校验（最新 `89387b4`）**：五重门禁首关已改严格 `format validate`，按样例同层 `ALL.display` 补齐 `DRC`/`PROHIBITEDREGION`/`PARTITION` 和现有空串 `preferenceConfig`；`npm run verify:strict` 已通过 **8 工程 24 源文件（0 错误、19 警告）**（[`docs/reports/strict-89387b4.json`](reports/strict-89387b4.json)；历史录像基线 `strict-93d9f89.json` 与更早 `b894c1d` 报告分别保留历史）。
- [x] **A2 在最新 `89387b4` 完整通过 10 家**：严格区分原始首轮与选定首轮——原始 12 家调度 `60/84`（8 家完整；智谱原网关 7 次 HTTP 503；Anthropic 3 例 HTTP 400；Gemini/Qwen 各 7 项 HTTP 403 计入分母）；智谱经已配置 TokenHub 完整七例 `7/7` 整套替换后选定首轮 `67/84`；Anthropic 定向复测第 1 轮 `2/3`、第 2 轮三例整体 `3/3`（累计 `7/7`）；最终累计 `70/84`、10 家完整 `7/7`。离线运行 `node scripts/check-release-evidence.mjs` 可核对 `revision=89387b4`、`firstPass=67`（选定首轮）、`complete=10`、`passed=70`、`total=84`（见 [selection.json](../benchmarks/89387b4/attempts/selection.json)）。未混入历史录像基线 `93d9f89` 或历史 `8a63201`、`0780eaf`、`8b3455d` 成绩。
- [x] **历史演示视频与旧发布包标注**：此前 `93d9f89` 的 `03:42` 实录、本地录制的 `03:05` 合成旁白演示视频、B 站演示视频 [BV1NwCbz2EjN](https://www.bilibili.com/video/BV1NwCbz2EjN/)（`02:18`，1080p）与 `v0.2.3 .eext` 发布包均已明确标注为历史版本，**当前尚未推送，尚未发布新版安装包或新视频**。
- [x] README 和[视频简介](VIDEO_DESCRIPTION.txt) 已核对 `#嘉立创EDA AI生态热身赛`（及 `#嘉立创EDA CLI API AI硬件开发工具生态热身赛`）。
- [x] 扩展 0.2.5 完成真机验证（[小窗实测](STABILITY_025.md)，旧实装 SHA-256 `8D4722E8D4EE9AADDC068C01775797CA2507EA5226D3B3C17F07494FCF6D28AF`；当前可复现包 SHA-256 `7815B943BC7DF09AB407C0A7D7DE16DE0274930B27E66358830F312EC556B301`，两者仅文本换行不同，已独立重建 SHA 相同，见 [eext-repro-evidence.json](reports/eext-repro-evidence.json)）；当前 `04:27`（`266.700 s`，`5334` 帧，`38` 条字幕）真实多窗口连续录屏成片基于 `ae64a5b` / `89387b4` 全新 9 份原始录像精剪（静音配底部单行克制中文字幕、无合成旁白/假动画、零复用旧画面），包含：`00:00` EDA `4.1.123` Case-01 `70.20s` 原生实录（`quick_audit_highlight` + 新导出非空双 PNG 与 HTML/JSON/MD，2 Critical，前 `37.45s` 小窗路径框深色遮罩）、`01:10` 无弹窗 HTML 报告、`01:18` Case-03 隔离副本真实 `52.52s` 五门禁修复与有界补布源码/4 项离线回归（`FIXED_VERIFIED`、Critical `3→0`、飞线 `0`、C3 `~2.17 mm`、越界 `0`、原样未变；如实说明原版无轮次字段不宣称触发重试）及 `01:52` Case-03 真实前后 PCB/原理图对比、`02:16` M4 两板原生复验（Case-02 `87/87`、Case-03 `98/98`、最大 `0.0042 mm`）及 Case-05A 45 mil 冲突回滚（`ROLLBACK_SAFE`，逐字节恢复、Pin-Net 差异 `0`）、`02:47` Codex CLI 与 `03:17` Antigravity Neon High 三工具只读 MCP 实测（均 `3/3 协议成功，11 器件、6 网络、1 Critical、0 Warning，原工程与副本哈希一致`）及 `03:49` 终端实跑 `89387b4` 校验（原 `60/84` → 智谱 TokenHub 替换后选定 `67/84` → Anthropic 复测后最终 `70/84`、10 家 7/7、两家 403）与 M1–M5 / 2026-12-20 A1 / `199/188` 回归核对（见[最新实录记录](DEMO_RECORDING_025.md)；本次只读实测不计为新五门禁，旧 `03:42` 与 `03:05` 视频退为历史存档，最终仅保留实际成片）。
- [x] **0.2.5 封版小窗在线补验（`6fae197`）**：DeepSeek 只读对话与嘉立创开放平台 PCB 询价、BOM 金额及 SMT 库存均在实际小窗返回，Case-01 的 4 个工程文件 SHA-256 保持一致。[在线补验记录](STABILITY_025.md#6fae197-封版覆盖安装后的在线补验)
- [x] M5 在 `b894c1d` 通过真机复核。原理图及 PCB 各有 5 个可见标记，Case-04 均为 0。
- [x] **最终回归**：全量 `199/199`、独立源码 ZIP 离线 `188/188`（零失败、零跳过），Case-03 在真实 EDA 连续 `3/3` 五门禁全过，归档工具专项 `31/31`。
- [x] M1–M4 独立量化（含 M4 Case-02 `87/87`、Case-03 `98/98`、`14/14` 目标、最大 `0.0042 mm`、`4.1.123` 确认，见 [M4 专项报告](M4_MICRO_TRACE.md)）与 A1 2026-12-20 两真实宿主 12/12 工具完整五门禁独立复验归档完成，结果及限制见 [报告](QUANTITATIVE_VALIDATION.md) 与 [宿主实测](HOST_INTEGRATION_025.md)（与本次新录屏中的只读 MCP 实测严格区分）。
- [ ] 当前未推送，公开源码同步、新版扩展与视频发布及赛事提交均待用户确认完成，见[终审记录](FINAL_REVIEW.md)与[独立终审记录](FINAL_JUDGE_ACCEPTANCE.md)。
