#!/bin/bash
# T265 第三批（接续驱动，无等待条件——起前须确认 182 无 run-engine 进程）：
#   · w-nstb 重跑（02:03 UTC 那次启动即败：库侧 PostgREST「schema cache」错误，行 5fbdffaf 留 stopped）
#   · w-nodt 复用已建行 80b839d1（排障时漏 --dry 实建的克隆行，stopped 零数据——直接跑不浪费）
#   · 其余归因臂经 tmp-t265-ab-run.sh 逐臂「克隆→立即启动」
#   （run2 的「无 run-engine 进程」判据用 pgrep -f 会被别的会话命令行里同名的字符串假阳性卡死——不再用）
# 用法：cd /home/ubuntu/richer-js-t265 && (setsid nohup bash scripts/tmp-t265-ab-run3.sh > /dev/null 2>&1 < /dev/null &)
L=/home/ubuntu/richer-js-t265/logs
NEW=/home/ubuntu/richer-js-t265
ID=80b839d1-5859-427e-b87f-64f61002e059
echo "[$(date -u +%m-%d\ %H:%M:%S)] NEW w-nodt $ID" >> $L/t265-ab-driver.log
cd $NEW || exit 1
echo "[$(date -u +%m-%d\ %H:%M:%S)] START w-nodt $ID ($NEW)" >> $L/t265-ab-driver.log
node src/run-engine.js "$ID" > "$L/t265-ab-w-nodt.out" 2>&1
echo "[$(date -u +%m-%d\ %H:%M:%S)] END w-nodt exit=$?" >> $L/t265-ab-driver.log
exec bash scripts/tmp-t265-ab-run.sh w-nstb w-dtls w-dtgd coll-nodt coll-dtls coll-dtgd
