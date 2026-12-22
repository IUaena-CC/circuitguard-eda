# CircuitGuard 0.2.5 最新参赛实录记录

> **录制基线**：基于提交 `3961056`（引擎实证基线 `93d9f89`，嘉立创 EDA 专业版 `4.1.123`，扩展版本 `0.2.5`）
> **成片形式**：真实多窗口连续录屏分段拼接 · 静音 + 克制中文字幕 · 无合成旁白 · 无假动画
> **最终成片总时长**：`05:55`
> **多宿主只读实测状态**：`3/3 工具成功，11 器件、6 网络、1 Critical、0 Warning，原工程与副本哈希一致`

本文档如实记录 0.2.5 最新参赛实录的真实分段采集内容、相对时间轴、核验边界。最终交付仅保留本次真实拼接成片；此前录制的 `03:05` 中文合成旁白视频及 B 站 `02:18` 演示视频（`BV1NwCbz2EjN`）均保留为历史归档，不再作为当前成片对外表述。

---

## 一、分段真实录制清单

### 片段 1：嘉立创 EDA 专业版 `4.1.123` 原生窗口连续录屏（约 79 秒 · Case-01）

- **环境与对象**：本机嘉立创 EDA 专业版 `4.1.123`，实装 `0.2.5` 扩展（重建 SHA-256 `8D4722E8D4EE9AADDC068C01775797CA2507EA5226D3B3C17F07494FCF6D28AF`），悬浮小窗在线；演示工程为 `Case-01`（`examples/01_ldo_dcdc_overvoltage`）。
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
| `+69.8s` | 核验 PCB 高亮标记结果（连续原生录屏总计约 79 秒） |

- **本段实测产物**：
  - 检出 `Critical = 2`（反馈分压过压、`C1` 12V 网络接 6.3V 电容耐压不足）；
  - 新实测导出非空两张 PNG（原理图与 PCB）及完整 HTML / JSON / Markdown 报告文件。

### 片段 2：多宿主原生 MCP 只读实测（Codex CLI + Antigravity）

- **Codex CLI（已完成）**：
  - 首次触发 MCP 调用时因工具审批策略被拒（如实保留，未隐瞒）；
  - 限定仅开放三个只读 MCP 工具（`inspect_project_hsg`、`run_electrical_audit`、`plan_auto_fixes`）后复跑，实际调用 `inspect` / `audit` / `plan` 全部成功；
  - 实测返回：**11 器件、6 网络、1 Critical、0 Warning、预演 1 项、全程不改图**。
- **Antigravity（Gemini Neon High）**：
  - 只读 MCP 实测结果：`3/3 工具成功，11 器件、6 网络、1 Critical、0 Warning，原工程与副本哈希一致`。
- **严格口径声明（重要）**：
  - 本片段为**纯只读 MCP 实测**（不写入工程、不执行自动修复），**不得将本次只读实测称为新的五重门禁闭环验证**；
  - 完整的两宿主原生 MCP 隔离试修与独立五重门禁复验归档仍为 **2026-12-20 A1 独立复验**（见 [`HOST_INTEGRATION_025.md`](HOST_INTEGRATION_025.md)，12/12 工具真实 stdio、Antigravity CLI + Codex CLI 闭环）。

### 片段 3：终端证据复核与历史归档回看

- **最新 `93d9f89` 模型归档离线核验**：
  - 终端实际执行 `node scripts/check-release-evidence.mjs`，复核最新同版基线 `93d9f89`：`70/84`、**10 家完整 7/7 通过**、两家（Gemini、Qwen）各 7 项 HTTP 403 计入分母（详见 [`benchmarks/93d9f89/README.md`](../benchmarks/93d9f89/README.md)）。
