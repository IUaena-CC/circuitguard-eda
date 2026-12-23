# 《CircuitGuard》立项申报书：面向嘉立创EDA的跨手册深度语义审查、画布定位与事务级自动修复 Agent

> 本文保留立项目标。当前 Case-01 保留电容转人工复核，Case-05A 使用 45 mil。请以[当前验收表](../docs/ACCEPTANCE.md)与[最新同版模型实测（89387b4）](../benchmarks/89387b4/README.md)为准。

> **参赛话题**：`#嘉立创EDA AI生态热身赛` ｜ `#嘉立创EDA CLI API AI硬件开发工具生态热身赛`  
> **参赛赛道**：AI Agent 赛道  
> **作品形式**：独立 Agent CLI（`circuitguard`） + MCP Server（`circuitguard-mcp`） + 多平台通用 `SKILL.md` 三位一体  
> **建议开源仓库**：`circuitguard-eda`（赛期内新建 GitHub 公开仓库，全程保留真实连续的 Commit 与 PR 记录）  
> **技术栈**：TypeScript / Node.js 全栈同构（直接驱动 `lceda-pro` CLI 及内置 JS 运行时）

---

## 一、项目概览与立项动机

### 1.1 一句话定位
**CircuitGuard** 是一款深度接入 **嘉立创EDA专业版 CLI（`lceda-pro` / `easyeda-pro`）** 与 **`.eprj3` 文件夹化工程源码** 的硬件防烧板 Copilot。它能在用户打样或下单 SMT 前，联合解析工程拓扑、立创元器件属性与芯片 Datasheet 电气约束，精准揪出常规 ERC/DRC 无法发现的**跨手册语义隐患与版图物理裕量缺陷**，在 EDA 画布上**原位红框高亮定位**，并在**原子事务与回滚护栏**保护下自动完成原理图改参/替料、PCB 规则写回与局部重连闭环。

### 1.2 为什么现有 ERC/DRC 不够用？（痛点与工程价值）
嘉立创EDA内置的 `SCH_Drc` 与 `PCB_Drc` 非常擅长捕获**语法级与几何级**错误（如引脚悬空、网络单端、导线间距 `< 6mil`），但对**跨器件电气语义与物理裕量**无能为力。导致大量电子工程师、学生及开源硬件作者“ERC=0、DRC=0 却首板烧毁或无法点亮”的高频真凶包括：

| 痛点类别 | 典型“致命翻车”场景 | 为什么常规 ERC/DRC 查不出 | CircuitGuard 的解法 |
| --- | --- | --- | --- |
| **电源树算术错误** | DC-DC / LDO 反馈分压电阻算错（如按 `0.8V` 基准算却用了 `0.6V` 基准芯片），输出变成 `4.4V` 直接击穿 `3.3V` MCU | 网表连通完全合法，电阻封装也正确 | 解析芯片 `Vref` 规格 + 图拓扑提取 `R_top/R_bot` 实算 `Vout`，核验与下游负载供电区间是否冲突，并自动替换精确阻值基础库电阻 |
| **跨电压域直连** | `5V` 串口/传感器 TX 直接连入仅 `3.3V` 耐压（非 5V-Tolerant）的 MCU GPIO，导致倒灌烧毁 | 电气连接合法，无悬空脚 | 识别两端器件供电轨与引脚绝对最大耐压参数，检出超压风险并高亮定位，给出限流/分压/电平转换修复方案 |
| **接口与总线漏配** | I2C 开漏总线漏接上拉电阻；Type-C 受电端 CC1/CC2 漏接双 `5.1kΩ` 下拉导致 C-to-C 线无 5V 输出；芯片使能/复位脚误悬空 | I2C 双线各自连通多颗芯片故无单端报警；Type-C CC 脚被标为 NC 后 ERC 静默通过 | 基于接口协议状态机检测总线/CC/EN 必备外围，一键通过 `SCH_Source*` 在原理图补全 `5.1kΩ` / `4.7kΩ` 基础库器件并精准布线连通 |
| **降额与极性隐患** | `12V` 输入端误用耐压仅 `6.3V` 的 X5R 电容；防反接 PMOS 源漏接反导致体二极管常通失效；锂电充电电流设置超标 | 电容/MOS 符号管脚连通即算合格，不管额定耐压与体二极管方向 | 结合网络工作电压与电容 `Voltage Rating` 校验 `≥ 1.5x` 降额，检出后**保 `Unique ID` 原位替换**同封装高耐压立创基础库器件 |
| **跨原理图-PCB 物理失效** | 高速芯片去耦电容在 PCB 上距 `VDD` 引脚高达 `25mm`；`2A` 电源主干道走线仅 `6mil` 发热严重 | 传统 DRC 默认全局线宽不区分大电流网络，且不检查原理图去耦意图与 PCB 实际坐标间距 | 关联 `.esch2` 与 `.epcb2`（及 `PCB_Primitive*` 坐标），实测焊盘欧氏距离与 IPC-2221 / IPC-2152 载流线宽，调用 `PCB_Drc.createNetClass` 写回加粗规则并触发局部重连 |

