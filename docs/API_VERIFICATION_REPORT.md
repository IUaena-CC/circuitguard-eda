# 嘉立创EDA核心 API 实机验证报告（`lceda-pro 4.1.123.e61f456f`）

> **验证时间**：2026-12-05  
> **验证环境**：Windows x64 / `lceda-pro 4.1.123.e61f456f`（`HALF_OFFLINE` 模式）  
> **测试基准工程**：`BREATH-555 呼吸灯`（25 个电子器件、19 个电气网络、45mm×30mm 双层板，ERC=0、DRC=0）  
> **原始脚本与截图目录**：[`scripts/verify-apis/`](../scripts/verify-apis/)
> **说明**：以下一、二节保留 2026-12-05 对 `BREATH-555` 原始导出文件的历史 API 实测证据不做改动；关于测试源码 **`0780eaf`** 将五重门禁首关切换为严格 `format validate` 并通过 8 工程 24 源文件严格校验的后续进展，见文末[第三节补充](#三后续修订补充0780eaf--2026-12-18首关切换严格格式校验)。

---

## 一、总览结论表（6 大核心接口）

| 序号 | 待验证能力 | 核心 API / 命令 | 验证状态 | 一句话工程结论与必须避开的坑 |
| --- | --- | --- | --- | --- |
| **1** | **`.eprj3`/`.esch2`/`.epcb2` 解析与校验** | 直接读取流 + `lceda-pro format validate` | ✅ **可用（有边界）** | `.esch2`（2673行）与 `.epcb2`（2761行）解析 0 错误；`SCH_PAGE` 属性用 **`parentId`** 绑定器件并继承同文件 `DEVICE` 块。`format validate` 对 `.esch2` 严格通过（`nestedOk: true`），但编辑器自身保存的 `.epcb2` 在严格模式下仍会报 4 条 `SCHEMA_REQUIRED`（`PREFERENCE.preferenceConfig` 等），`.epcb2` 校验须配合 `--lenient` 或差分校验。 |
| **2** | **双画布原位高亮定位** | `DMT_EditorControl.generateIndicatorMarkers` / `removeIndicatorMarkers` | ✅ **完全可用** | 在原理图（`0.01 inch`）与 PCB（`mil`）均成功渲染红框、圆圈与点标记并支持清除（见下方截图实证）。前提是必须先成功激活目标文档 Tab，且不能有另一个渲染窗口同时打开同一工程。 |
| **3** | **保 `Unique ID` 原位替换与改参** | `SCH_SourcePrimitiveComponent.replace` / `update` / `updateAttribute` | ✅ **完全可用** | `replace` 将 `C1` 从 `C15850 (10uF)` 原位换为 `C45783 (22uF)` 后，**`Unique ID: "gge4"` 100% 保持不变**且网表 `VBUS`/`GND` 连接完好。`updateAttribute` 仅管显示/位置，`update` 改业务属性时必须剔除 9 个保留键（`Symbol`、`Device`、`Unique ID` 等）。 |
| **4** | **PCB 网络类与线宽规则写回** | `PCB_Drc.getCurrentRuleConfiguration` / `createNetClass` / `overwriteNetRules` | ✅ **完全可用** | 克隆 `Physics.Track.copperThickness1oz`（**单位为 `mm` 而非 `mil`**）创建 `CG_PWR_20MIL`（`min=0.381mm, default=0.508mm`），建类 `CG_TEST_PWR` 并同时设置类条目与 `sub` 条目写回后，`PCB_Drc.check` 立刻检出 **22 条 `Physical Error`**，证明规则实时生效！ |
| **5** | **PCB 原子事务组回滚** | `PCB_Document.beginCommandGroup` / `rollbackCommandGroup` | ⚠️ **局部可用（重要边界）** | 器件移动（`R1` 坐标 `(470,-430)`）与 `drcAfter: true` 可准确回滚，但实测存在两个硬边界：① 增线+移位后线段数 `148 → 150 → 149` 残留 1 段；② **`PCB_Drc.createNetClass` 不受 `rollbackCommandGroup` 回滚**！因此异常回滚必须采取 **“`.eprj3` 工程目录快照恢复 + `rollbackCommandGroup`”双保险**。 |
| **6** | **网表与工程文档对比** | `SYS_Tool.netlistComparison` / `schematicComparison` / `pcbComparison` | ✅ **完全可用** | `netlistComparison` 自对比返回 `[]`（0 差异）；对比空 PCB 返回 13 条结构化差异（`type`/`object`/`net1`/`net2`）。`schematicComparison` 与 `pcbComparison` 均返回 `{ success: true, data }`。 |

---

## 二、各接口详细实测记录

### 1. `.eprj3` / `.esch2` / `.epcb2` 解析与 `format validate`（`v01_eprj3_parse_and_validate.mjs`）
- **实测数据**：
  - `breath-555 呼吸灯.eprj3`：`format: "folder"`，1 Board、1 Schematic、1 Sheet、1 PCB。
  - `sch/Schematic1/p1.esch2`：`2673` 行、`0` 解析错误；包含 `21` 个 `SYMBOL`、`13` 个 `FOOTPRINT`、`21` 个 `DEVICE` 与 `1` 个 `SCH_PAGE` `DOCHEAD` 段。`SCH_PAGE` 内含 `26` 个 `COMPONENT`（25 个电子器件 + 1 个 `Drawing-Symbol_A4` 图框）。
  - `pcb/pcb1_1.epcb2`：`2761` 行、`0` 解析错误；`PCB` 段包含 `25` 个 `COMPONENT`、`20` 个 `NET`、`79` 个 `PAD_NET`、`1` 个 `layerId: 11` 板框 `POLY`。
- **关键结构发现**：
  - `SCH_PAGE` 的 `ATTR` 记录通过 **`parentId`**（而非 `partId`）关联到放置的 `COMPONENT.id`，且未局部覆写的属性（如 `Supplier Part`、`Value`）在图页记录中为 `null`，需根据 `ATTR[key="Device"].value` 回查同文件内对应 `DEVICE` `DOCHEAD` 块的 `META.attributes`。
  - `pcb1_1.epcb2` 中板框的层字段名为 **`layerId`**（值为 `11`），而非 `layer`。
- **`format validate` 实测**：
  - `p1.esch2`：`topOk: true`, `nestedOk: true`, `summary: { error: 0, warning: 1, info: 1 }`。
  - `pcb1_1.epcb2`：`topOk: true`, `nestedOk: false`, `summary: { error: 4, warning: 3, info: 1 }`（4 个 `SCHEMA_REQUIRED` 来自编辑器保存的 `PREFERENCE.preferenceConfig` 与 `PRIMITIVE.display`）。

### 2. 双画布原位高亮定位（`v02_indicator_markers.js`）
- **实测返回**：`schGen: true`, `schRemoved: true`, `pcbGen: true`, `pcbRemoved: true`。
- **实测截图证据**：
  - 原理图（`0.01 inch` 坐标系）高亮 `J1` 与 `U1`：![原理图高亮标记](../scripts/verify-apis/screenshots/v02_sch_markers.png)
  - PCB（`mil` 坐标系）高亮 `J1` 与 `U1`：![PCB 高亮标记](../scripts/verify-apis/screenshots/v02_pcb_markers.png)
- **关键使用注意**：多窗口并发打开同一工程时，第二窗口的 `openDocument` 会因工程锁返回 `waitForDocumentReady = false`；Agent 必须确保单工程单活跃会话。

### 3. 保 `Unique ID` 原位替换与属性更新（`v03_source_replace_update.js`）
- **实测过程**：
  1. 初始 `C1`：`primitiveId: "ec66298f23cf2d00"`, `Unique ID: "gge4"`, `Supplier Part: "C15850"`, `Value: "10uF"`。
  2. 调用 `sch_SourcePrimitiveComponent.replace` 替换为 `C45783`（22uF 25V 0805）并等待 `waitForPersistReady` + `waitForAllDocsConsistent`：
     - `uniqueIdPreserved: true`（仍为 `"gge4"`）；
     - `supplierPart: "C45783"`, `value: "22uF"`；
     - `Protel2` 网表确认 `VBUS` 与 `GND` 网络均保留 `C1-1 CL21A226MAQNNNE` / `C1-2 CL21A226MAQNNNE`。
  3. 调用 `updateAttribute`（`updAttrOk: true`）与 `update`（剔除 9 个保留键后写入 `Comment: "CG_TEST_COMMENT"`，`updOk: true`, `commentWritten: true`）。
  4. 还原为 `C15850` 后验证 `Unique ID: "gge4"`、`Value: "10uF"` 完好。

### 4. PCB 网络类与线宽规则写回（`v04_pcb_drc_rules.js`）
- **实测过程**：
  1. 读取 `getCurrentRuleConfiguration()`：确认 `config.Physics.Track.copperThickness1oz` 的 `unit` 为 **`"mm"`**（`form.data["1"] = { minValue: 0.127, defaultValue: 0.254, maxValue: 2.54 }`）。
  2. 新增规则 `CG_PWR_20MIL`（`minValue: 0.381`, `defaultValue: 0.508`, `maxValue: 2.54`，对应 `15mil / 20mil / 100mil`）并调用 `overwriteCurrentRuleConfiguration`（`cfgWritten: true`）。
  3. 调用 `createNetClass('CG_TEST_PWR', ['VBUS'], ...)`（`ncCreated: true`），在 `getNetRules()` 返回数组中**同时修改 `netClass` 条目及其 `sub` 成员的 `Track` 字段为 `'CG_PWR_20MIL'`**，调用 `overwriteNetRules`（`netRulesWritten: true`）。
  4. 运行 `pcb_Drc.check(true, false, true)`：`drcDuringPassed: false`，捕获 **`Physical Error` 22 处**（准确命中原有的 10mil `VBUS` 走线）。
  5. 删除测试网络类并恢复原规则后，`drcAfter: true`。

### 5. PCB 原子事务组回滚边界（`v05_command_group_rollback.js`）
- **实测数据**：
  - 事务前：`R1` 位于 `(470, -430)`，顶层直线数 `148`，`drcBefore: true`。
  - 事务内：将 `R1` 移至 `(670, -520)` 与 `U1` 重叠并创建 25mil 冲突导线，此时 `lines: 150`, `drcDuring: false`。
  - 调用 `rollbackCommandGroup(groupId)` 后：`rollbackOk: true`，`R1` 精确回到 `(470, -430)`，`drcAfter: true`，**但 `lines` 为 `149`（残留 1 条线段）**。
  - 规则回滚探针：`createNetClass('CG_RB_PROBE', ['VBAT'])` 在 `rollbackCommandGroup` 后 **`netClassUndoneByCommandGroup: false`**（未被撤销）。
- **架构落地指导**：CircuitGuard 在执行修复事务前，**必须同时在磁盘层创建 `.eprj3` 目录增量快照**；一旦门禁失败，优先通过 `rollbackCommandGroup` 撤回内存操作，若规则或图元存在残留则关闭当前文档/会话并从 `.eprj3` 快照恢复，确保 100% 逐字节零损坏。

### 6. 网表与工程文档对比（`v06_comparison.js`）
- **实测数据**：
  - `netlistComparison(pcbUuid, pcbUuid)`：`selfNetlistDiffCount: 0`。
  - `netlistComparison(pcbUuid, emptyTempPcbUuid)`：`crossNetlistDiffCount: 13`，每项含 `{ type, object, net1, net2 }`。
  - `schematicComparison(schUuid, emptyTempSchUuid)`：`success: true`（返回 116 条图元级对比键）。
  - `pcbComparison(pcbUuid, emptyTempPcbUuid)`：`success: true`（返回 `{ totalIdsMap, abnormalIdMap, comparisonResultMap, workerId }`）。

---

## 三、后续修订补充（`0780eaf` · 2026-12-18）：首关切换严格格式校验

> 上述一、二节记录的是 2026-12-05 对编辑器原生导出 `BREATH-555` 文件的早期探针结论，按原样保留作为历史证据。

- **五重门禁首关升级**：在测试源码 **`0780eaf`** 中，五重门禁第一关（`src/fixer/verifier.ts`）已由原先的 `--lenient true` **正式切换为严格 `format validate`**（默认 `lenient: false`，不跳过 Schema 必填项检查）。
- **基准样例字段补齐方式**：对仓库全部 8 套基准工程源文件，按各样例同层已有的 `ALL.display` 补齐 `DRC`、`PROHIBITEDREGION`、`PARTITION` 的 `display` 字段，并补齐现有空串 `preferenceConfig`（仅补齐格式结构必填项，未改动电气拓扑或器件参数）。
- **严格校验实机结果**：运行 `npm run verify:strict` 对全部 **8 套基准工程、24 个源文件（8 `.esch2` + 8 `.epcb2` + 8 `.epan2`）** 完成严格校验，结果 **全部通过（`0` 错误、`19` 警告、`16` 信息）**，机器可读证据存档于 [`docs/reports/strict-0780eaf.json`](reports/strict-0780eaf.json)。
