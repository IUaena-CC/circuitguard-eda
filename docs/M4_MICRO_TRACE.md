# M4 Case-02 微线段差异根因、实测证据与生成器窄化守卫报告

> 本文档仅记录 CircuitGuard M4 量化验证中 Case-02（`02_typec_i2c_power_track`）单个 `0.01 mil` 退化微线段 `9fc03f4a8f7c0b06` 的已证实实测现象、等价性验证结论、生成器审查意见与适用边界。原始实测证据由主智能体核对并另行归档。

## 1. 问题定位与几何事实

在初次 M4 实测中，CircuitGuard 离线 HSG 解析 Case-02 磁盘文件 `examples/02_typec_i2c_power_track/pcb/pcb1.epcb2` 得到 **88** 条铜层走线，而嘉立创 EDA 专业版原生 API 返回 **87** 条（Case-03 全板 98/98 完全一致）。唯一差异为非目标网络 `I2C_SDA` 上的一条微线段：

| 字段 | 实测值 |
| --- | --- |
| Primitive ID / Ticket | `9fc03f4a8f7c0b06`（`ticket: 2593`） |
| 网络 / 层 / 线宽 / 锁定 | `I2C_SDA` / Layer `1`（顶层）/ `10 mil`（`0.254 mm`）/ `locked: false` |
| 磁盘端点（mil） | `(1354.9966, -257.6493)` → `(1354.9966, -257.6393)` |
| 欧氏长度 | `0.01 mil`（`0.000254 mm`） |
| 所在焊盘 | `U2.5`（`net: I2C_SDA`, Layer `1`, `OVAL 23.2 × 70.9 mil`, 中心 `(1355, -257.6)`, `rotation: 0`） |
| 相对焊盘位置 | 两端点距 `U2.5` 中心均 `< 0.05 mil`，距焊盘外边界 `~11.55 mil`（完全位于焊盘安全内部） |
| 相连活动铜线 | 仅起点 `(1354.9966, -257.6493)` 与活动线段 `77624796c8ba4284`（`I2C_SDA`, Layer `1`, `102.6497 mil`, `(1457.6463, -257.6493) → (1354.9966, -257.6493)`）终点重合；终点 `(1354.9966, -257.6393)` 无其他连线，属焊盘内部死端微残段（dead-end stub） |

## 2. 已证实的真实实测证据（仅限观测环境）

以下结论均在 **Windows + Node.js v24.15.0 + 嘉立创 EDA 专业版 CLI `4.1.123`**（`isClient: true`，原生坐标单位 `mil`）真实运行环境中测得：

1. **4.1.123 内核长度截断阈值（正交 + 对角探测）**
   - 欧氏长度 `<= 0.1 mil` 的 `LINE` 在 `4.1.123` 原生 API 中被丢弃；
   - 欧氏长度 `>= 0.1001 mil` 的 `LINE` 被保留；
   - 正交与对角方向探测结果一致，符合欧氏长度判定。
2. **磁盘残留 vs 原生 API 不可见**
   - 原版 Case-02 保存并重开后，磁盘 `.epcb2` 仍保留 `9fc03f4a8f7c0b06`（88 条 `LINE`）；
   - 原生 `eda.pcb_PrimitiveLine.getAll()`、`getAllPrimitiveId()` 与 `get('9fc03f4a8f7c0b06')` 均不含该 ID（87 条活动 `LINE`）。
3. **删除唯一微段后的等价性双人核验**
   - Antigravity 实测对照：删除该唯一行后，其余 **87** 条活动铜线逐字段一致；PCB DRC 为 `[]`（0 违规）；飞线为 `0`；Protel2 网表 SHA-256 为 `cd12267d0d66a6c78e7703b8f79fcca3465bfd1654d3c5af8d589e1c04dad974`（删除前后完全一致）。
   - Codex 独立核对两份工程：ERC、DRC、覆铜、飞线、严格格式校验、Case-02 原有 3 项语义缺陷（`TYPEC_MISSING_CC_PD`、`I2C_MISSING_PULLUP`、`PCB_TRACE_CURRENT_UNDERSIZE`）、其他全部铜线及 pin-net 映射完全一致；独立候选 M4 测量达到 `strictBoardParity=true`（Case-02 最大误差 `0.0014 mm`，Case-03 最大误差 `0.0042 mm`，均 `< 0.1 mm`）。
4. **主仓合入状态**
   - 主仓提交 `93d9f89` 已合入 `examples/02_typec_i2c_power_track/pcb/pcb1.epcb2` 单行删除及 `tests/measure-m4.test.mjs` 回归用例（同时覆盖标准化后 `strictBoardParity=true` 与重注入 `9fc03f4a8f7c0b06` 时 `strictBoardParity=false` + 自动 `get(id)` 探测）。

