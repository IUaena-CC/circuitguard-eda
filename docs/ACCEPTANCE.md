# 《CircuitGuard》量化目标验收表（Acceptance Criteria & Benchmark Matrix）

> **用途说明**：本表既是第 2 阶段（人工立项审核）的工程承诺基线，也是第 4 阶段（AI 逐项比对运行证据、核验加权完成度 ≥ 80%）的机器可判定验收契约。  
> **建议提交位置**：立项表单填写核心验收指标，并在开源 GitHub 仓库根目录保留本验收表（`ACCEPTANCE.md` / `README.md`）。

---

## 一、总体权重与验收判据原则

- **权重分配**：核心目标 **M1–M8 共 8 项（总权重 85%）** + 进阶目标 **A1–A2 共 2 项（总权重 15%）** = **100%**（达标线 ≥ 80%，研发冲刺目标 95%–100%）。
- **可核验原则**：每项目标均绑定**可复现 CLI 命令**与**客观机器判据**（JSON 字段断言、`lceda-pro format validate`、`SCH_Drc`/`PCB_Drc` 退出状态、`SYS_Tool.netlistComparison` 差异集合、磁盘文件校验及实际运行日志），拒绝任何“截图摆拍或口头自评”。

---

## 二、量化目标验收明细表

| 编号 | 类别 | 权重 | 目标名称 | 量化功能指标与技术要求 | 一键复现验证方式与通过判据 |
| --- | --- | --- | --- | --- | --- |
| **M1** | 核心 | **10%** | 环境自检、CLI 会话管理与 `.eprj3` 硬件语义图（HSG）解析 | 1. 自动识别 `lceda-pro` / `easyeda-pro` 安装路径、版本号（`≥4.1.118`）与运行模式；<br>2. 安全接管或创建 CLI 会话并在用完后无残留销毁自建会话（不触碰 `origin:user` 窗口）；<br>3. 解析任意多图页 `.eprj3` 的 `.esch2` 与 `.epcb2`，构建包含器件、引脚、网络拓扑、板框及走线的结构化 HSG JSON。 | 执行 `circuitguard inspect <project.eprj3> --out hsg.json`：<br>① 退出码为 `0`；<br>② 输出器件数、网络数与 EDA 导出网表（`Protel2`）对比**引脚连接关系准确率 = 100%**。 |
| **M2** | 核心 | **12%** | 立创器件属性拉取与跨手册电气参数结构化提取 | 1. 通过 `LIB_Device.search` / `getByLcscIds` 自动补全工程器件的立创编号（`Cxxxx`）、额定电压、阻容值、Part Class（Basic/Extended）；<br>2. 支持内置规则库 + Datasheet PDF/文本提取关键约束（电源 `Vref`/绝对耐压、MCU IO 耐压、电容额定电压、MOS/二极管极性），支持本地 JSON 缓存；<br>3. 对缺失参数的冷门器件强制标注 `confidence: low` 与 `UNKNOWN`，严禁编造参数。 | 执行 `circuitguard enrich <hsg.json>`：<br>① 基准测试集内已知料号电气参数抽取准确率 **≥ 95%**；<br>② 人工注入未知冷门料号时，100% 返回 `UNKNOWN` 标记而非幻觉数值。 |
| **M3** | 核心 | **15%** | 原理图跨手册深度语义审查引擎 | 覆盖四大类 **≥ 10 种**传统 ERC 查不出的致命/高危设计缺陷：<br>① 电源树（分压 `Vout` 算错超标、使能浮空、充电电流 `PROG` 异常）；<br>② 跨电压域（`5V→3.3V` 非耐压 IO 直连）；<br>③ 接口与总线（I2C 漏上拉、Type-C 漏双 `5.1kΩ` CC、复位脚无上拉/RC）；<br>④ 降额与极性（电容耐压 `< 1.25x` 或 `> 额定电压`、防反接 MOS/LED 极性反接）。 | 在 5 套基准测试工程（Case 01–05）上运行 `circuitguard audit <project.eprj3>`：<br>① 预设致命隐患**召回率 ≥ 90%**（基准集 ≥ 10/10 检出）；<br>② 合格基线板（Case 04）致命级（Critical）**误报率 = 0%**。 |
| **M4** | 核心 | **10%** | 跨原理图-PCB 物理版图联合审查 | 不依赖私有化 `PCB_Dfm`，通过 `.epcb2` 与 `PCB_Primitive*` 精确计算：<br>① 芯片电源脚到对应去耦电容焊盘的实际物理距离（`mil` / `mm`），判定超距风险（如 `> 10mm`）；<br>② 大电流电源网络实际最细走线宽度 vs 基于 IPC-2221 / IPC-2152 1oz 外层温升公式估算所需安全线宽，精确输出违规线段 `primitiveId` 与坐标。 | 在含去耦过远与细线大电流隐患的 Case 02/03 上运行审查：<br>① 100% 精准定位超距电容与细线坐标；<br>② 与嘉立创 EDA 画布测量值误差 **`< 0.1 mm`**。 |
| **M5** | 核心 | **8%** | 画布原位可视化高亮与图文审计报告生成 | 1. 自动调用 `DMT_EditorControl.generateIndicatorMarkers` 在原理图（`0.01inch`）和 PCB（`mil`）画布上按红（Critical）/橙（Warn）生成高亮定位框并支持一键清除；<br>2. 导出包含问题根因、计算公式、整改建议及定位截图（`getPngFile` / `getCurrentRenderedAreaImage`）的 Markdown + JSON 报告。 | 运行带 `--highlight --export-report` 参数的审计命令：<br>① 编辑器画布成功渲染高亮标记且 `generateIndicatorMarkers` 返回 `true`；<br>② 本地生成非空 `audit_report.md`、`audit_report.json` 及原理图/PCB PNG 截图。 |
| **M6** | 核心 | **15%** | 原理图与 PCB 规则的原子事务级自动修复闭环 | 1. **原理图修复**：通过 `SCH_SourcePrimitiveComponent.updateAttribute` / `replace`（保留 `Unique ID`）更换正确阻值与高耐压立创基础库器件；通过 `add` + `SCH_SourcePin.getGeometry` + `SCH_SourcePrimitiveWire.add` 自动在无碰撞坐标补全缺失上拉/下拉电阻并连通导线；<br>2. **PCB 联动**：通过 `PCB_Drc.createNetClass` / `overwriteNetRules` 写回加粗电源线宽规则，执行 `importChanges(undefined, true)` 同步变更，调整过远去耦电容位置并调用 `startAutoRouting` 局部重连布线。 | 在 Case 01、02、03 上运行 `circuitguard fix <project.eprj3> --apply`：<br>① 修复后器件参数与补充电路100% 落盘（`waitForPersistReady` 成功）；<br>② 不破坏原有未涉事器件的 `Unique ID` 与整体 PCB 拓扑。 |
| **M7** | 核心 | **10%** | 五重门禁复验与异常冲突自动回滚护栏 | 修复执行后强制运行五重校验：① `lceda-pro format validate`；② `SCH_Drc.check`；③ `PCB_Drc.check`；④ `PCB_Document.getRatlines`；⑤ `SYS_Tool.netlistComparison`。<br>若遇到布线空间死锁导致 DRC 恶化或飞线 `> 0`，必须自动执行 `rollbackCommandGroup` + `.eprj3` 快照回滚并停止写入。 | ① Case 01–03 修复后均满足 **ERC Error = 0、PCB DRC Error = 0、飞线 = 0**；<br>② Case 05A 冲突测试 100% 触发自动回滚，回滚后 `netlistComparison` 差异为 0 且工程目录与运行前逐字节一致。 |
| **M8** | 核心 | **5%** | 开源交付规范与可复现基准案例集 | GitHub 公开仓库包含完整中文 `README.md`、本验收表、保留参赛话题、一键安装指引、≥ 5 个独立 `.eprj3` 测试工程及自动化测试脚本，且有从立项开始的连续开发 Commit/PR 记录。 | 克隆仓库执行 `npm test` / `npm run verify-cases`：<br>① 至少 **5 个测试案例全部可一键运行**；<br>② README 命令与实际 CLI 输出完全一致。 |
| **A1** | 进阶 | **8%** | 三位一体多生态封装（CLI + MCP + `SKILL.md`） | 除独立命令行 `circuitguard` 外，同时封装标准 `circuitguard-mcp`（stdio）以及符合规范的 `SKILL.md`（支持被 Claude Code / Antigravity / Trae / 嘉立创专用 Agent 等宿主直接调用）。 | ① MCP 客户端成功列举并调用全部 12 个审查修复 Tool；<br>② 在至少 2 个不同 Agent 宿主中通过 `SKILL.md` 自然语言触发全闭环通过。 |
| **A2** | 进阶 | **7%** | 多模型厂商横向兼容性实测验证 | 使用**同一代码版本**与**同一组 5 个标准测试案例**，横向接入并实测国内外主流大模型厂商（目标 **≥ 10 家**），每家记录模型准确名称+版本号、运行命令、日志与通过率。 | `benchmarks/multi_model_matrix.md` 与 `benchmarks/logs/` 中完整存档 **≥ 10 家不同厂商**（每家仅计 1 次）在全套案例上的真实通过记录（每家核心案例通过率 100%）。 |

