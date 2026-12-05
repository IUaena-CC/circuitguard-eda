# CircuitGuard：面向嘉立创EDA的跨手册深度语义审查、画布定位与事务级自动修复 Agent

> **参赛话题**：`#嘉立创EDA AI生态热身赛` ｜ `#嘉立创EDA CLI API AI硬件开发工具生态热身赛`  
> **参赛赛道**：AI Agent 赛道  
> **许可证**：Apache-2.0

**CircuitGuard** 是一款深度接入 **嘉立创EDA专业版 CLI（`lceda-pro` / `easyeda-pro`）** 与 **`.eprj3` 文件夹化工程源码** 的硬件防烧板 AI Agent。它在传统 ERC/DRC 检查之外，增加跨芯片 Datasheet 的电气语义核算与跨原理图-PCB 物理裕量分析，在 EDA 画布上原位高亮定位风险点，并在原子事务与快照回滚护栏下自动完成改图、规则写回与多重门禁复验。

---

## 核心能力与架构

```text
.eprj3 / .esch2 / .epcb2 + 立创器件库 + 芯片电气规格
        │
        ▼
[1. 硬件语义图构建器 HSG] ──► [2. 五大确定性审查求解器]
                                 ├─ 电源树分压 / 充电电流核算
                                 ├─ 跨电压域 IO 绝对耐压匹配
                                 ├─ I2C / Type-C CC / 复位外围完整性
                                 ├─ 电容耐压降额 (≥1.5x) 与 MOS 极性
                                 └─ 跨端 PCB 去耦距离 & IPC-2221/IPC-2152 载流线宽
                                        │
        ┌───────────────────────────────┴───────────────────────────────┐
        ▼                                                               ▼
[3. 双画布原位高亮]                                            [4. 原子事务自动修复]
generateIndicatorMarkers                                      SCH_Source* 保 Unique ID 修复
(原理图 0.01inch / PCB mil)                                   PCB_Drc 规则写回 + 重连
                                                                        │
                                                                        ▼
                                                             [5. 五重门禁与无损回滚]
                                                format validate + SCH/PCB DRC + Ratlines + NetlistDiff
```

---

## 仓库目录结构

