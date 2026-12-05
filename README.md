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
                                 └─ 跨端 PCB 去耦距离 & IPC-2152 载流线宽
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
├── src/
│   ├── bridge/
│   │   └── lceda-runner.ts         # lceda-pro CLI 检测与 --code-file - 管道执行器
│   └── parser/
│       └── eprj3-parser.ts         # .eprj3 / .esch2 / .epcb2 多 DOCHEAD 记录流解析器
├── scripts/
│   └── verify-apis/                # 6 个核心 EDA API 实机验证脚本与截图证据
├── tests/
│   └── parser.test.mjs             # 解析器自动化测试
├── package.json
└── tsconfig.json
```

---

## 快速开始（当前底座模块）

### 环境要求
- Node.js `>= 22.0.0`（支持直接运行 TypeScript strip-types 与 `node --test`）
- 嘉立创EDA专业版桌面客户端 **`v4.1.118+`**（已验证于 `lceda-pro 4.1.123.e61f456f`）

### 运行测试
```bash
npm test
```

### 运行核心 API 验证报告复现
详见 [docs/API_VERIFICATION_REPORT.md](docs/API_VERIFICATION_REPORT.md) 与 `scripts/verify-apis/`。

---

## 研发路线图

- [x] **Milestone 0**：完成立项设计、量化验收契约与 `BREATH-555` 全流程 CLI 基线工程跑通
- [x] **Milestone 1**：完成 6 大核心嘉立创EDA接口实机边界验证与 `.eprj3` 多 `DOCHEAD` 解析器底座
- [ ] **Milestone 2**：五大跨手册语义与 PCB 版图审查求解器 + 画布高亮报告
- [ ] **Milestone 3**：`SCH_Source*` 保 ID 修复与 `PCB_Drc` 规则写回 + 快照回滚护栏
- [ ] **Milestone 4**：`circuitguard` CLI + MCP Server + `SKILL.md` 封装与 ≥10 家模型横向实测
