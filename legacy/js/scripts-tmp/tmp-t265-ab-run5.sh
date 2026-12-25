#!/bin/bash
# T265 续·SG2 基线（一次性；用户裁定「你初步尝试一下，不要过度测试，我需要先看到一个效果还不错的基线」）：
#   只跑 090d2d6d 集合窗一臂——主包 v78（九腿不动）+ 新代码 8cda6b67（第六门「强下跌趋势」：高市值 30s·20% / 超高 30s·30%）。
# 用法：cd /home/ubuntu/richer-js-t265 && (setsid nohup bash scripts/tmp-t265-ab-run5.sh > /dev/null 2>&1 < /dev/null &)
L=/home/ubuntu/richer-js-t265/logs
NEW=/home/ubuntu/richer-js-t265
C=9c4cf824-27cb-4fda-a90d-183746c46dab
cd $NEW || exit 1
id=$(node scripts/clone-experiment.cjs --src $C --name t265-coll-sg2 --pack trading-standard-v1 --desc "T265 续·集合窗基线：强下跌趋势门 SG2（高市值 30s·20% / 超高市值 30s·30%；九腿不动）" 2>&1 | grep '^NEW_ID=' | tail -1 | cut -d= -f2)
if [ -z "$id" ]; then echo "[$(date -u +%m-%d\ %H:%M:%S)] CLONE FAIL coll-sg2" >> $L/t265-ab-driver.log; exit 1; fi
echo "[$(date -u +%m-%d\ %H:%M:%S)] NEW coll-sg2 $id" >> $L/t265-ab-driver.log
echo "[$(date -u +%m-%d\ %H:%M:%S)] START coll-sg2 $id ($NEW)" >> $L/t265-ab-driver.log
node src/run-engine.js "$id" > "$L/t265-ab-coll-sg2.out" 2>&1
echo "[$(date -u +%m-%d\ %H:%M:%S)] END coll-sg2 exit=$?" >> $L/t265-ab-driver.log
echo "[$(date -u +%m-%d\ %H:%M:%S)] ALL DONE" >> $L/t265-ab-driver.log