### 1.3 目标用户与高频使用场景
- **电子工程师 / 硬件创客**：打样前最后一道“AI 原理图 + PCB 联合 Review”，30 秒内生成可核验的红黄风险清单并在编辑器内一键定位。
- **嵌入式开发者 / 开源复刻玩家**：拿网上的开源 `.eprj3` 工程准备改版或投产前，先用 CircuitGuard 扫描缺漏与降额陷阱，防止“照着开源图打样却翻车”。
- **高校电子竞赛 / 毕设团队**：配合多厂商模型与 `SKILL.md`，边画图边用自然语言执行“帮我检查电源和 Type-C 接口是否安全，有问题直接按立创基础库帮我改好”。

---

## 二、系统架构与嘉立创EDA深度接入方案

### 2.1 整体架构图（`flowchart TD`）

```mermaid
flowchart TD
    A["输入：本地 .eprj3 工程目录 + 用户意图"] --> B["工程与环境探针 (lceda-pro doctor / mode query / open)"]
    B --> C["多源采集与硬件语义图构建器 (HSG Builder)"]
    C1["直接解析 .eprj3 / .esch2 / .epcb2 JSON 记录流"] --> C
    C2["调用 eda.lib_Device.search / getByLcscIds 补全立创属性"] --> C
    C3["Datasheet 参数提取与本地规格知识库"] --> C

    C --> D["确定性工程审查内核 (5 大规则求解器)"]
    D --> D1["1. 电源树分压/LDO/充电电流核算"]
    D --> D2["2. 跨电压域与绝对最大耐压匹配"]
    D --> D3["3. 总线/Type-C/复位外围完整性检查"]
    D --> D4["4. 电容降额与功率管极性校核"]
    D --> D5["5. 跨端 PCB 去耦距离与载流线宽几何分析"]

    D --> E["结构化问题清单 (JSON + 证据链 + 数学推导)"]
    E --> F["画布原位可视化高亮 (generateIndicatorMarkers + 截图导出)"]
    E --> G["多模型推理与修复规划层 (适配 10+ 厂商 / MCP / SKILL.md)"]

    G --> H["原子事务执行引擎 (Snapshot + beginCommandGroup)"]
    H --> H1["原理图修复: SCH_SourcePrimitiveComponent.update/replace/add + Wire.add"]
    H --> H2["规则写回: PCB_Drc.createNetClass / overwriteNetRules + importChanges"]
    H --> H3["局部布线同步: startAutoRouting / 覆铜重建"]

    H1 & H2 & H3 --> I["多重闭环门禁验证"]
    I --> I1["format validate + SCH_Drc.check + PCB_Drc.check + getRatlines"]
    I --> I2["SYS_Tool.netlistComparison 前后变更等价审计"]

    I1 & I2 -- "通过 (ERC=0, DRC=0, 飞线=0)" --> J["waitForPersistReady + save() + 交付对比报告/制造包"]
    I1 & I2 -- "冲突或恶化" --> K["自动触发 rollbackCommandGroup + .eprj3 快照回滚并输出人工建议"]
```

### 2.2 紧贴 `lceda-pro 4.1.123` 实测能力的四大技术设计要点

经过本机 `lceda-pro 4.1.123.e61f456f` 全量 API 摸底与 `BREATH-555` 工程实战验证，本方案刻意避开仅私有化版本可用的限制，全部构建在**实测稳定可用的官方接口**之上：