- **原始已归档证据回看**：
  - M1–M4 独立量化证据（[`QUANTITATIVE_VALIDATION.md`](QUANTITATIVE_VALIDATION.md)、[`M4_MICRO_TRACE.md`](M4_MICRO_TRACE.md)：M1 `241/241`、M2 `46/46` 与 `8/8` UNKNOWN、M3 `10/10` 去重高危实例且 Case-04 零误报、M4 `14/14` 目标、最大误差 `0.0042 mm`、Case-02 `87/87` 与 Case-03 `98/98` 全板 ID 一致）；
  - A1 2026-12-20 完整两宿主五门禁归档（[`HOST_INTEGRATION_025.md`](HOST_INTEGRATION_025.md)）；
  - 严格格式校验 8 工程 24 源文件 0 错误 19 警告（[`reports/strict-93d9f89.json`](reports/strict-93d9f89.json)）及已实测回归计数（全量 `191/191`、独立解包离线 `180/180`）。

---

## 二、成片规范与历史材料边界

1. **视觉与字幕规范**：全片由上述真实连续窗口片段拼接而成；采用**静音 + 克制中文字幕**标注操作阶段与实测数字，**不使用合成旁白，不添加假动画或非真实界面特效**；路径中本机用户名做遮挡处理。
2. **历史视频区分**：
   - 此前本地录制的 `03:05` 中文神经网络合成旁白视频（展示历史 `8a63201` 终端字幕与 `Case-01B` 连续操作）退为历史资料保留，不再作为当前最新成片；
   - B 站 `02:18` 演示视频（`BV1NwCbz2EjN`）与 `v0.2.3 .eext` 发布包均属历史版本记录，尚未发布新版扩展或新视频。
3. **成片验收**：实测时长 354.600 秒（05:55），1920×1080、20 fps、H.264，共 7092 帧、28 条中文字幕，六段连续窗口录屏与五个切点。报告窗口仅裁掉前 6 秒加载等待。全片逐帧解码、24 个黑屏抽样与路径扫描均通过。

## 最终成片时间轴与新增实证

| 成片起点 | 实录 |
| --- | --- |
| 00:00 | Case-01 小窗语义体检、双画布定位、新导出截图 |
| 01:19 | 本次新生成的 HTML 审查报告 |
| 01:27 | M4 两板原生测量复验、Case-05A 冲突回滚 |
| 02:48 | Codex CLI 原生 MCP 只读实测 |
| 03:41 | Antigravity CLI / Gemini Neon High 原生 MCP 只读实测（底层三项成功协议回复） |
| 05:18 | 最新 93d9f89 模型证据、M1–M5 和 A1 原始归档复核 |

本次 M4 原生复验 Case-02 87/87、Case-03 98/98，最大误差分别 0.0014、0.0042 mm。Case-05A 的真实 DRC 与飞线门禁失败后返回 `ROLLBACK_SAFE`，逐字节恢复，Pin-Net 差异为 0。Codex 首次授权拒绝与 Antigravity 早期入口权限阻断的日志均保留于本机，成片采用成功复跑原始连续录屏。Antigravity 通过临时注册的受限 stdio 转发捕获直接 MCP 响应（仅三个只读工具），结束后移除临时注册。

[本轮实录核验 JSON](reports/demo-025-live.json) · [原理图实录 PNG](assets/demo025/schematic_annotated.png) · [PCB 实录 PNG](assets/demo025/pcb_annotated.png)

---

## 三、关联文档

- [成片分镜与复现步骤](DEMO_VIDEO_SCRIPT.md)
- [视频发布简介](VIDEO_DESCRIPTION.txt)
- [A1 2026-12-20 完整两宿主五门禁归档](HOST_INTEGRATION_025.md)
- [M1–M4 独立量化报告](QUANTITATIVE_VALIDATION.md) · [M4 微线段专项](M4_MICRO_TRACE.md)
- [93d9f89 12 家 × 7 例多模型实测](../benchmarks/93d9f89/README.md)
- [AI Agent 赛道终审记录](FINAL_REVIEW.md) · [量化目标验收表](ACCEPTANCE.md)
