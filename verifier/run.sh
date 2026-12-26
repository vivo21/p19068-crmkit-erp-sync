#!/usr/bin/env bash
# p19068 crmkit 判分器唯一入口：5 个测试文件 30 例。
# 前置条件见 TASK.md：PostgreSQL 在 127.0.0.1:5433（postgres/clawhunt123）。
# 建库/建表、起 mock-erp（8146）、起被测服务（8147）均由判分编排自动完成。
set -euo pipefail
cd "$(dirname "$0")/.."
npx vitest run --config vitest.config.ts --reporter=verbose
