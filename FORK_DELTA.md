# Fork Delta

本文件记录 fork (`summereasy/pi-usage`，本地目录 `~/repos/forked/pi-usage`) 相对于上游 (`patrick-lindemann/pi-extensions`) 的独有改动，方便追踪上游同步与合并冲突处理。

> 仅在 `packages/usage` 下做定制；不修改上游 `README.md`、`CHANGELOG.md` 或其他子包，降低同步冲突面。

最后更新: 2026-12-19

---

## main 分支保留改动

### 1. Command Code Provider 支持

- **日期**: 2026-12-19
- **提交**: `2eae5a4` — `feat(usage): add Command Code provider support`
- **变更**:
  - 新增 `CommandCodeProvider`（匹配 `command-code` 与 `command-code-*`），复用 pi 内已配置的 `command-code` Bearer 凭证。
  - 调用 `https://api.commandcode.ai` 下的非公开 `/alpha/*` 接口：
    - `GET /alpha/whoami`：识别组织账号并提取 `orgId`（遇到 401/403 立即中止）。
    - 并行拉取 `/alpha/billing/credits`、`/alpha/billing/subscriptions`、`/alpha/usage/summary`（组织账号自动附带 `?orgId=...`）。
  - 上报三个窗口：`fiveHour`（默认显示在状态栏）、`weekly`、`monthly`（优先用 `monthlyCredits + totalMonthlyCredits` 精确计算总池，降级时按套餐表兜底），以及剩余 `Monthly credits` / `Purchased credits` / `Free credits` 余额与套餐名。
- **文件**:
  - `packages/usage/src/providers/command-code.ts`（新增）
  - `packages/usage/src/providers/index.ts`（注册 `new CommandCodeProvider()`）
  - `packages/usage/tests/providers.test.ts`（匹配表 + 单元测试）
- **同步风险**: 低（独立 provider 文件；若上游未来官方合入 `command-code` 支持，可直接对比评估后弃用自建版本并切回上游实现）。

### 2. 进度条时间流逝刻度线（Time-pacing tick）

- **日期**: 2026-12-19
- **提交**: `b8ff02c` — `feat(usage): add time-pacing tick marker to quota progress bars`
- **变更**:
  - `UsageWindow` 新增可选字段 `durationMs`；`CommandCodeProvider` 通过 `currentPeriodEnd - currentPeriodStart` 传入精确月度周期长度。
  - `panel.ts` 进度条渲染通用层支持对所有带 `resetAt` 的窗口按时间流逝比例在对应格渲染高亮刻度 `┃`（未传 `durationMs` 时按 `5h` / `24h` / `7d` / `30d` 自动推断；无 `resetAt` 或已过期时不画刻度），便于直观对比当前用量是超前还是落后于时间进度。
- **文件**:
  - `packages/usage/src/usage.ts`
  - `packages/usage/src/panel.ts`
  - `packages/usage/src/providers/command-code.ts`
  - `packages/usage/tests/panel.test.ts`
- **同步风险**: 低~中（`panel.ts` 的 `_renderWindow` 若与上游冲突，保留 `_inferWindowDurationMs` / `_timeElapsedPercent` / `_renderBar` 逻辑并贴合上游最新主题/宽度改动）。

### 3. Fork 同步基建

- `FORK_DELTA.md` — 本改动清单
- `scripts/sync-upstream.sh` — 检查、拉取并合并 `upstream/main`，随后运行 `npm run check` 与 `packages/usage` 单元测试

---

## 同步记录

| 日期 | 操作 |
|---|---|
| 2026-12-19 | 从 `patrick-lindemann/pi-extensions@537c55c`（`pi-usage@0.5.3`）创建 fork，重命名为 `summereasy/pi-usage` |