1. **为什么不做“只靠提示词裸写 JS”？（确保多模型 100% 稳定）**
   - 如果直接让不同大模型自由生成复杂的 `eda.*` 脚本，中小模型极易在异步屏障、坐标换算、保留键冲突（如向 `SCH_SourcePrimitiveComponent.add` 的 `properties` 传入 `Unique ID` 导致 `PARAM_INVALID`）上反复失败。
   - **CircuitGuard 采用“确定性 EDA 原子工具层（TypeScript/Node.js） + 标准 Tool/MCP 协议”架构**：底层工具封装好引脚几何推导（`SCH_SourcePin.getGeometry`）、双屏障等待（`waitForPersistReady` + `waitForAllDocsConsistent`）、`--code-file -` 管道防 32KB 截断与中文路径转义、以及 `.eprj3` 行记录解析。**大模型只需专注语义推理、规格核验与工具编排**，从而用同一代码版本在 10 余家不同厂商模型上稳定跑通。

2. **原理图保身份原位修复与精准布线**
   - 替换高耐压电容或精确阻值电阻时，严禁粗暴删建器件（会导致 `gge<N>` 唯一 ID 变更，丢失与 PCB 封装的关联）；优先调用 `eda.sch_SourcePrimitiveComponent.updateAttribute` 修改参数，或调用 **`eda.sch_SourcePrimitiveComponent.replace`** 执行容差内的原位器件替换，最大程度保护现有 PCB 布局。
   - 补齐缺失的上拉/下拉电阻（如 Type-C CC `5.1kΩ`、I2C `4.7kΩ`）时，先通过 `eda.lib_Device.search` + `getByLcscIds` 优选**立创基础库（Basic Part）**，再用 `eda.lib_Symbol.getGeometry` 与 `eda.sch_SourcePin.getGeometry` 自动计算无碰撞放置坐标和正交引线端点，避免几何重叠或斜线报错。

3. **公开桌面版下的跨端 PCB 版图分析与规则写回（绕开私有化 `PCB_Dfm` 限制）**
   - 实测确认 `PCB_Dfm.checkDfm` 在当前公开版 `4.1.123` 中仅限企业私有化构建可用。因此，CircuitGuard 不依赖 `PCB_Dfm`，而是**直接解析 `.epcb2` JSON 记录流并结合 `eda.pcb_PrimitiveComponent.getAll` / `getAllPinsByPrimitiveId` / `eda.pcb_PrimitiveLine.getAllPrimitiveId` 获取焊盘与导线精确坐标（`mil`）**，确定性地计算：
     - ① 去耦电容焊盘到目标 IC `VDD/VCC` 焊盘的最近曼哈顿/欧氏距离（判定是否超过 `5mm / 200mil` 阈值）；
     - ② 电源网络（根据估算负载电流与 IPC-2221 / IPC-2152 1oz 外层温升公式）实际最细线段宽度是否达标。
   - 修复时，通过 **`eda.pcb_Drc.createNetClass` 与 `eda.pcb_Drc.overwriteNetRules`** 将加粗后的线宽约束直接写回 PCB 规则系统，调用 `eda.pcb_Document.importChanges(undefined, true)` 同步原理图增量改动，必要时调用 `startAutoRouting` 完成局部重连并重建铜皮。

4. **双层事务护栏与可视化原位定位**
   - **画布定位**：调用 `eda.dmt_EditorControl.generateIndicatorMarkers`（支持原理图 `0.01inch` 与 PCB `mil` 双画布点/圆/矩形高亮框），让用户在打开的嘉立创EDA界面中一眼看到风险元件与具体引脚。
   - **事务护栏**：修改前建立 `.eprj3` 工程目录级增量快照，并在 PCB 侧开启 `eda.pcb_Document.beginCommandGroup`；修复后自动串联 `lceda-pro format validate`、`eda.sch_Drc.check(true, false, true)`、`eda.pcb_Drc.check(true, false, true)`、`eda.pcb_Document.getRatlines` 及 `eda.sys_Tool.netlistComparison` 进行“五重审计”。**一旦出现新的 ERC/DRC Error 或飞线增加且自动消解失败，立即执行 `rollbackCommandGroup` + `.eprj3` 回滚，绝不破坏用户原工程。**

---

## 三、正常场景与异常场景验收样例（核心闭环设计）

### 3.1 正常场景验收样例（检出 → 定位 → 修复 → 闭环通过）

