# CircuitGuard 0.2.5 ae64a5b 实录复现指南

本轮使用嘉立创 EDA 专业版 4.1.123 和扩展 0.2.5，录制源码基线 `ae64a5b`，多模型证据基线 `89387b4`。真实操作及源码验证的结果见 [实录证据](../../docs/reports/demo-025-live.json) 和 [成片时间轴](../../docs/DEMO_RECORDING_025.md)。

## 实机复现

- 先在 `tmp/` 建立样例隔离副本。启动 `npm run serve`，在 EDA 打开 Case-01 副本和扩展小窗。运行体检及画布高亮，切换原理图与 PCB，收起小窗并导出报告。打开本次生成的离线 HTML，核对两项 Critical 及两张非空 PNG。
- 关闭该 GUI 工程后，运行以下命令。本轮使用的脚本在独立临时目录执行原生 EDA 修复和测量。Case-03 的修复副本可在 GUI 打开，与原始副本使用相同缩放比例对比 PCB 和原理图。

```powershell
node scripts/demo-recording/run-case03-proof.mjs --out-dir tmp/demo-repro/case03-logs --work-dir tmp/demo-repro/case03-work
node scripts/demo-recording/run-native-m4-rollback.mjs --out-dir tmp/demo-repro/native-logs --work-dir tmp/demo-repro/native-work
pwsh -NoProfile -File scripts/demo-recording/show-evidence.ps1
```

- 按 [双宿主接入说明](../../docs/HOST_INTEGRATION_025.md) 配置 MCP。使用独立 Case-01B 副本，将宿主工具权限限制为 `inspect_project_hsg`、`run_electrical_audit`、`plan_auto_fixes`，通过真实 stdio MCP 依次运行，核验底层成功结果及前后工程哈希。本轮 Codex CLI 使用账号默认模型，Antigravity CLI 使用 `gemini-4-neon-high`。两轮均为只读调用。
- 使用本机窗口录屏保存真实过程，避免弹窗或个人路径。若重新录制，按实际事件时间调整字幕及剪辑点，并保留新的媒体 SHA-256。

## 成片重组

使用 Python 环境中的 `imageio-ffmpeg` 和 `numpy`，将 [本轮实际时间轴](timeline-ae64a5b.json) 复制到 `tmp/record-ae64a5b/final/timeline.json`，将 9 份新实录放在相邻 `tmp/record-ae64a5b/raw/`。素材文件名、时长和 SHA-256 均可从 [媒体清单](../../docs/reports/demo-025-media.json) 的 `uniqueSources` 核对。本次原始录像保存在本机临时工作目录，封版包包含成片、字幕和媒体清单。

```powershell
python scripts/demo-recording/assemble-ae64a5b.py --plan tmp/record-ae64a5b/final/timeline.json --out-dir tmp/record-ae64a5b/reassembled
```

保持 1.0× 原速。静态等待的跳切须注明实际省略时长；个人路径采用局部遮罩。重新生成后使用媒体清单核对解码帧数、总时长和黑屏检测结果。