---

## 三、5 个标准可运行测试案例详表（Benchmark Cases）

> **说明**：参赛提交时将在仓库 `examples/` 目录下放置以下 5 个独立 `.eprj3` 工程，供评委与 AI 评审脚本直接运行复现（覆盖“正常修复闭环”、“零误报基线”、“冲突回滚与缺失降级”全场景）。

| 案例 ID | 工程目录名 | 场景类型 | 植入缺陷 / 边界条件 | 运行命令 | 预期量化结果（Machine Assertions） |
| --- | --- | --- | --- | --- | --- |
| **Case-01** | `01_ldo_dcdc_overvoltage` | 正常闭环 | ① `SY8089`（`Vref=0.6V`）反馈电阻误按 `0.8V` 算成 `R1=30k / R2=10k` 导致 `Vout=2.4V` 或反向错配导致 `5.1V` 烧 `3.3V` MCU；② `12V` 输入电容错选 `6.3V` 0805 MLCC | `circuitguard run examples/01_ldo_dcdc_overvoltage --fix` | - 检出 `PWR_FB_OVER_VOLTAGE` & `CAP_DERATING_VIOLATION`<br>- `R_fb` 自动改值使 `Vout = 3.30V ± 2%`<br>- `C_in` 原位保 ID 替换为 `25V` 基础库电容<br>- `ERC Error = 0`，`DRC Error = 0`，`Ratlines = 0` |
| **Case-02** | `02_typec_i2c_power_track` | 正常闭环 | ① Type-C 16P CC1/CC2 悬空未接下拉电阻；② I2C（SDA/SCL）总线漏上拉；③ `VBUS` 走线宽度仅 `6mil`（目标电流 `1.5A`） | `circuitguard run examples/02_typec_i2c_power_track --fix` | - 检出 `TYPEC_MISSING_CC_PD`、`I2C_MISSING_PULLUP`、`PCB_TRACE_CURRENT_UNDERSIZE`<br>- 原理图自动补全 2×`5.1kΩ` + 2×`4.7kΩ` 基础库电阻并连通<br>- PCB 写入 `PWR` 规则（`20mil`）并重布线<br>- `ERC Error = 0`，`DRC Error = 0`，`Ratlines = 0` |
| **Case-03** | `03_level_mismatch_decoupling` | 正常闭环 | ① `5V` 传感器 TX 直连 `3.3V` 非耐压 MCU RX；② 防反接 PMOS 源漏接反；③ MCU 去耦电容 `100nF` 在 PCB 上距 `VDD` 脚 `26mm` | `circuitguard run examples/03_level_mismatch_decoupling --fix` | - 检出 `IO_LEVEL_EXCEED_MAX`、`MOS_BODY_DIODE_REVERSE`、`PCB_DECOUPLING_TOO_FAR`<br>- 修复电平接口与 PMOS 连接方向，PCB 移动去耦电容至距 `VDD ≤ 4mm` 并重连<br>- `ERC Error = 0`，`DRC Error = 0`，`Ratlines = 0` |
| **Case-04** | `04_clean_reference_board` | 正常-零误报基线 | 基于实测通过的 `BREATH-555` 规范增强工程（双 `5.1kΩ` CC、足额耐压电容、合规电源线宽、0 ERC/DRC） | `circuitguard run examples/04_clean_reference_board --fix` | - 致命级（Critical）检出数 `= 0`<br>- 触发“无需修改”分支，`.esch2`/`.epcb2` 修改次数 `= 0`<br>- 修复前后网表 `netlistComparison` 差异 `= 0` |
| **Case-05** | `05a_conflict_rollback` / `05b_unknown_part_offline` | 异常与边界容错 | ① 子工程 A：锁定周围铺铜与极窄通道的 PCB 强制要求电源扩至 `45mil` 引发无法布通与 DRC 违例；<br>② 子工程 B：含无本地参数的私有冷门芯片 `CUSTOM_ASIC_X1`（无网断联模式） | `circuitguard run examples/05a_conflict_rollback --fix --min-pwr-width 45`<br>`circuitguard run examples/05b_unknown_part_offline --audit` | - 子工程 A：自动触发 `rollbackCommandGroup` 与 `.eprj3` 快照回滚，退出提示 `ROLLBACK_SAFE`，回滚后原工程文件零变更；<br>- 子工程 B：器件参数标 `UNKNOWN (Low Confidence)`，严禁幻觉修改 |

