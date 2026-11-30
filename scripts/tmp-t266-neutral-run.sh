#!/bin/bash
# T266 续 决策中性对拍驱动（182 worktree richer-js-t266，须在含修复的主分支代码上）：
#   TPA 不激活的 w1003 基线臂跑两次——nofix（临时去掉 ensureTicksBlockTime 调用）/ fix（现行代码）——
#   跑完用 tmp-t266-neutral-cmp.cjs 比成交与信号逐笔是否相同（=修复对 TPA 缺省 skip 的实验零行为变化）。
# 用法：cd /home/ubuntu/richer-js-t266 && (setsid nohup bash scripts/tmp-t266-neutral-run.sh > logs/t266-neutral-driver.log 2>&1 < /dev/null &)
L=/home/ubuntu/richer-js-t266/logs
cd /home/ubuntu/richer-js-t266 || exit 1
echo "=== begin $(date -u +%m-%dT%H:%M:%S) worktree $(git rev-parse --short HEAD) ==="
node scripts/tmp-t266-bt-revert.cjs on || { echo "REVERT PATCH FAIL"; exit 1; }
grep -c "const annotated = 0; // T266 中性对拍" src/trading-engine/implementations/BacktestEngine.js
T266_TAG=-nofix bash scripts/tmp-t266-ab-run.sh w1003-base
node scripts/tmp-t266-bt-revert.cjs off
grep -c "const annotated = ensureTicksBlockTime(this._ticks);" src/trading-engine/implementations/BacktestEngine.js
T266_TAG=-fix bash scripts/tmp-t266-ab-run.sh w1003-base
nofix=$(grep "NEW w1003-base " $L/t266-ab-driver.log | tail -2 | head -1 | awk '{print $NF}')
fix=$(grep "NEW w1003-base " $L/t266-ab-driver.log | tail -1 | awk '{print $NF}')
echo "nofix=$nofix fix=$fix"
node scripts/tmp-t266-neutral-cmp.cjs "$nofix" "$fix"
echo "cmp exit=$?"
echo "NEUTRAL_DONE $(date -u +%m-%dT%H:%M:%S)"
