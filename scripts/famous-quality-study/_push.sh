#!/bin/bash
# 把本地 scripts/famous-quality-study/ 推到 182 的隔离工作树 /home/ubuntu/richer-js-famous（只传 .cjs/.js/.sh/.md）
set -e
KEY=/Users/nobody1/Downloads/clawbot.pem
HOST=ubuntu@43.153.196.182
DST=/home/ubuntu/richer-js-famous/scripts/famous-quality-study
cd "$(dirname "$0")"
ssh -i "$KEY" -o StrictHostKeyChecking=no "$HOST" "mkdir -p $DST"
tar czf - --exclude='node_modules' --exclude='out' --exclude='*.json' . | ssh -i "$KEY" -o StrictHostKeyChecking=no "$HOST" "tar xzf - -C $DST && ls $DST | tr '\n' ' '"
