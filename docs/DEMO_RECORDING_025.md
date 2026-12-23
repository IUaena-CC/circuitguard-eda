# CircuitGuard 0.2.5 最新参赛实录记录

> **录制基线**：基于提交 `3961056`（录制时点引擎实证基线 `93d9f89`，嘉立创 EDA 专业版 `4.1.123`，扩展版本 `0.2.5`）；画面和字幕保持 `93d9f89` 历史时点真实，后续 `89387b4` 有界布线加固后的最新 A2 引擎实证与严格校验另行归档记录（见 [`benchmarks/89387b4/README.md`](../benchmarks/89387b4/README.md) 与 [`reports/strict-89387b4.json`](reports/strict-89387b4.json)）
> **成片形式**：真实多窗口连续录屏分段拼接 · 静音 + 克制中文字幕 · 无合成旁白 · 无假动画
> **最终成片总时长**：`03:42`
> **多宿主只读实测状态**：`3/3 工具成功，11 器件、6 网络、1 Critical、0 Warning，原工程与副本哈希一致`

本文档如实记录 0.2.5 最新参赛实录的真实分段采集内容、相对时间轴、核验边界。最终交付仅保留本次真实拼接成片；此前录制的 `03:05` 中文合成旁白视频及 B 站 `02:18` 演示视频（`BV1NwCbz2EjN`）均保留为历史归档，不再作为当前成片对外表述。

---

## 一、六段成片时间轴总览

全片由 6 个真实录屏场次共 12 个片段（11 个切点，1920×1080、20 fps、H.264，共 4447 帧、32 条中文字幕，实测 `222.350 s` = `03:42`）按序拼接而成（详见[媒体清单元数据](reports/demo-025-media.json)与[本轮实录核验 JSON](reports/demo-025-live.json)）：

| 片段 | 成片区间 | 片段时长 | 实录内容 |
| --- | --- | ---: | --- |
| 片段 1 | `00:00` – `01:10` | `69.50s` | 嘉立创 EDA `4.1.123` Case-01 小窗语义体检、双画布定位、新导出 PNG 与报告 |
| 片段 2 | `01:10` – `01:18` | `8.00s` | 本次新生成的单文件 HTML 审查报告（仅裁掉前 6 秒加载等待） |
| 片段 3 | `01:18` – `01:48` | `30.60s` | M4 两板原生 PCB API 测量复验（`87/87`、`98/98`）与 Case-05A 45 mil 冲突回滚 |
| 片段 4 | `01:48` – `02:28` | `39.55s` | Codex CLI 原生 stdio MCP 只读实测（Case-01B 隔离副本，3 个只读工具） |
| 片段 5 | `02:28` – `03:05` | `37.65s` | Antigravity CLI / Gemini Neon High 原生 stdio MCP 只读实测（3 项底层成功协议回复） |
| 片段 6 | `03:05` – `03:42` | `37.05s` | 终端实跑 `check-release-evidence` 复核录制时点 `93d9f89` 模型证据及 M1–M5 / 2026-12-20 A1 原始归档 |

---

## 二、分段真实录制明细

### 片段 1（`00:00` – `01:10`）：嘉立创 EDA 专业版 `4.1.123` 原生窗口连续录屏（原始 78.75 秒，保留 69.50 秒 · Case-01）

- **环境与对象**：本机嘉立创 EDA 专业版 `4.1.123`，实装 `0.2.5` 扩展（旧实装 SHA-256 `8D4722E8D4EE9AADDC068C01775797CA2507EA5226D3B3C17F07494FCF6D28AF`；当前可复现包 SHA-256 `7815B943BC7DF09AB407C0A7D7DE16DE0274930B27E66358830F312EC556B301`，两者仅文本换行格式不同，已独立重建 SHA 相同，见 [`reports/eext-repro-evidence.json`](reports/eext-repro-evidence.json)），悬浮小窗在线；演示工程为 `Case-01`（`examples/01_ldo_dcdc_overvoltage`）。
- **连续原生窗口相对时间轴**：

| 场次相对秒 | 原生窗口实录动作与画面 |
| --- | --- |
| `+00.0s` | EDA 原生窗口就绪，实装 `0.2.5` 扩展悬浮小窗在线显示 |
| `+05.0s` | 触发原生 `quick_audit_highlight` 快捷审计与双画布高亮流程 |
| `+17.7s` | 原理图问题卡呈现，检出 **2 项 Critical**（DC-DC 反馈过压、输入电容 `C1` 耐压不足） |
| `+27.5s` | 切换至 PCB 视图核对对应故障区域 |
| `+36.4s` | 关闭悬浮小窗，并触发本次新导出图文报告 |
| `+50.2s` | PCB 画布图像实际导出完成 |
| `+60.0s` | 核验原理图高亮标记结果 |
| `+69.8s` | 原始录屏末尾重复 PCB 画面，已在精剪版移除；此前 PCB 与原理图均已展示 |

