#!/bin/bash
# T265 第四批（用户裁定 2026-11-30「当前只有持续上涨这一买入臂的效果是调优过的，建议使用 090d2d6d 集合测试，其它测试仅
# 作为辅助」「先不搞太多回测了」）：w1003 剩余归因臂（w-dtgd）停跑；只在集合窗跑三条候选臂用于挑选。
#   等在跑的 w-dtls 引擎（指定 PID，不用 pgrep -f——会被别的会话命令行同名串假阳性卡死）自然结束 → 集合窗 coll-nodt / coll-dtls / coll-dtgd。
# 用法：cd /home/ubuntu/richer-js-t265 && (setsid nohup bash scripts/tmp-t265-ab-run4.sh <引擎PID> > /dev/null 2>&1 < /dev/null &)
L=/home/ubuntu/richer-js-t265/logs
NEW=/home/ubuntu/richer-js-t265
ENG=${1:?引擎 PID}
while kill -0 "$ENG" 2>/dev/null; do sleep 10; done
echo "[$(date -u +%m-%d\ %H:%M:%S)] END w-dtls exit=? （驱动按用户裁定重排；引擎 $ENG 自然跑完）" >> $L/t265-ab-driver.log
cd $NEW || exit 1
exec bash scripts/tmp-t265-ab-run.sh coll-nodt coll-dtls coll-dtgd
