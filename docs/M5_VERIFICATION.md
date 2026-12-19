# M5 双画布截图与高亮验收

2026-12-19 · 测试源码 `b894c1d` · 嘉立创 EDA 专业版 4.1.123 · Windows · Node.js 24.15.0

**Case-01 通过。** 电源反馈过压和输入电容耐压不足涉及 C1、U2、R1、R2、U3。两次独立运行分别使用 CLI 导出和六幕演示脚本，得到相同的原理图、PCB 和标记位置。图中圆圈由编辑器生成，原理图显示红圈，PCB 深色背景上显示浅色圈。

[原理图原始 PNG](assets/case01_before_sch.png) · [PCB 原始 PNG](assets/case01_before_pcb.png) · [像素比对及 SHA-256](reports/m5-b894c1d.json) · [演示输出](reports/demo-b894c1d.txt)

![原理图上的 C1、U2、R1、R2、U3](assets/case01_before_sch.png)

![PCB 完整板框及五处器件定位](assets/case01_before_pcb.png)

## 真机对照

| 检查 | 原理图 | PCB |
| --- | --- | --- |
| Case-01 图像尺寸 | 1503 × 879 | 1109 × 915 |
| 涉及器件 / 可见完整圆圈 | 5 / 5 | 5 / 5 |
| 与无标记图相比变化的像素 | 8,972 | 4,675 |
| 清除后的文件与无标记图比较 | SHA-256 相同 | SHA-256 相同 |
| Case-04 正常板 | 可见电路，0 个标记 | 可见板框和布线，0 个标记 |

采集对照组时在同一画布上依次获取无标记、加标记、清除标记后的帧。以该次实测的视口为准，比较导出图和无标记帧。任一 RGB 通道差值超过 25 的像素记为变化。按器件圆心分 36 个扇区检查圆周，十个圆圈全部覆盖 36 个扇区。JSON 的 marks 数组依次为圆心横、纵像素坐标、圆周变化像素数和覆盖扇区数。坐标仅适用于当前截图尺寸与视口。另行检查了 Markdown 引用、JSON 计数和 HTML 中嵌入的两幅原图。独立副本运行前后，三个设计源文件的摘要不变。

## 原因与修复

画布缩放、添加或清除标记后，第一次取图可能仍返回上一帧。旧的空白网格文件也有合法 PNG 头，文件长度为 50,754 字节。现在先丢弃预热帧，再从连续相同的帧确定无标记画面。需要高亮时，要求新画面区别于无标记画面且再次稳定。重试次数有限，标记生成失败、取图为空或画面不稳定均报告错误。正常板不要求出现差异。

帧稳定检查用于处理刷新延迟。逐圈像素检查属于本次真机验收，未在每次业务导出时运行。其他版本的 EDA、主题、显示比例或多图页工程不在本次截图验收范围内。

## 复现

安装依赖并启动专业版，在仓库根目录执行以下命令。真机导出使用新副本，避免编辑器刷新原工程清单。

```powershell
npm ci
node --test tests/audit-capture.test.mjs
$run = Join-Path ([System.IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $run
Copy-Item -Recurse -LiteralPath examples/01_ldo_dcdc_overvoltage -Destination "$run/project"
node bin/circuitguard.mjs audit "$run/project" --highlight --export-report "$run/report"
node scripts/demo-walkthrough.mjs --auto
```

打开报告目录中的 `audit_report.html` 和两张 PNG，核对器件位置。用 `examples/04_clean_reference_board` 替代输入并重新建立副本可复核零标记场景。M5 修复后已完成 [b894c1d 同版实测](../benchmarks/b894c1d/README.md)。