- **本段实测产物**：
  - 检出 `Critical = 2`（反馈分压过压、`C1` 12V 网络接 6.3V 电容耐压不足）；
  - 新实测导出非空两张 PNG（原理图与 PCB）及完整 HTML / JSON / Markdown 报告文件（[原理图实录 PNG](assets/demo025/schematic_annotated.png) · [PCB 实录 PNG](assets/demo025/pcb_annotated.png)）。

### 片段 2（`01:10` – `01:18`）：本次新生成的 HTML 审查报告（8.0 秒）

- 打开片段 1 现场导出的单文件 HTML 审查报告，展示两项 Critical 证据链与 PCB 物理定位信息（原始 14.0 秒录屏裁掉前 6.0 秒窗口加载等待，字幕标记，无变速或动画）。

### 片段 3（`01:18` – `01:48`）：M4 两板原生测量复验与 Case-05A 冲突回滚（30.60 秒）

- **M4 原生复验**：调用嘉立创 EDA `4.1.123` 原生 PCB API 逐项对比两块板走线 ID 与物理坐标，结果 `Case-02` 全板 `87/87`（最大误差 `0.0014 mm`）、`Case-03` 全板 `98/98`（最大误差 `0.0042 mm`），自建会话全部清理无残留。
- **Case-05A 事务回滚**：对 `05a_conflict_rollback` 强制要求 `45 mil` 电源线宽，真实触发 `Gate3: pcbDrc` 与 `Gate4: ratlines (2 unrouted)` 门禁失败，返回 `ROLLBACK_SAFE`，工程逐字节恢复且 `Pin-Net` 差异为 `0`。

### 片段 4–5（`01:48` – `03:05`）：多宿主原生 MCP 只读实测（Codex CLI + Antigravity）

- **片段 4 · Codex CLI（`01:48` – `02:28`，39.55 秒）**：
  - 首次触发 MCP 调用时因工具审批策略被拒（原始本机日志已保留，未隐瞒）；
  - 限定仅开放三个只读 MCP 工具（`inspect_project_hsg`、`run_electrical_audit`、`plan_auto_fixes`）后复跑成功（成片采用成功复跑原始连续录屏）；
  - 原始终端汇总中的 `MCP trace → apply_atomic_autofix` 来自宿主文字提及；原始结构化 `mcp_tool_call` 事件仅有三个只读工具成功完成，未执行写入（见[实录核验 JSON](reports/demo-025-live.json)）。
  - 实测返回：**11 器件、6 网络、1 Critical、0 Warning、预演 1 项、全程不改图，源工程与输入副本哈希一致**。
- **片段 5 · Antigravity CLI / Gemini Neon High（`02:28` – `03:05`，37.65 秒）**：
  - 早期本地插件上下文拦截 MCP 的日志保留于本机；随后通过临时注册的受限 stdio 转发捕获底层 MCP 协议回复（仅开放三个只读工具，结束后移除临时注册）；
  - 只读 MCP 实测结果：`3/3 工具成功，11 器件、6 网络、1 Critical、0 Warning，原工程与副本哈希一致`。
- **严格口径声明（重要）**：
  - 片段 4–5 均为**纯只读 MCP 实测**（不写入工程、不执行自动修复），**不得将本次只读实测称为新的五重门禁闭环验证**；
  - 完整的两宿主原生 MCP 隔离试修与独立五重门禁复验归档仍为 **2026-12-20 A1 独立复验**（见 [`HOST_INTEGRATION_025.md`](HOST_INTEGRATION_025.md)，12/12 工具真实 stdio、Antigravity CLI + Codex CLI 闭环）。

### 片段 6（`03:05` – `03:42`）：终端证据复核与历史归档回看（37.05 秒）

- **录制时点 `93d9f89` 模型归档离线核验（画面与字幕保持历史时点真实）**：
  - 录像当时在终端实际执行 `node scripts/check-release-evidence.mjs`，复核录制基线 `93d9f89`：`70/84`、**10 家完整 7/7 通过**、两家（Gemini、Qwen）各 7 项 HTTP 403 计入分母（详见 [`benchmarks/93d9f89/README.md`](../benchmarks/93d9f89/README.md)；现离线复核该历史基线请加 `--revision 93d9f89`）。
