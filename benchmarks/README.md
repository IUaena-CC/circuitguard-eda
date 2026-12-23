# CircuitGuard 多模型横向评测指南（`benchmarks/`）

**当前参赛实证**见 [89387b4 同版 12 家 × 7 例实测](89387b4/README.md)与[证据选择记录](89387b4/attempts/selection.json)：原始 12 家调度 60/84（8 家完整 7/7；智谱原网关 7 次 HTTP 503；Anthropic 3 例 HTTP 400；Gemini 与 Qwen 各 7 项 HTTP 403 计入分母）；智谱经已配置腾讯云 TokenHub 完整七例 7/7 整套替换后选定首轮 67/84；Anthropic 定向复测第 1 轮 2/3、第 2 轮三例整体 3/3（累计 7/7）；最终累计 70/84、10 家完整 7/7。运行 `node scripts/check-release-evidence.mjs` 离线核验最新 `89387b4`（历史录像基线 `93d9f89` 用 `--revision 93d9f89`，历史 `8a63201` / `0780eaf` 分别单独归档）。下述六工程指南保留为早期评测流程。

本目录用于记录 CircuitGuard 使用**同一代码版本**与**同一组 6 个标准测试工程（`examples/01`–`05b`）**横向接入国内外主流大模型厂商的真实实测日志与对比矩阵（对应 `ACCEPTANCE.md` 进阶目标 **A2**）。

## 快速开始

1. 复制根目录 `.env.example` 为 `.env`（已被 `.gitignore` 忽略，严禁提交密钥），填入待测厂商 API Key（或 `OPENROUTER_API_KEY` / `SILICONFLOW_API_KEY`）。
2. 检查已就绪厂商列表：
   ```bash
   npm run bench:list
   ```
3. 对单家或全部就绪厂商运行全套基准工程：
   ```bash
   npm run bench -- --provider deepseek --cases all
   npm run bench -- --providers all --cases all
   ```
4. 实测日志自动存入 `benchmarks/logs/<provider>.json`（不含任何密钥），并同步更新 [multi_model_matrix.md](./multi_model_matrix.md)。
