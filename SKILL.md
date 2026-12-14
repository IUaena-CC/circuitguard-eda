---
name: circuitguard
description: >-
  Engineering-grade semantic review, PCB craftsmanship scoring, dual-canvas highlight, and
  5-gate transactional auto-fix Agent & Skill for JLCEDA Pro / EasyEDA Pro (`.eprj3` & `.epro2`).
  Use whenever auditing power trees, capacitor derating, IO voltage mismatches, Type-C CC / I2C / reset
  interfaces, PCB geometric craftsmanship, PDF datasheet extraction, Gerber consistency, or safe
  rollback-protected repair.
---

# CircuitGuard：规则驱动硬件审图与事务修图规范（渐进加载版）

> 核心原则：**先只读取证，后分级汇报，确认后再事务改图；未贴出真实工具输出字段前，严禁宣称通过。**

## 0. AI 强制执行纪律与按需加载路由

1. **只读优先**：任何审查请求默认走只读通道（`audit` / `run_electrical_audit` + `pcbCraftsmanship`），严禁未授权直接改动用户原工程。
2. **实测回执铁律**：汇报 `0 Critical`、`DRC 归零` 或 `FIXED_VERIFIED` 时，**必须原样引用真实工具返回的统计计数与状态字段**；未知器件（`specStatus: "UNKNOWN"`）与无布局章节的 PDF 手册（`status: "blocked"`）严禁凭记忆编造数值。
3. **阶段确认回执模板**（当进入审板或跨阶段修图时使用）：

```markdown
### [CircuitGuard 阶段回执]
- 阶段与动作：<只读体检 / 工艺评分 / 方案预演 / 五重门禁修图 / Gerber 核验>
- 关键实测：<counts / craftScore & Grade / gates.allPassed / gerberGate.passed>
- 阻塞或人工确认项：<UNKNOWN 器件 / P0-P2 需决策项 / 无>
- 状态：<已暂停等待确认 / FIXED_VERIFIED / ROLLBACK_SAFE>
```

4. **按需加载领域模块**（遇到对应场景再读，节省上下文 Token）：

| 触发场景 | 必读模块 | 核心内容 |
|---|---|---|
| DC-DC/LDO 分压、电容降额、0Ω/磁珠/保险丝透传、4/6 层分地与载流 | [`references/power_and_stackup.md`](references/power_and_stackup.md) | 电源树红线、热回路、1oz 线宽与阵列过孔 |
| USB Type-C、I2C/SPI 消歧、5V↔3.3V IO、P-MOS 极性、ESD 防护顺序 | [`references/interfaces_and_esd.md`](references/interfaces_and_esd.md) | 5.1kΩ CC、上拉、电平转换、体二极管方向 |
| PCB 走线美观/工艺评分、碎线/长斜线/穿器件/盘中孔、嘉立创打样工艺 | [`references/pcb_craft_and_jlc_dfm.md`](references/pcb_craft_and_jlc_dfm.md) | 8 项几何规则、经济工艺免加价基线 |
| 高速差分/阻抗、Wi-Fi/BLE 天线净空、24-bit ADC 保护环与 `Via→Cap→Pin` | [`references/high_speed_rf_analog.md`](references/high_speed_rf_analog.md) | 参考层禁跨分割、天线全层净空、退耦顺序 |
| 调用 CLI、`--datasheet *.pdf`、`gerber-check` 或联动 EDA 小窗 | [`references/cli_and_extension_ops.md`](references/cli_and_extension_ops.md) | 命令行流水线、覆铜重建与 GUI 复用保护 |

---

## 1. 只读审板模式（Review Mode — P0 / P1 / P2 三级清单）

仅审图不改图时，执行 `run_electrical_audit(..., includePcbCraftFindings: true)`（或 CLI `circuitguard audit <project> --pcb-craft --html report.html`），按以下三级输出**含位号 / 网络 / 坐标 / 数学证据**的整改建议：