- **原始已归档证据回看（录制时点画面）**：
  - M1–M4 独立量化证据（[`QUANTITATIVE_VALIDATION.md`](QUANTITATIVE_VALIDATION.md)、[`M4_MICRO_TRACE.md`](M4_MICRO_TRACE.md)：M1 `241/241`、M2 `46/46` 与 `8/8` UNKNOWN、M3 `10/10` 去重高危实例且 Case-04 零误报、M4 `14/14` 目标、最大误差 `0.0042 mm`、Case-02 `87/87` 与 Case-03 `98/98` 全板 ID 一致）；
  - A1 2026-12-20 完整两宿主五门禁归档（[`HOST_INTEGRATION_025.md`](HOST_INTEGRATION_025.md)）；
  - 录制时点严格格式校验 8 工程 24 源文件 0 错误 19 警告（[`reports/strict-93d9f89.json`](reports/strict-93d9f89.json)）及当时回归计数（全量 `191/191`、独立解包离线 `180/180`）。
- **录屏之后最新引擎 `89387b4` 实证同步（另记，不篡改视频原画面）**：
  - 后续合入有界原生布线重试（`89387b4`）后，最新 A2 模型实证已另行归档于 [`benchmarks/89387b4/README.md`](../benchmarks/89387b4/README.md) 与 [`attempts/selection.json`](../benchmarks/89387b4/attempts/selection.json)：原始 12 家调度 `60/84`（8 家完整）；智谱原网关 7 次 HTTP 503 经已配置腾讯云 TokenHub 完整七例 `7/7` 整套替换后选定首轮 `67/84`；Anthropic 定向复测第 1 轮 `2/3`、第 2 轮三例整体 `3/3`（累计 `7/7`）；最终累计 `70/84`、10 家完整 `7/7`，Gemini 与 Qwen 各 7 项 HTTP 403 计入分母（现直接执行 `node scripts/check-release-evidence.mjs` 默认核验 `89387b4`）。
  - 最新严格校验见 [`reports/strict-89387b4.json`](reports/strict-89387b4.json)（8 工程 24 源文件 0 错误 19 警告）；最终全量 `199/199`、独立源码 ZIP 离线 `188/188`、Case-03 连续 `3/3`、归档工具 `31/31`。

---

## 三、成片规范与历史材料边界

2026-12-22 的 05:55 初版已归档。12 月 23 日独立评审精剪版为当前成片；元数据保留六份原始录屏的哈希、片段映射与裁剪记录。

1. **视觉与字幕规范**：全片由上述 6 个真实录屏场次按序精剪而成；采用**静音 + 克制中文字幕**标注操作阶段与实测数字，**不使用合成旁白，不添加假动画或非真实界面特效**；路径中本机用户名做遮挡处理。
2. **历史视频区分**：
   - 此前本地录制的 `03:05` 中文神经网络合成旁白视频（展示历史 `8a63201` 终端字幕与 `Case-01B` 连续操作）退为历史资料保留，不再作为当前最新成片；
   - B 站 `02:18` 演示视频（`BV1NwCbz2EjN`）与 `v0.2.3 .eext` 发布包均属历史版本记录，尚未发布新版扩展或新视频。
3. **成片验收**：实测时长 `222.350` 秒（`03:42`），1920×1080、20 fps、H.264，共 4447 帧、32 条中文字幕，12 个片段与 11 个切点。全片逐帧解码和 44 个黑屏抽样通过；M4、Codex、Antigravity 终端放大，M4 本机路径前缀遮挡（详见 [demo-025-media.json](reports/demo-025-media.json)）。

[本轮实录核验 JSON](reports/demo-025-live.json) · [成片媒体清单 JSON](reports/demo-025-media.json) · [原理图实录 PNG](assets/demo025/schematic_annotated.png) · [PCB 实录 PNG](assets/demo025/pcb_annotated.png)

---

## 四、关联文档

- [成片分镜与复现步骤](DEMO_VIDEO_SCRIPT.md)
- [视频发布简介](VIDEO_DESCRIPTION.txt)
- [A1 2026-12-20 完整两宿主五门禁归档](HOST_INTEGRATION_025.md)
- [M1–M4 独立量化报告](QUANTITATIVE_VALIDATION.md) · [M4 微线段专项](M4_MICRO_TRACE.md)
- [89387b4 最新 12 家 × 7 例多模型实测](../benchmarks/89387b4/README.md) · [93d9f89 录像基线 12 家 × 7 例实测](../benchmarks/93d9f89/README.md)
- [独立终审记录](FINAL_JUDGE_ACCEPTANCE.md) · [AI Agent 赛道终审记录](FINAL_REVIEW.md) · [量化目标验收表](ACCEPTANCE.md)
