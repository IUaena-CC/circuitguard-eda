# CircuitGuard 0.2.5 参赛演示分镜（最新真机实录）

#嘉立创EDA AI生态热身赛 #嘉立创EDA CLI API AI硬件开发工具生态热身赛

> **成片总时长**：`03:42`（基于 `93d9f89` 真实原始录像精剪，画面与字幕保持 `93d9f89` 历史时点真实；最新 `89387b4` 引擎 A2 实证另记于 [`benchmarks/89387b4/README.md`](../benchmarks/89387b4/README.md)）
> **制作规范**：真实连续窗口录屏分段拼接 · 静音 + 克制中文字幕 · 无合成旁白 · 无假动画 · 路径中本机用户名已遮挡
> **多宿主只读实测状态**：`3/3 工具成功，11 器件、6 网络、1 Critical、0 Warning，原工程与副本哈希一致`
> **详尽采集记录**：见 [`DEMO_RECORDING_025.md`](DEMO_RECORDING_025.md)

本分镜按真实拼接成片的 **6 个真实录屏场次共 12 个片段（11 个切点、32 条字幕，实测 `222.350 s` = `03:42`）** 编写，完整帧级元数据见 [`reports/demo-025-media.json`](reports/demo-025-media.json) 与 [`reports/demo-025-live.json`](reports/demo-025-live.json)。最终发布仅保留本次真实成片；历史 `03:05` 合成旁白演示视频及 B 站 `02:18` 视频（`BV1NwCbz2EjN`）均保留为历史档案，不作为当前成片。

| 片段 | 成片区间 | 片段时长 | 核心画面 |
| --- | --- | ---: | --- |
| 片段 1 | `00:00` – `01:10` | `69.50s` | 嘉立创 EDA `4.1.123` Case-01 小窗语义体检、双画布定位与新导出 PNG/报告 |
| 片段 2 | `01:10` – `01:18` | `8.00s` | 现场打开本次新生成的单文件 HTML 审查报告 |
| 片段 3 | `01:18` – `01:48` | `30.60s` | M4 两板原生 PCB API 测量复验（`87/87`、`98/98`）与 Case-05A 45 mil 冲突回滚 |
| 片段 4 | `01:48` – `02:28` | `39.55s` | Codex CLI 原生 stdio MCP 只读实测（Case-01B 隔离副本） |
| 片段 5 | `02:28` – `03:05` | `37.65s` | Antigravity CLI / Gemini Neon High 原生 stdio MCP 只读实测 |
| 片段 6 | `03:05` – `03:42` | `37.05s` | 终端复核录制时点 `93d9f89` 模型证据及 M1–M5 / 2026-12-20 A1 原始归档 |

---

## 观看与证据核对

- **00:00–01:10**：Case-01 EDA 原生小窗在线，触发 `quick_audit_highlight`，展示两项 Critical（反馈过压、C1 耐压不足）、PCB 和原理图定位以及导出的两张非空 PNG。原始 78.75 秒录屏保留前 69.50 秒。
- **01:10–01:18**：现场生成 HTML 报告，保留 8 秒。省略 6 秒窗口加载等待。
- **01:18–01:48**：M4 原生 API 复验 Case-02 87/87、Case-03 98/98，最大误差 0.0042 mm；Case-05A 45 mil 冲突触发真实门禁失败并返回 `ROLLBACK_SAFE`，逐字节恢复，Pin-Net 差异 0。
- **01:48–02:28**：Codex CLI 在 Case-01B 隔离副本调用 `inspect_project_hsg`、`run_electrical_audit`、`plan_auto_fixes`，三项实际只读调用成功，11 器件、6 网络、1 Critical、0 Warning、预演 1 项，文件哈希一致。
- **02:28–03:05**：Antigravity CLI / Gemini Neon High 使用相同三项只读 stdio MCP 工具，展示三项底层协议成功回复及哈希核验。
- **03:05–03:42**：录屏时执行 `node scripts/check-release-evidence.mjs`，复核录制基线 `93d9f89` 70/84、10 家 7/7、Gemini 和 Qwen 各 7 项 HTTP 403 计入分母，并回看 M1–M5 独立归档及 2026-12-20 A1 双宿主完整五门禁归档（12/12 工具）。画面与字幕保持 `93d9f89` 历史时点真实；后续 `89387b4` 有界布线加固后的最新 A2 证据（原始首轮 `60/84` / 8 家完整、智谱 TokenHub 整套 7/7 替换后选定首轮 `67/84`、Anthropic 两轮定向复测 2/3 → 3/3 后最终 `70/84` / 10 家完整）与严格校验（[`strict-89387b4.json`](reports/strict-89387b4.json)）另行归档记录。

两宿主本轮实录为只读审查与预演；2026-12-20 A1 归档提供完整写入及五门禁实证。保留 1× 实时录屏、静音字幕，六处静态等待共 123 秒通过字幕说明后省略，另去除 9.25 秒重复 PCB 尾帧。终端适当放大并遮挡 M4 本机路径前缀。六份原始录屏、精确时间戳及全部 32 个字幕见[媒体清单](reports/demo-025-media.json)。2026-12-22 的 05:55 版为历史成片。

## 复现方式与参考链接

- [最新实录采集记录](DEMO_RECORDING_025.md) · [视频发布简介](VIDEO_DESCRIPTION.txt) · [真机稳定性验收](STABILITY_025.md) · [实录核验 JSON](reports/demo-025-live.json) · [成片媒体清单](reports/demo-025-media.json)
- [最新 89387b4 12 家厂商实测](../benchmarks/89387b4/README.md) · [录像基线 93d9f89 12 家厂商实测](../benchmarks/93d9f89/README.md) · [M1–M4 独立量化](QUANTITATIVE_VALIDATION.md) · [A1 2026-12-20 完整两宿主归档](HOST_INTEGRATION_025.md) · [独立终审记录](FINAL_JUDGE_ACCEPTANCE.md) · [量化目标验收表](ACCEPTANCE.md)

在候选 ZIP 解压目录或 Git 工作区执行 `npm ci && npm run serve`，导入 `0.2.5` 扩展并打开 `examples/01_ldo_dcdc_overvoltage`（Case-01）即可按场次一复现原生 `quick_audit_highlight` 与报告导出；终端运行 `node scripts/check-release-evidence.mjs` 可离线复核最新 `89387b4` 归档，运行 `node scripts/check-release-evidence.mjs --revision 93d9f89` 可离线复核本片录制时点 `93d9f89` 全部 12 家日志；运行 `node scripts/demo-walkthrough.mjs --auto` 可复现确定性案例与冲突回滚。模型调用可能产生费用，报价仅查询。历史 `03:05` 合成旁白视频、B 站 `02:18` 视频（`BV1NwCbz2EjN`）及历史 `8a63201`/`0780eaf`/`8b3455d` 日志均保留历史档案，不混入本次实录。
