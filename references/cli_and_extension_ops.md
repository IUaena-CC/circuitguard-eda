# CircuitGuard CLI、PDF 手册解析、Gerber 闸门与 GUI 小窗联动操作（按需加载）

> 触发时机：运行本地 CLI、接入官方 `lceda-pro`、提取 PDF 手册布局规则、执行 `gerber-check` 或配合嘉立创 EDA 悬浮小窗工作。

## 1. 常用命令流水线
```bash
# 环境与会话探针（绝不关闭 origin:"user" 窗口）
node bin/circuitguard.mjs doctor

# 提取芯片 PDF 手册（同时获取电气约束 + 带页码 Layout Guidelines；无布局章节时返回 blocked 防编造）
node bin/circuitguard.mjs enrich <projectDir> --datasheet <part_datasheet.pdf> --part <MPN> --json

# 跨手册电气体检 + PCB 几何工艺评分 + 单文件交互式 HTML 报告
node bin/circuitguard.mjs audit <projectDir> --pcb-craft --html report.html --json

# 事务级自动修复（强制先 --copy-to 或复用受 SHA-256 快照保护的 GUI 会话）
node bin/circuitguard.mjs fix <projectDir> --apply --copy-to tmp/fixed_copy --json

# 打样前 Gerber/Excellon 与原生工程一致性闸门（板框尺寸 ±0.5mm + PTH 钻孔数 + 制造图层）
node bin/circuitguard.mjs gerber-check <projectDir> <gerber.zip|dir> --json

# 嘉立创开放平台（open.jlc.com）实时 PCB 计价 & SMT 库存缺料检查
node bin/circuitguard.mjs quote <projectDir> --qty 5 --color 绿色

# 启动本机 Sidecar 服务供嘉立创 EDA 专业版 v0.2.3 悬浮小窗接入
node bin/circuitguard.mjs serve
```

## 2. 嘉立创 EDA 专业版实机避坑要点
1. **五重门禁覆铜重建**：Gate 3 执行 `pcb_Drc.check` 前自动容错调用 `eda.pcb_PrimitivePour.rebuildAllCopperRegions()`，确保重布线或改规则后的铜皮间距同步受检。
2. **格式差异**：`lceda-pro open --path` 支持 `.eprj` / `.eprj2` / `.eprj3` / `.elib`（不含 `.epro2`）；CircuitGuard 离线解析与 `audit` / `gerber-check` 同时支持 `.eprj3` 与 `.epro2`。
3. **小窗联动安全**：开启 GUI 会话复用时，`autoFixProject` 先执行 `sch_Document.save()` / `pcb_Document.save()` + `waitForPersistReady` 将编辑器未保存更改落盘，再创建 SHA-256 快照并执行修图与门禁，绝不关闭用户窗口。
4. **Windows PowerShell 捕获**：所有 CLI 输出已由 `LcedaRunner` 内置 `--code-file -` 管道和 UTF-8 解码规避 32KB 截断及中文路径问题。
