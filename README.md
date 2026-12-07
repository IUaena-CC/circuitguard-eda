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
│   │   ├── datasheet-db.ts         # 68 类主流电源/MCU/接口/存储/传感器芯片规格参数库
│   │   ├── spec-cache.ts           # 本地 JSON 规格缓存、Datasheet 文本提取与立创库补全
│   │   ├── enricher.ts             # 元器件参数补全与 UNKNOWN 防幻觉护栏
│   │   └── index.ts
│   ├── auditor/
│   │   ├── ipc2221.ts              # IPC-2221 外层载流线宽计算公式
│   │   ├── rail-inference.ts       # 电源轨电压传播、反馈分压与充电电流反推
│   │   ├── auditor.ts              # 五大类 15 项确定性语义与 PCB 版图审查内核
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
│   ├── tools/                      # CLI 与 MCP 共享的 12 个确定性硬件工具注册表
│   ├── mcp/                        # circuitguard-mcp 标准 stdio JSON-RPC 2.0 服务
│   ├── agent/                      # 多协议大模型 Tool-Calling 循环与 16 厂商适配层
│   ├── cli/                        # circuitguard 命令行主入口
│   └── index.ts
├── benchmarks/
│   ├── run_multi_model_bench.mjs   # 多厂商同版本同用例横向评测 Runner
│   ├── multi_model_matrix.md       # 多模型厂商实测对比矩阵
│   └── logs/                       # 各厂商真实实测运行日志
├── bin/
│   ├── circuitguard.mjs            # circuitguard CLI 可执行入口
│   └── circuitguard-mcp.mjs        # circuitguard-mcp stdio MCP 服务入口
├── scripts/
│   ├── build-benchmarks/           # 自动化生成真实 JLCEDA .eprj3 基准工程脚本
│   ├── verify-apis/                # 6 个核心 EDA API 实机验证脚本与截图证据
│   └── verify-cases.mjs            # 一键全量复现 6 套标准基准工程的验收脚本
├── tests/
│   ├── parser.test.mjs             # 记录流墓碑回放与解析测试
│   ├── hsg.test.mjs                # BREATH-555 100% 网表等价与 PCB 坐标测试
│   ├── specs.test.mjs              # 工程单位解析与立创/Datasheet 补全测试
│   ├── auditor.test.mjs            # 6 套基准工程回归零误报/全检出测试
│   ├── fixer.test.mjs              # 画布视觉截图导出、Case-01~05 全链路自动修复与字节级回滚集成测试
│   ├── cli-mcp.test.mjs            # circuitguard CLI 与 12-Tool stdio MCP 端到端契约测试
│   └── agent.test.mjs              # OpenAI / Anthropic / Gemini 三协议及多厂商横向 Benchmark 测试
├── SKILL.md                        # Agent Skill 规范（适配 Claude Code / Antigravity / Trae / Codex / 嘉立创 Agent）
├── package.json
└── tsconfig.json
```

---

## 快速开始（CLI + MCP + SKILL.md）

### 环境要求
- Node.js `>= 22.0.0`（支持直接运行 TypeScript strip-types 与 `node --test`）
- 嘉立创EDA专业版桌面客户端 **`v4.1.118+`**（已验证于 `lceda-pro 4.1.123.e61f456f`）

### 安装与一键验收
```bash
git clone https://github.com/IUaena-CC/circuitguard-eda.git
cd circuitguard-eda
npm install

# 1. 类型检查 + 核心接口验证 + 全量单测/实机集成测试
npm run typecheck
npm run verify:eprj3
npm test

# 2. 一键隔离复现 Case-01 ~ Case-05B 全部 6 套基准测试工程 & 封板合规预检
npm run verify-cases
npm run preflight
```

### CLI 常用命令（`circuitguard`）
```bash
# 本地链路自检
node bin/circuitguard.mjs doctor

# M1: 离线解析 .eprj3 构建硬件语义图
node bin/circuitguard.mjs inspect examples/04_clean_reference_board --out tmp/hsg.json

# M2: 立创参数与本地缓存补全
node bin/circuitguard.mjs enrich tmp/hsg.json

