#!/bin/bash
# T266 token_profiles 重跑驱动（182 worktree richer-js-t266；--days 45 = 自最新 ticks 2026-11-16T08:00:31 回溯至 10-02，约 42 万 token）
#   脚本本体查询失败即抛出（不内置重试——兜底不进生产脚本）；这里只在进程非零退出后带 --resume 续跑，
#   每次重启都在日志里留一行 attempt。续跑文件的指纹防线保证全集/块界/分类器版本不变才接着跑。
# 用法：cd /home/ubuntu/richer-js-t266 && (setsid nohup bash scripts/tmp-t266-rebuild-run.sh [天数，缺省 45] > logs/t266-rebuild-45d.log 2>&1 < /dev/null &)
W=/home/ubuntu/richer-js-t266
DAYS=${1:-45}
cd $W || exit 1
RESUME=logs/t266-rebuild-${DAYS}d.resume
echo "=== begin $(date -u +%m-%dT%H:%M:%S) worktree $(git rev-parse --short HEAD) days=$DAYS ==="
rc=1
for i in 1 2 3 4 5 6 7 8 9 10; do
  echo "=== attempt $i $(date -u +%m-%dT%H:%M:%S) ==="
  NODE_OPTIONS=--max-old-space-size=6144 node scripts/build-token-profiles.cjs --days $DAYS --resume $RESUME
  rc=$?
  echo "=== attempt $i exit=$rc $(date -u +%m-%dT%H:%M:%S) ==="
  [ $rc = 0 ] && break
  sleep 20
done
echo "REBUILD_DONE rc=$rc $(date -u +%m-%dT%H:%M:%S)"