| 样例编号 | 场景名称 | 输入工程特征（预设真实工程缺陷） | 预期检出与修复动作 | 硬性验收判据 |
| --- | --- | --- | --- | --- |
| **Case-01** | **电源树反馈分压算错 + 电容耐压不足** | `AMS1117-ADJ` 或 `MT3608`/`SY8089` 电源电路中反馈电阻比值配错导致输出达 `5.1V`（下游为 `3.3V` MCU），且 `12V` 输入端滤波电容错选 `6.3V` 耐压 0805 电容 | 1. 算式推导实际输出 `5.1V > 3.6V`（危及 MCU）；2. 判定 `12V > 6.3V * 0.8` 耐压违规；3. 画布红框高亮 `U_REG`、反馈电阻及 `C_IN`；4. 原位替换为精确分压电阻（输出修正至 `3.30V ±2%`）与 `25V` 耐压基础库电容 | ① 问题检出率 100%；② 修复后计算 `Vout ∈ [3.23V, 3.37V]`；③ `SCH_Drc` Error = 0；④ `netlistComparison` 仅出现预期的器件料号变更，无多余断线 |
| **Case-02** | **Type-C 漏 CC 下拉 + I2C 漏上拉 + 大电流线过细** | Type-C 16P 接口 CC1/CC2 误标 NC；MPU6050/OLED I2C 总线未接上拉；`VBUS/5V` 主供电网络 PCB 仅走 `6mil` 细线（设定负载 `1.5A`） | 1. 检出 Type-C 无法从 C-to-C 诱骗 5V；2. 检出 I2C 缺乏上拉；3. 检出 `VBUS` 线宽 `< 20mil`；4. 取消 CC 引脚 NC 标记，放置 2 颗 `5.1kΩ` 与 2 颗 `4.7kΩ` 基础库电阻并正交连线；5. 写入 `PWR` 网络类 `20mil` 规则并同步重布线 | ① 原理图新增器件均成功落盘并连通对应网络；② `SCH_Drc` Error = 0；③ PCB `getRatlines` = 0 且 `PCB_Drc` Error = 0；④ 导出 `VBUS` 最小线宽 ≥ `20mil` |
| **Case-03** | **跨电压域直连 + 去耦电容版图过远 + 器件极性反接** | `5V` 供电芯片 UART TX 直连 `3.3V` 非 5V 耐压 MCU RX；防反接 PMOS 漏源极接反；MCU 旁 `100nF` 去耦电容被摆放在板卡另一端距 `VDD` 脚 `> 25mm` | 1. 检出 `5V → 3.3V` 电平过压风险与 PMOS 体二极管导通失效；2. 从 `.epcb2` 实测去耦距离 `> 25mm` 报警；3. 画布双端高亮定位；4. 自动插入电阻分压/限流保护或调换 PMOS 引脚连线，并在 PCB 侧将去耦电容重定位至距 `VDD` 焊盘 `≤ 4mm` 内并局部重连 | ① 三类跨器件/跨端隐患全部命中；② 修复后去耦电容距 `VDD` 焊盘 `≤ 4mm`（`≤ 157mil`）；③ `PCB_Drc` Error = 0、飞线 = 0 |

### 3.2 异常与边界场景验收样例（零误报、事务回滚与离线降级）

| 样例编号 | 场景名称 | 输入边界 / 异常条件 | 预期安全处理与容错行为 | 硬性验收判据 |
| --- | --- | --- | --- | --- |
| **Case-04** | **完全合格基线板（零误报护栏）** | 导入已完整验证通过的规范参考板（如双 `5.1kΩ` CC、正确反馈分压、25V 电容、合理去耦与 0 DRC 的 `BREATH-555` 增强板） | 完成全量五维扫描后，确认无任何致命（Critical/Error）电气隐患，**不触发任何无意义的写操作或器件替换** | ① Critical 级误报数 = **0**；② 工程文件哈希/网表与修复前 100% 一致（零篡改） |
| **Case-05** | **规则冲突强制回滚 + 缺失手册优雅降级** | 子场景 A：对一块空间极度拥挤且锁定周边器件的 PCB，强制要求将电源线宽扩至 `40mil` 导致通道无法布通并引发 DRC 违例；<br>子场景 B：工程中包含冷门无公开参数私有芯片，且运行环境处于离线状态 | 子场景 A：门禁检测到 `PCB_Drc` 出现新 Error 或飞线 `> 0`，**立即调用 `rollbackCommandGroup` 与 `.eprj3` 快照回滚**，恢复原工程并给出“建议扩大局部区域或升级 4 层板”的人工决策建议；<br>子场景 B：不编造芯片耐压参数，标记为 `UNKNOWN / 待人工确认（Confidence: Low）`，跳过自动修改该器件周边电路 | ① 子场景 A 触发回滚后，工程文件与执行前完全一致（`netlistComparison` 差异为 0，原 DRC 状态未恶化）；② 子场景 B 严禁出现幻觉参数写入 `.esch2` |