# M3-M5: 跨手册与版图审查 + 双画布高亮 + 图文报告导出
node bin/circuitguard.mjs audit examples/01_ldo_dcdc_overvoltage --highlight --export-report tmp/report01

# M6-M7: 自动修复并运行五重门禁验证（或触发冲突字节级回滚）
node bin/circuitguard.mjs run examples/01_ldo_dcdc_overvoltage --fix --copy-to tmp/fixed01
node bin/circuitguard.mjs run examples/05a_conflict_rollback --fix --copy-to tmp/rb05a --min-pwr-width 45
node bin/circuitguard.mjs run examples/05b_unknown_part_offline --audit

# 大模型 Tool-Calling 自主智能体（支持 OpenAI / Anthropic / Gemini / 16 厂商与 OpenRouter/SiliconFlow 网关）
node bin/circuitguard.mjs providers
node bin/circuitguard.mjs agent examples/01_ldo_dcdc_overvoltage --provider deepseek --fix --copy-to tmp/agent01
npm run bench:list
npm run bench -- --providers all --cases all
```

> 如执行 `npm link` 全局安装后，也可直接使用 `circuitguard ...` 与 `circuitguard-mcp` 命令。

### MCP Server 接入（`circuitguard-mcp`，12 个确定性工具）
在 **Claude Code、Google Antigravity、Trae、Codex、Cursor 或嘉立创专用 Agent** 的 MCP 配置中添加：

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

暴露的 12 个工具：`check_eda_environment`、`inspect_project_hsg`、`query_lcsc_specs`、`extract_datasheet_constraints`、`run_electrical_audit`、`highlight_eda_markers`、`clear_eda_markers`、`export_visual_audit_report`、`plan_auto_fixes`、`apply_atomic_autofix`、`verify_five_gates`、`diff_project_netlists`。更多用法与防幻觉护栏请参见 [SKILL.md](SKILL.md)。

### 运行核心 API 验证报告复现
详见 [docs/API_VERIFICATION_REPORT.md](docs/API_VERIFICATION_REPORT.md) 与 `scripts/verify-apis/`。

---

## 研发路线图

- [x] **Milestone 0**：完成立项设计、量化验收契约与 `BREATH-555` 全流程 CLI 基线工程跑通
- [x] **Milestone 1**：完成 6 大核心嘉立创EDA接口实机边界验证与 `.eprj3` 多 `DOCHEAD` 解析器底座（含纯离线 HSG 100% 网表重建）
- [x] **Milestone 2**：立创属性/Datasheet 参数补全、五大类跨手册语义与 PCB 版图审查求解器、6 套 `.eprj3` 基准工程与报告/高亮生成器
- [x] **Milestone 3**：`M5` 双画布高亮标注与 PNG 视觉报告导出、`M6` `SCH_Source*` 保 ID 改图 + `PCB_Drc` 规则写回自动修复引擎、`M7` 五重门禁验证与 SHA-256 字节级回滚护栏
- [x] **Milestone 4A**：`circuitguard` CLI + `circuitguard-mcp`（12 工具 stdio MCP）+ `SKILL.md` 三位一体封装与 `npm run verify-cases` 全基准自动化验收
- [x] **Milestone 4B**：大模型 Tool-Calling Agent 循环（OpenAI-Compatible / Anthropic / Gemini 三协议适配，`circuitguard providers / agent` 命令及 `benchmarks/` 横向评测矩阵体系）
- [x] **多模型厂商真机实测（A2 达标）**：已在同一代码版本（`7ee900d`）下完成 **11 家国内外主流大模型厂商**（OpenAI / Anthropic / Google Gemini / DeepSeek / Alibaba Qwen / Zhipu GLM / Moonshot Kimi / MiniMax / Tencent Hunyuan / StepFun / xAI Grok，覆盖三大原生协议）全套 6 组工程 **66/66 (100% PASS)** 真机实测日志归档
- [ ] **封板与演示视频录制**：扩展真实开源板测试并录制包含正常闭环修复与冲突回滚演示的最终参赛视频