```text
circuitguard-eda/
├── docs/
│   ├── PROPOSAL.md                 # 立项申报书与系统架构设计
│   ├── ACCEPTANCE.md               # 量化目标验收表与 5 个标准测试案例
│   └── API_VERIFICATION_REPORT.md  # 6 大核心嘉立创EDA API 实机验证报告
├── examples/
│   ├── 01_ldo_dcdc_overvoltage/    # Case-01: SY8089 反馈过压 + 电容耐压倒挂
│   ├── 02_typec_i2c_power_track/   # Case-02: Type-C CC 悬空 + I2C 漏上拉 + 6mil 细线
│   ├── 03_level_mismatch_decoupling/ # Case-03: 5V->3.3V IO 过压 + PMOS 反接 + 去耦过远
│   ├── 04_clean_reference_board/   # Case-04: 零误报基线参考板 (BREATH-555)
│   ├── 05a_conflict_rollback/      # Case-05A: 紧凑布线冲突回滚样例
│   └── 05b_unknown_part_offline/   # Case-05B: 未知冷门 ASIC 离线降级样例
├── src/
│   ├── bridge/
│   │   ├── lceda-runner.ts         # lceda-pro CLI 检测与 --code-file - 管道执行器
│   │   └── index.ts
│   ├── parser/
│   │   ├── types.ts                # 硬件语义图谱 (HSG) 核心类型定义
│   │   ├── eprj3-parser.ts         # .esch2 / .epcb2 事件流与墓碑回放解析器
│   │   ├── hsg-builder.ts          # 纯离线网表重建 + PCB 焊盘/走线几何对齐
│   │   └── index.ts
│   ├── specs/
│   │   ├── value-parser.ts         # 工程单位解析 (阻值/容值/电感/耐压/SMD编码)
│   │   ├── datasheet-db.ts         # 主流电源/MCU/接口芯片规格参数库
│   │   ├── spec-cache.ts           # 本地 JSON 规格缓存、Datasheet 文本提取与立创库补全
│   │   ├── enricher.ts             # 元器件参数补全与 UNKNOWN 防幻觉护栏
│   │   └── index.ts
│   ├── auditor/
│   │   ├── ipc2221.ts              # IPC-2221 外层载流线宽计算公式
│   │   ├── rail-inference.ts       # 电源轨电压传播、反馈分压与充电电流反推
│   │   ├── auditor.ts              # 五大类 14 项确定性语义与 PCB 版图审查内核
│   │   ├── types.ts
│   │   └── index.ts
│   ├── report/
│   │   ├── audit-report.ts         # Markdown/JSON 审计报告、双画布高亮与 PNG 截图导出
│   │   └── index.ts
│   ├── fixer/
│   │   ├── snapshot.ts             # SHA-256 工程树快照与字节级无损回滚引擎
│   │   ├── verifier.ts             # 五重门禁校验 (formatValidate / SCH ERC / PCB DRC / Ratlines / HSG+Netlist)
│   │   ├── auto-fixer.ts           # SCH_Source* 保 ID 改图 + PCB_Drc 规则写回与原子事务引擎
│   │   ├── types.ts
│   │   └── index.ts
│   └── index.ts
├── scripts/
│   ├── build-benchmarks/           # 自动化生成真实 JLCEDA .eprj3 基准工程脚本
│   └── verify-apis/                # 6 个核心 EDA API 实机验证脚本与截图证据
├── tests/
│   ├── parser.test.mjs             # 记录流墓碑回放与解析测试
│   ├── hsg.test.mjs                # BREATH-555 100% 网表等价与 PCB 坐标测试
│   ├── specs.test.mjs              # 工程单位解析与立创/Datasheet 补全测试
│   ├── auditor.test.mjs            # 6 套基准工程回归零误报/全检出测试
│   └── fixer.test.mjs              # 画布视觉截图导出、Case-01~05 全链路自动修复与字节级回滚集成测试
├── package.json
└── tsconfig.json
```

---

## 快速开始（当前底座模块）

### 环境要求
- Node.js `>= 22.0.0`（支持直接运行 TypeScript strip-types 与 `node --test`）
- 嘉立创EDA专业版桌面客户端 **`v4.1.118+`**（已验证于 `lceda-pro 4.1.123.e61f456f`）

### 运行类型检查、接口验证与集成测试
```bash
npm run typecheck
npm run verify:eprj3
npm test
```
> 当前 23/23 项单测与真实 JLCEDA Pro 端到端集成测试全部通过（覆盖 `Case-01~03` 五重门禁自动修复、`Case-04` 零改动、`Case-05A` `ROLLBACK_SAFE` 字节级 SHA-256 还原及 `Case-05B` 未知器件零幻觉保护）。

### 运行核心 API 验证报告复现
详见 [docs/API_VERIFICATION_REPORT.md](docs/API_VERIFICATION_REPORT.md) 与 `scripts/verify-apis/`。

---

## 研发路线图

- [x] **Milestone 0**：完成立项设计、量化验收契约与 `BREATH-555` 全流程 CLI 基线工程跑通
- [x] **Milestone 1**：完成 6 大核心嘉立创EDA接口实机边界验证与 `.eprj3` 多 `DOCHEAD` 解析器底座（含纯离线 HSG 100% 网表重建）
- [x] **Milestone 2**：立创属性/Datasheet 参数补全、五大类跨手册语义与 PCB 版图审查求解器、6 套 `.eprj3` 基准工程与报告/高亮生成器
- [x] **Milestone 3**：`M5` 双画布高亮标注与 PNG 视觉报告导出、`M6` `SCH_Source*` 保 ID 改图 + `PCB_Drc` 规则写回自动修复引擎、`M7` 五重门禁验证与 SHA-256 字节级回滚护栏（`23/23` 全链路集成测试通过）
- [ ] **Milestone 4**：`circuitguard` CLI + MCP Server + `SKILL.md` 封装与 ≥10 家模型横向实测
