# CircuitGuard 多模型横向评测指南（`benchmarks/`）

**当前参赛实证**见 [93d9f89 同版 12 家 × 7 例实测](93d9f89/README.md)，70/84，10 家完整 7/7，另两家 HTTP 403 计入分母。运行 `node scripts/check-release-evidence.mjs` 离线核验。下述六工程指南保留为早期评测流程。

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
