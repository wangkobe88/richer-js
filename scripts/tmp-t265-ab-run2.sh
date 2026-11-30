#!/bin/bash
# T265 第二批（归因臂）接续驱动：等第一批（tmp-t265-ab-run.sh 无参=8 臂）收尾后再起，保证一次只跑一个实验。
#   判据：driver 日志末行为 ALL DONE（第一批持续追加日志，首跑失败遗留的旧 ALL DONE 行会被顶上去）∧ 无 run-engine 进程。
# 用法：cd /home/ubuntu/richer-js-t265 && (setsid nohup bash scripts/tmp-t265-ab-run2.sh > /dev/null 2>&1 < /dev/null &)
L=/home/ubuntu/richer-js-t265/logs
until tail -n 1 $L/t265-ab-driver.log 2>/dev/null | grep -q "ALL DONE"; do sleep 20; done
while pgrep -f "node src/run-engine.js" > /dev/null; do sleep 5; done
cd /home/ubuntu/richer-js-t265 || exit 1
exec bash scripts/tmp-t265-ab-run.sh w-nodt w-dtls coll-nodt coll-dtls