## 3. 生成器方案审查：为何拒绝全局清理，以及 Case-02 窄化守卫

### 3.1 为何拒绝全局 `pruneAbsentMicroSegments`（判定过宽）

前代理提议在基准生成器中全局遍历所有样例、仅判定“任一端点连接同网络走线”即删除短段。审查本仓现有基准工程即发现直接反例（`examples/01_ldo_dcdc_overvoltage/pcb/pcb1.epcb2`）：

| 样例 | Primitive ID | 网络 / 层 | 长度（mil） | 实际拓扑位置 | 全局规则风险 |
| --- | --- | --- | ---: | --- | --- |
| Case-01 | `932f869c1617783e` | `VDD_MCU` / L1 | `0.007071` | 距最近焊盘 `107.3 mil`（开放走线区），两端分别连接 `52f5f9197a324065` 与 `be49fbd9efdc957e` / `eb9fbe782dfcad80` | **非焊盘内微残段**，而是 T 型走线桥接段；删除会在开放走线顶点间制造 `0.007 mil` 拓扑间隙 |
| Case-01 | `6f815008c17cbd9a` | `VIN_12V` / L1 | `0.010000` | 起点连 `e8669bb116521892`，终点连 `88ce520ecbd07883` 与 `51adfa87fc83e6fd` | **多分支桥接段**（非死端 stub），且位于未独立验证删除等价性的电源网络上 |

此外，仅检查“任一端点连同网络线”在逻辑上甚至可能误删“一端连走线、另一端才接触焊盘边缘”的短连接段。因此**拒绝**全局清理，也**绝不**将任何自动删段逻辑扩展至 `src/` 生产代码或任意用户工程。

### 3.2 `generate_cases.mjs` 中的 Case-02 窄化 fail-closed 守卫

为仅覆盖已证实的 Case-02 生成器场景，本仓在 `scripts/build-benchmarks/micro-segment-guard.mjs` 中实现纯函数守卫 `pruneVerifiedCase02PadMicroSegments`，并在 `scripts/build-benchmarks/generate_cases.mjs` 中**仅对 `case02`** 显式开启（`case01`、`case03`、`case05a`、`case05b` 均不启用）。必须**同时**满足以下全部条件才会删除，任一条件不满足即 fail-closed（删除 0 行）：

1. **样例、版本与白名单隔离**：
   - 仅 `caseSlug === 'case02'`，仅允许 `netName === 'I2C_SDA'`（显式排除缺陷目标网络 `VBUS`）、已证实焊盘 `U2.5` 与已证实焊盘形状 `OVAL`；
   - **强制校验 `editorVersion`**：仅放行已实测的 `4.1.123`（含明确同版本 build 后缀如 `4.1.123.0` / `4.1.123+build`），缺失、未知或其他版本（如 `4.1.122`、`4.1.124`、`4.1.1230`、`5.0.0`）一律 fail-closed 不删。
2. **生成健康前提**：`drcPassed === true` 且 `ratlineTotal === 0`。
3. **原生列表缺席证明**：要求同时提供 `eda.pcb_PrimitiveLine.getAll()` 与 `getAllPrimitiveId()` 的非空一致集合，且候选 ID **同时不存在于两者**（若提供 `get(id)` 探测结果，亦必须确认未返回对象）。
4. **单板异常上限**：全板原生缺席铜线段总数 `<= 1`（`maxTotalAbsentLines = 1`），拟删除数 `<= 1`。
5. **记录几何属性**：未删除、未锁定（`locked === false`）、铜层、`width > 0`、欧氏长度 `<= 0.1 mil`。
6. **同一凸焊盘精确内缩安全区包含（含完整铜线宽度与圆帽）**：
   - 按 `pad.rotation` 转换至焊盘局部坐标系，使用精确解析凸内缩（Minkowski erosion `P ⊖ B(r)`），仅支持具备精确内缩边界的凸形（Case-02 策略默认仅允许已证实的 `OVAL`；几何工具另支持精确 `RECT` / `CIRCLE`；**拒绝**无精确椭圆内缩的 `ELLIPSE` 以及 `POLYGON` / 未知形状，避免近似边界越界）；
   - 候选端点的内缩边距强制为 `inwardMarginMil = width / 2 + 2.0 mil`（Case-02 `10 mil` 宽线对应 `7.0 mil` 内缩，`U2.5` `23.2 × 70.9 mil` `OVAL` 允许半径 `4.6 mil`，而实测 `9fc03f4a8f7c0b06` 距中心 `< 0.05 mil`）。由于凸焊盘内缩区仍为凸集，两端点均落入 `P ⊖ B(width/2 + 2.0)` 即可保证**整条被删铜线本体及两端圆帽**完全位于焊盘内部且距焊盘外缘仍有 `>= 2.0 mil` 安全裕度（例如端点距外缘仅 `2.0 mil`、线宽 `10 mil` 会伸出焊盘 `3.0 mil` 的情况会被严格拒绝）。
