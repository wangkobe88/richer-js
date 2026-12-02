#!/bin/bash
# T292 小集合对拍串行跑批（一次一个臂，避免并发压库）。
# 闸门（红线 15）：工作树 HEAD 硬断言 + 已跟踪文件干净 + 工作树内打印并断言版本（PT / FP / steady 激活清单）→ 才启动。
# 每臂：启动 → 等「收益统计已写入 / 回放完成」→ 完整性三条 → 汇总行。读 plan：<name>|<id>|<arm>
set -u
LOG=/home/ubuntu/scratch-t292/serial.log
ver() { (cd "$1" && node -e "
const FP=require('./src/market-analysis/factor-pre-buy-check.js');const P=require('./src/market-analysis/point-type-router.js');
const a=P.POINT_TYPES.find(t=>t.id==='steady_trend_climb').policy.factorCheckArmActivate;const w=P.POINT_TYPES.find(t=>t.id==='suspected_weak_zhuang').policy.factorCheckArmActivate;
console.log('FP='+FP.FACTOR_PREBUY_VERSION+' PT='+P.POINT_TYPE_VERSION+' steady.too_short='+a.includes('rise_leg_too_short')+' steady.start_high='+a.includes('rise_leg_start_high')+' weak.same='+(JSON.stringify(a)===JSON.stringify(w))+' lines='+FP.RISE_LEG_TOO_SHORT_SEC+'/'+FP.RISE_LEG_START_HIGH_PCT);"); }
run_one() {
  name=$1; id=$2; arm=$3
  case "$arm" in
    base) WT=/home/ubuntu/richer-js-t292base; WANT=577ddb7f; WANTV='FP=FP62 PT=PT112 steady.too_short=false steady.start_high=false weak.same=true lines=undefined/undefined';;
    t292) WT=/home/ubuntu/richer-js-t292;    WANT=317f7d3f; WANTV='FP=FP63 PT=PT113 steady.too_short=true steady.start_high=true weak.same=true lines=30/30';;
    *) echo "未知臂 $arm"; return 1;;
  esac
  H=$(git -C $WT rev-parse --short HEAD); [ "$H" = "$WANT" ] || { echo "⛔ $name 工作树 HEAD=$H ≠ $WANT"; return 1; }
  D=$(git -C $WT status --short | grep -vc '^??'); [ "$D" = "0" ] || { echo "⛔ $name 工作树已跟踪文件不干净（$D）"; return 1; }
  V=$(ver $WT | tail -1); [ "$V" = "$WANTV" ] || { echo "⛔ $name 版本断言失败：$V"; return 1; }
  echo "闸门通过 $name：HEAD=$H 已跟踪干净 版本 $V"
  out=$WT/logs/t292-$name.out
  (cd $WT && setsid nohup node src/run-engine.js "$id" > "$out" 2>&1 < /dev/null &)
  t0=$(date +%s)
  for i in $(seq 1 240); do
    if grep -aq "收益统计已写入\|回放完成" "$out" 2>/dev/null; then sleep 6; break; fi
    if grep -aq "FATAL\|未捕获\|Uncaught\|拒绝启动\|拒启" "$out" 2>/dev/null; then break; fi
    sleep 5
  done
  echo "== $name ($id, $arm @ $WANT) 用时 $(( $(date +%s) - t0 ))s | ERROR=$(grep -ac "\[ERROR\]" "$out") 落库失败=$(grep -ac "落库失败" "$out") 因子门异常=$(grep -ac "因子门异常" "$out") | $(grep -a "收益统计已写入" "$out" | tail -1 | sed -E 's/.*收益统计已写入: //' | cut -c1-140)"
  echo "   启动日志版本串：$(grep -ao 'PT[0-9]\{2,3\}\|FP[0-9]\{2\}' "$out" | sort | uniq -c | tr '\n' ' ' | tr -s ' ')"
  echo "   因子门拒买（新臂）：too_short=$(grep -ac "因子门拒买.*rise_leg_too_short" "$out") start_high=$(grep -ac "因子门拒买.*rise_leg_start_high" "$out")"
  grep -a "FATAL\|未捕获\|Uncaught\|拒绝启动\|拒启" "$out" | tail -3 | cut -c1-200
}
{
echo "SERIAL-START $(date +%T) engine-procs-before=$(ps -eo args | grep -v grep | grep -c 'src/run-engine.js')"
while IFS='|' read -r name id arm; do [ -z "$name" ] && continue; run_one "$name" "$id" "$arm"; done < /home/ubuntu/scratch-t292/plan.txt
echo "SERIAL-DONE $(date +%T)"
} >> $LOG 2>&1