---

## 四、多模型接入与十余家厂商兼容性设计

针对专家评审中 **“使用同一作品版本和同一组测试样例验证不同厂商，实测通过越多兼容性加分越多”** 的规则，CircuitGuard 在架构设计上做出专门优化：

1. **统一 OpenAI-Compatible Tool Calling + MCP 双接口**：通过标准 JSON Schema 暴露 12 个确定性硬件审查/修复原子工具（如 `inspect_project_hsg`、`query_lcsc_specs`、`extract_datasheet_constraints`、`run_electrical_audit`、`highlight_eda_markers`、`export_visual_audit_report`、`plan_auto_fixes`、`apply_atomic_autofix`、`verify_five_gates`、`diff_project_netlists`）。无论底层切换哪家模型，模型只需要做“推理判断 + 传参调用工具”，不直接手拼脆性脚本。
2. **模型无关的结构化输出约束与容错重试**：对不支持严格 `response_format` 的模型自动降级为正则提取 + Schema 校验重试；提供统一 Runner 脚本 `npm run bench -- --providers all --cases all`，一键对同一套 5 个测试工程依次跑完所有模型并自动生成可复现实验日志与得分对比矩阵。
3. **计划实测覆盖（≥ 10 家厂商）**：
   - 海外厂商：OpenAI（GPT 系列）、Anthropic（Claude 系列）、Google（Gemini 系列）
   - 国内厂商：DeepSeek、阿里云通义千问（Qwen）、智谱 AI（GLM）、字节跳动（Doubao）、月之暗面（Kimi）、MiniMax、百度文心（ERNIE）或本地开源模型（Ollama / Qwen-Coder）
   - 同步提供 `SKILL.md`，确保可直接被 **Claude Code、Antigravity、Trae、Codex、嘉立创官方专用 Agent** 原生加载使用。

---

## 五、研发里程碑计划（2026-12-05 至 2027-02-12）

| 周期 | 阶段目标 | 核心可验证交付物（对应 GitHub 连续 Commit） |
| --- | --- | --- |
| **第 1–2 周**（12.05–12.18） | 基础设施与 `.eprj3` 语义图底座 | 完成 TypeScript 项目骨架、`lceda-pro` CLI/MCP 双向驱动封装（含 Windows 管道与双屏障等待）、`.esch2`/`.epcb2` 解析器及硬件语义图（HSG）导出 |
| **第 3–4 周**（12.19–01.01） | 立创参数库与五大审查求解器 | 完成立创库检索缓存、芯片参数结构化提取（内置常见 50+ 电源/MCU/接口芯片库 + 手册解析器）、五大审查引擎与画布高亮标记 `generateIndicatorMarkers` |
| **第 5–6 周**（01.02–01.15） | 原子事务修复引擎与 PCB 联动 | 完成 `SCH_Source*` 保 ID 修复与补器件自动正交连线、`PCB_Drc` 规则写回、`importChanges` 联动与五重门禁/回滚机制 |
| **第 7 周**（01.16–01.22） | 三位一体封装与多模型横向基准 | 打包 `circuitguard` CLI、`circuitguard-mcp` MCP Server 与多平台 `SKILL.md`；构建 5 个标准 `.eprj3` 测试工程并完成 ≥10 家模型横向实测 |
| **第 8 周**（01.23–01.31） | 社区开源试用与实战调优 | 在开源硬件社区开放试用，征集 ≥ 3 份真实用户的开源 `.eprj3` 工程进行实测体检与 Bug 修复，沉淀社区反馈记录 |
| **第 9–10 周**（02.01–02.12） | 验收封板与视频交付 | 逐条对照《目标验收表》跑通自动化验收脚本、完善中文 README 与演示案例文档、录制高质量实战与异常回滚演示视频并正式提交 |