7. **同网络同层已连接活动铜线 & 非桥接证明**：
   - 必须存在至少一条**原生列表在册**的同网络同层活动走线（长度 `> 0.1 mil`），其端点在 `<= 0.001 mil` 内连接至微线段的一端；
   - 微线段必须为**死端残段**（仅一端连接活动走线，另一端无活动走线连接，拒绝像 Case-01 那样的两端桥接段）；
   - 所有邻近（`<= 0.05 mil`）的活动走线端点按其自身 `width / 2 + 2.0 mil` 内缩后亦必须落在**同一目标焊盘 `U2.5` 安全内部**。
8. **字节保真单行移除**：仅删除对应单行，保留其余所有行与原始换行符不变，并在随后继续执行 `formatValidate`。

> **重要实现边界（保存态 vs 重开态）**：`generate_cases.mjs` 仅在 `pcb_Document.save()` 后立即只读采集原生 `getAll()` / `getAllPrimitiveId()`，不关闭重开工程。若 `lceda-pro` 在同一会话保存时尚未将 `<= 0.1 mil` 线段从内存列表移除（仅在重开反序列化时丢弃），该守卫会因“未能证明原生列表缺席”而**主动 fail-closed（删除 0 行）**，绝不猜测删段；此时由 `scripts/measure-m4.mjs` 重开隔离副本进行权威检测。

## 4. 适用边界与非推广声明

- **仅限已观测版本与环境**：`<= 0.1 mil` 丢弃、`>= 0.1001 mil` 保留仅在 **嘉立创 EDA 专业版 `4.1.123`（Windows CLI）** 上实测确认。**不得声称**所有历史/未来版本的 EasyEDA / JLCEDA、其他 EDA 工具（KiCad、Altium、Allegro 等）或下游 Gerber / ODB++ / 制板厂 CAM 解析器具有相同阈值或行为。
- **不扩展到用户项目与生产代码**：`src/parser/`、`src/auditor/`、`src/fixer/` 保持原样；HSG 忠实解析磁盘记录，不做静默删段或隐藏差异。
- **不扩展到其他基准样例**：`Case-01`（含 `01b`/`01c`）、`Case-03`、`Case-04`、`Case-05A`、`Case-05B` 均不启用微段清理。

## 5. 复现方式（优先使用现有 `measure-m4` 与离线测试）

现有 `scripts/measure-m4.mjs` 已完整支持实时 EDA 抓取、原生 `getAllPrimitiveId`/`get(id)` 自动探测以及 `--from-dump` 离线复现统计，无需另建独立临时脚本。

1. **离线复现 M4 对比统计（不启动 EDA）**：
   ```bash
   node scripts/measure-m4.mjs --from-dump benchmarks/quantitative/m4-dumps
   ```
   预期：`Case-02` 与 `Case-03` 均输出 `strictBoardParity=true`，最大误差分别为 `0.0014mm` / `0.0042mm`（`< 0.1mm`）。
2. **离线运行回归与窄化守卫单测（覆盖 `9fc03f4a8f7c0b06` 重注入、Case-01 反例与边界条件）**：
   ```bash
   node --test tests/measure-m4.test.mjs tests/micro-segment-guard.test.mjs
   ```
3. **实时 EDA 复现 M4 测量（仅在无其他 EDA 竞争任务时执行）**：
   ```bash
   node scripts/measure-m4.mjs --case 02 --dump-dir tmp/m4-dumps --out tmp/m4.json
   ```

## 6. 归档证据

- [原生双副本完整线段、DRC、飞线与网表对照](../benchmarks/quantitative/m4-micro-trace/native-copy-comparison.txt)
- [长度阈值与重开探测](../benchmarks/quantitative/m4-micro-trace/native-threshold.txt)
- [主智能体独立保存重开](../benchmarks/quantitative/m4-micro-trace/parent-save-roundtrip.json) · [单条记录删除验证](../benchmarks/quantitative/m4-micro-trace/parent-candidate-verification.json)
- [修复后真机 M4 JSON](../benchmarks/quantitative/m4-result.json) · [原生两板数据](../benchmarks/quantitative/m4-dumps/)
- [主智能体最新主分支真机复测](../benchmarks/quantitative/m4-micro-trace/parent-final-live-m4.json)（2026-12-22，两板严格一致，最大误差 0.0042 mm，两次自建会话全部关闭，示例源文件未变）。