---

## 四、提交阶段合规核对清单（Checklist）

- [x] **赛期内新建公开仓库**：GitHub 从第 1 周起保持真实连续 Commit/PR，不临近截止日一次性传成品。
- [x] **必需文档完备**：仓库包含中文 `README.md`、本《目标验收表》、安装步骤、运行命令、各案例预期结果说明。
- [x] **多模型实测存档**：`benchmarks/` 目录下已完整存档同一代码版本（`8b3455d`）、同一组 6 套标准测试工程对 **11 家不同大模型厂商**（66/66 用例 100% 通过）的运行命令、模型版本及输出日志（详见 `benchmarks/multi_model_matrix.md` 与 `benchmarks/logs/`）。
- [x] **演示视频要素**：视频已正式发布于 [Bilibili (BV1NwCbz2EjN)](https://www.bilibili.com/video/BV1NwCbz2EjN/)（`02:18`，1080p），完整包含目标场景、实际操作、正常闭环修复演示、**异常冲突触发回滚演示（`ROLLBACK_SAFE`）**、现有限制与一键复现方法说明。
- [x] **统一参赛话题**：`README.md` 与视频简介完整保留官方规定参赛话题 `#嘉立创EDA AI生态热身赛`（提交前再复核活动页最新话题字符串）。
