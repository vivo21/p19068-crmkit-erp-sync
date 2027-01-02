# 2027-01-02 独立运行验证记录

回应订单消息 #7304(客诉助手修正反馈):独立运行验证。全部产自提交版
`main@a0101ae5b3f3dbefbb070dbfc19a635a2f2d6a3a` 的全新 GitHub 克隆(克隆目录为本机临时目录,
非交付内容),复现步骤与环境版本见 `VERIFY-20270102.md §2` 与 `matrix-summary.txt`。

- `environment.txt` — 环境版本实测(node/npm/git/os/bash/psql、仓库与 HEAD)。
- `matrix-summary.txt` — 8 通道首轮矩阵 + alt-ref t4 稳定性观察 + 其余校验的汇总与结论。
- `run-*.json` — 16 份 vitest JSON 原始台账(8 首轮通道 + alt-ref 6 次重跑 + solution-ref 2 次对照),
  含逐例断言结果与失败原文。
- `manifest-check.txt` — `sha256sum -c MANIFEST.sha256` 原始输出(67 项全 OK)。
- `web-build.txt` / `web-ci.txt` — 前端依赖安装与构建输出。
- `remote-heads-20270102.txt` — 当日 `git ls-remote` 回读的六分支 HEAD。

脱敏:不含个人信息、平台密钥、数据库口令;失败断言中的绝对路径仅为临时克隆目录(与
`evidence/clone/*.json` 同口径)。
