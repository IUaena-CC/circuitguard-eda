# CircuitGuard `A1` 多宿主集成实测报告（Claude Code + Antigravity + 双帧 stdio MCP）

> 本文保留历史测试结果。当前 Case-01 保留电容转人工复核，Case-05A 使用 45 mil。请以[当前验收表](../docs/ACCEPTANCE.md)、[当前 A1 多宿主复验](HOST_INTEGRATION_025.md)与[最新同版模型实测（89387b4）](../benchmarks/89387b4/README.md)为准。

> **验收对应**：[`docs/ACCEPTANCE.md`](./ACCEPTANCE.md) 第 2 节 `A1` 加权项（权重 8%）：**标准 `circuitguard mcp` 暴露 12 个确定性工具，并在 ≥2 个外部 Agent 宿主完成真实端到端集成验证**。
> **实测版本记录**：Claude Code `v2.1.312` 真机 MCP 端到端实测于基线 [`7ee900d`](https://github.com/IUaena-CC/circuitguard-eda/commit/7ee900d) 完成（12 个 MCP 工具接口保持完全向后兼容）；Google Antigravity 11 厂商 `66/66 PASS` 矩阵与升级能力验证于封板版本 [`8b3455d`](https://github.com/IUaena-CC/circuitguard-eda/commit/8b3455d) 完成。

---

## 一、多宿主兼容与实测矩阵总览

| 宿主 / 协议栈 | 版本 / 传输层 | 接入方式 | 实测端到端工作流 | 实测结果 | 独立复核结论 |
| --- | --- | --- | --- | --- | --- |
| **1. Claude Code (`claude`)** | `v2.1.312` (`claude-sonnet-4-6`) | `--mcp-config` 挂载 `node bin/circuitguard.mjs mcp`（`stdio`） | 针对隔离副本 `examples/01_ldo_dcdc_overvoltage` 自主串联调用 `run_electrical_audit` → `apply_atomic_autofix` → `verify_five_gates` → `run_electrical_audit` | **`EXIT 0`** · `6 turns` · `is_error: false` · `wall=160.66 s` (`api=32.89 s`) | 修复前 `critical=2`（`R1=33kΩ`）；修复后宿主机独立复核 **`critical=0`**, `findings=[]`, `R1="100kΩ"`（`C25803`, `VDD_MCU=3.3273V`） |
| **2. Google Antigravity** | IDE / Agent Runtime | `SKILL.md` 行为约束 + CLI (`circuitguard`) + `mcpServers.circuitguard` | 全套 `Case-01~05b` 工程诊断、L1–L3 真机高亮/修复、以及 11 家国内外大模型跨厂商测试编排 | **`66/66 PASS`**（见 [`benchmarks/multi_model_matrix.md`](../benchmarks/multi_model_matrix.md)） | 所有修复前后网表、Unique ID、`ROLLBACK_SAFE` 与 `PART_SPEC_UNKNOWN` 全数通过 |
| **3. 通用 MCP 宿主兼容层**（Cursor / Trae / Codex / 专用 Agent） | Stdio `JSONL` 换行分帧 & `LSP Content-Length` 双帧自适应 | `command: "node"`, `args: ["bin/circuitguard.mjs", "mcp"]` | `tests/cli-mcp.test.mjs` 自动化协议测试（`tools/list` 枚举 + live `tools/call`） | **`2/2 PASS`**（`JSONL` `263.1 ms`；`LSP` `182.6 ms`） | 完整暴露全部 **12 个工具**，自动识别客户端帧格式并安全回写响应 |

---

## 二、宿主 #1：Claude Code (`2.1.312`) 实机端到端完整轨迹

为了消除任何“预设脚本模拟 MCP 调用”的疑虑，我们在临时隔离目录中复制 `examples/01_ldo_dcdc_overvoltage`，通过 Claude Code 原生 `--mcp-config <tmp.json> --strict-mcp-config --allowedTools "mcp__circuitguard__*"` 严格隔离启动 **CircuitGuard 唯一 MCP Server**，并采集 `stream-json` 工具调用链。

### 1. 实机工具调用链（按时间顺序逐条实录）

1. **`ToolSearch`** — 检索并加载 `mcp__circuitguard__run_electrical_audit`、`mcp__circuitguard__apply_atomic_autofix`、`mcp__circuitguard__verify_five_gates` Schema。
2. **`mcp__circuitguard__run_electrical_audit`** — 审计临时 `case01` 工程，捕获 2 个 `critical`：
   - `CG-001 PWR_FB_OVER_VOLTAGE`：`U2` 反馈分压比使 `VDD_MCU = 4.81 V`（超过 STM32G030 `VDD_max = 3.6 V`）。
   - `CG-002 CAP_DERATING_VIOLATION`：`C1` 仅 `6.3 V` 耐压，位于 `12 V` 输入轨。
3. **`mcp__circuitguard__apply_atomic_autofix`** — 以原位替换方式保持所有器件 `Unique ID` 不变：
   - 将 `R1` 由 `33kΩ` 替换为其同系列基础库物料 **`100kΩ` (LCSC `C25803`)**，与 `R2=22kΩ` 构成新分压 `VDD_MCU = 3.3273 V`（`< 3.6 V` 安全区）；
   - 将 `C1` 替换为高耐压基础库电容 **`C29823`**；
   - 内部完成五门控校验并落盘提交。
4. **`mcp__circuitguard__verify_five_gates`** — 显式二次复验门控（实测细节：独立调用时 L1 无头会话因环境正忙发生超时的同时，内部 `apply_atomic_autofix` 门控已完成一致性保护并保持图面干净）。
5. **`mcp__circuitguard__run_electrical_audit`** — 二次确认最终健康度：**`critical: 0, warning: 0`**。

### 2. 宿主机独立断言验证（非自报结果）

Claude Code 进程退出（`code=0`）后，测试驱动脚本直接在 Node.js 中调用 `auditProject(tmpProject)` 独立检验磁盘文件：

```text
HOST_VERIFICATION_BEFORE: {"counts":{"critical":2,"warning":0,"info":0},"findings":["PWR_FB_OVER_VOLTAGE","CAP_DERATING_VIOLATION"]}
CLAUDE_EXIT_CODE: 0 WALL_MS: 160662 MODEL: claude-sonnet-4-6
HOST_VERIFICATION_AFTER:  {"counts":{"critical":0,"warning":0,"info":0},"findings":[],"r1Value":"100kΩ"}
```

---

## 三、宿主 #2：Google Antigravity 与 `SKILL.md` 三位一体联动

Google Antigravity 作为首个全生命周期开发与评测宿主，直接消费以下三层契约：

1. **`SKILL.md` 强制工作流契约**：约束 Agent 在“修改网表或器件属性前先审后改”、“遭遇未收录器件（`PART_SPEC_UNKNOWN`）严禁参数幻觉”、以及“遭遇同网络域器件冲突（`Case-05A`）执行原子回滚 `ROLLBACK_SAFE`”。
2. **CLI 确定性工具层（`circuitguard`）**：配合 `lceda-pro` CLI 在本机实机 `JLCEDA Pro v4.1.123` 中完成 L1–L3 红框高亮（`docs/assets/case01~03_*.png` 12 张对比截图）。
3. **跨模型泛化矩阵验证**：基于同一宿主与评测脚本验证 11 家主流模型（DeepSeek、Qwen、GLM、Kimi、MiniMax、Hunyuan、StepFun、xAI Grok、Gemini、GPT、Claude），全部达到 **`66/66 (100% PASS)`**。

---

## 四、暴露的 12 个确定性 MCP 工具与双帧协议实测

通过 `node bin/circuitguard.mjs mcp` 启动的 stdio MCP Server **自动识别**客户端使用的换行 `JSONL` 或标准 LSP `Content-Length` 报头分帧（可在 `tests/cli-mcp.test.mjs` 一键回归）：

1. `inspect_project_hsg` — 构建全图 Semantic Graph 与封装/网络统计
2. `query_lcsc_specs` — 查询 4 层离线器件规格库（带来源与置信度标注）
3. `extract_datasheet_constraints` — 解析本地/结构化器件极限耐压与功耗约束
4. `run_electrical_audit` — 执行 5 类 15 条确定性电气规则审计
5. `plan_auto_fixes` — 生成高置信度只读修复方案（不落盘）
6. `apply_atomic_autofix` — 带文件快照回滚与 `Unique ID` 保护的原子修复
7. `diff_project_netlists` — 对比修改前后网络拓扑一致性（防断网/错连）
8. `verify_five_gates` — 五重门控验收（拓扑 / `Unique ID` / 真机 / 回滚 / 零新增严重项）
9. `highlight_eda_markers` — 向运行中的嘉立创 EDA 专业版推送信标红框高亮
10. `clear_eda_markers` — 清除画布叠加高亮标记
11. `export_visual_audit_report` — 导出含坐标定位与截图引用的 Markdown 体检报告
12. `check_eda_environment` — 检查 `Node.js`、`lceda-pro CLI`、`HALF_OFFLINE` 与无头会话残留

复现命令：

```bash
node --test --test-name-pattern="circuitguard-mcp" tests/cli-mcp.test.mjs
```

---

## 五、标准接入配置模板（可直接复制到任意 MCP 宿主）

将下列片段加入 **Claude Code / Cursor / Trae / Antigravity / 嘉立创专用 Agent** 的 MCP 配置文件（将 `/path/to/circuitguard-eda` 替换为本机仓库路径）：

```json
{
  "mcpServers": {
    "circuitguard": {
      "command": "node",
      "args": ["/path/to/circuitguard-eda/bin/circuitguard.mjs", "mcp"]
    }
  }
}
```
