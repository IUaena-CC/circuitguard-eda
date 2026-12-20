# 0.2.5 A1 原生多宿主复验

2026-12-20，Windows、Node.js 24、嘉立创 EDA 专业版 4.1.123（HALF_OFFLINE）。在本轮 M2 修复合入后，重新以自然语言从两个实际安装的宿主触发 Case-01B 的审查、预演、隔离试修与复审。各宿主均使用 `bin/circuitguard-mcp.mjs` 标准 stdio 接入，主智能体向自然语言请求附上完整项目 `SKILL.md`。

| 宿主 | 模型与版本 | 原生 MCP 事务状态 | 修复前后 Critical | 原始工程 |
| --- | --- | --- | --- | --- |
| Antigravity CLI | 1.6.1，Gemini Helium Extra High | FIXED_VERIFIED，内置五关全通过 | 1 → 0 | SHA-256 一致 |
| Codex CLI | 0.179.0-alpha.5.1，账号默认模型 | FIXED_VERIFIED，内置五关全通过 | 1 → 0 | SHA-256 一致 |

两个独立副本均使用 R1=100 kΩ（C25803）、R2=22 kΩ（C31850），反馈输出约 3.3273 V，原始工程不变，引脚网络变动计数 0。两次事务的格式校验、ERC、PCB DRC、飞线、跨域连接及语义均通过，仍有一条 ERC 警告。两宿主均重新调用审查与独立 verify_five_gates，最终取得五关全部通过，Codex 再从磁盘直接复审验证结果。Antigravity 的独立门禁曾返回 PROJECT_NOT_READY，使用独立宿主进程（--no-server）并将 TMP/TEMP 指向隔离测试目录后成功复验。保留此前失败调用轨迹和成功响应，避免把执行错误计为通过。

历史 Claude Code v2.1.312 的旧版实测存档保留。此次尝试 Claude Code 的接口返回 HTTP 403，未计入两个通过宿主。

## 十二工具真实 stdio 检查

运行 `node scripts/verify-host-toolset.mjs --framing jsonl --out tmp/a1-toolset.json`，使用全新隔离工程，依次列举 12/12、实际调用 12/12，全部通过，原始样例与 pristine source-copy 哈希一致，stderr 为空，测试临时目录清理成功。

| 工具 | 验收结果 |
| --- | --- |
| check_eda_environment | EDA 连接、HALF_OFFLINE |
| inspect_project_hsg | 11 器件、6 网络 |
| query_lcsc_specs | 离线 11 KNOWN |
| extract_datasheet_constraints | 文本提取、保存缓存 |
| run_electrical_audit | 1 Critical，正确定位 |
| highlight_eda_markers | 原理图 4、PCB 4 |
| clear_eda_markers | 已关闭的临时会话无残留，清除调用成功，无活动目标 |
| export_visual_audit_report | Markdown、HTML、JSON 和两幅有效 PNG |
| plan_auto_fixes | 只读预演 |
| apply_atomic_autofix | FIXED_VERIFIED，5/5 门禁 |
| verify_five_gates | 独立副本复验，5/5 门禁 |
| diff_project_netlists | 引脚网络差异 0 |

首轮测量误把打开画布导致的 `.eprj3` 文件末尾换行变化归因于自动修复。经文件逐字节比对，除单个末尾 LF 变为无换行外，JSON 与正文完全相同。为视觉工具单独准备副本、保留 pristine 修复输入及逐工具差异记录后，完整 12/12 复测通过。非末尾换行的工程差异仍作为失败。另有现成协议测试覆盖 JSONL 和 Content-Length 两种帧模式。

## 复现与证据

- [两宿主 MCP 调用提要、真实响应字段与源工程哈希](../benchmarks/quantitative/a1-hosts.json)。宿主原始流日志保存在本地临时验证目录，归档摘要保留对应 SHA-256，移除了本机路径。
- [十二工具运行报告](../benchmarks/quantitative/a1-toolset.json)。
- [原始历史宿主记录](HOST_INTEGRATION_REPORT.md)。

本次验证为本地 0.2.5 源码的多宿主闭环。独立二次五门禁的实际通过/错误单独记录在宿主 JSON；此项与事务内五门禁为不同的实际调用。此次未重新发起历史 12 家 × 7 的模型矩阵。