- **P0 必改致命烧板项 (`critical`)**：`PWR_FB_OVER_VOLTAGE`、`CAP_DERATING_VIOLATION`、`IO_LEVEL_EXCEED_MAX`、`MOS_BODY_DIODE_REVERSE`、`TYPEC_MISSING_CC_PD`、`I2C_MISSING_PULLUP`、`PCB_TRACE_CURRENT_UNDERSIZE`、`PCB_DECOUPLING_TOO_FAR` 等。
- **P1 制造与工艺隐患 (`PCB_CRAFT_DFM` / `warning`)**：普通 SMD 焊盘内打孔（`DFM-01`）、悬空死端线头（`RT-34`）、90°/锐角走线（`RT-11`）、换层过孔回流地孔超 `1 mm`（`L18`）、触发嘉立创加价工艺风险。
- **P2 走线几何美观优化 (`PCB_CRAFT_GEOMETRY` / `info`)**：长斜线 `>3 mm`（`RT-11B`）、穿贴片阻容焊盘中心（`RT-33`）、`T` 型分叉、`>0.5 mm` 以下碎线段（`RT-26`）。

---

## 2. 事务级修图与打样前闸门

1. **安全预演与隔离**：优先运行 `plan_auto_fixes` 展示可自动修复清单，或使用 `--copy-to <dir>` / 小窗「试修隔离模式」在副本执行。
2. **五重门禁 + 覆铜重建**：`apply_atomic_autofix` 自动建立 SHA-256 快照后执行保 `Unique ID` 原位替料、补线、PCB 规则写回与局部重布，并在 Gate 3 自动执行 `rebuildAllCopperRegions()` + `pcb_Drc.check`；若五重门禁任一未通过，立即执行 `undoLastCommandGroup` + **SHA-256 字节级无损回滚** (`ROLLBACK_SAFE`)。
3. **PDF 与 Gerber 最后一公里**：
   - 有官方芯片 PDF 时，调用 `extract_datasheet_constraints(pdfPath: ...)` 提取电气规格与带页码 Layout Guidelines（无布局章节则保持 `blocked`）。
   - 导出制造文件后，调用 `circuitguard gerber-check` 或 `verify_five_gates(gerberPath: ...)` 校验图层完整度、板框尺寸与 PTH 钻孔总数。

---

## 3. 12 个确定性 MCP 工具速查 (`bin/circuitguard-mcp.mjs`)

| # | 工具名称 | 核心职责 |
|---|---|---|
| 1 | `check_eda_environment` | 检测本机 `lceda-pro` CLI、运行模式与活跃会话 |
| 2 | `inspect_project_hsg` | 纯离线解析 `.eprj3`/`.epro2` 为 HSG 语义图与网表差异 |
| 3 | `query_lcsc_specs` | 68 类芯片规格匹配、在线 LCSC 查询与 `open.jlc.com` SMT/报价 |
| 4 | `extract_datasheet_constraints` | 从文本或 `.pdf` 手册无幻觉提取电气极限与带页码布局准则 |
| 5 | `run_electrical_audit` | 5 大类防烧板语义规则 + 可选 PCB 几何工艺评分（`includePcbCraftFindings`） |
| 6 | `highlight_eda_markers` | 原理图（`0.01inch`）与 PCB（`mil`）双画布红框高亮标记 |
| 7 | `clear_eda_markers` | 清除活跃编辑器标签页的红框指示标记 |
| 8 | `export_visual_audit_report` | 导出双画布高亮 PNG、交互式 HTML 与 Markdown 报告 |
| 9 | `plan_auto_fixes` | 只读预演可自动修复方案，不触碰工程文件 |
| 10 | `apply_atomic_autofix` | SHA-256 快照 + 原位替料补线 + 5 门禁校验或无损回滚 |
| 11 | `verify_five_gates` | 五重门禁（含覆铜重建+严格 DRC）与可选 Gerber 一致性校验（`gerberPath`） |
| 12 | `diff_project_netlists` | 计算工程树 SHA-256 摘要及前后引脚网表拓扑对比 |

---

## 4. 不可逾越的安全护栏

1. **零参数编造 (`UNKNOWN` / `blocked`)**：未收录芯片或缺少布局章节的 PDF 手册绝不猜测耐压/阈值，必须停下交由用户确认。
2. **保护用户 GUI 窗口**：严禁调用 `lceda-pro stop` 或关闭 `origin: "user"` 窗口；仅允许销毁自己创建的临时无头会话。
3. **零秘钥外泄与禁止下单**：仅读取本地 `.env` 运行，绝不打包进扩展或写入提交记录，绝不调用 `/pcb/order/create`。
