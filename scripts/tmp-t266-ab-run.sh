#!/bin/bash
# T266 引擎 A/B 驱动（串行；用户 2026-11-30 裁定「跑吧」「这次不要截断」）
#   两族，各自「同批基线 vs TPA 臂」，同族两臂同克隆源 + 主包 trading-standard-v1（启动时取库最新版），唯一差异 = TPA 门是否激活：
#     coll  集合窗 090d2d6d：克隆 T264 集合窗基线 9c4cf824        → 臂 base / tpa
#     w1003 时间窗 10-03~10-05：克隆 T264 w1003 基线 592b9f42       → 臂 w1003-base / w1003-tpa
#   TPA 臂 = worktree 内激活补丁（tmp-t266-tpa-patch.cjs on，不并主线）
#          + 实验配置 tpaGate.profileLookbackDays=36500（钱包画像用实验内全部历史，不做 14 天截断）
# 用法：cd /home/ubuntu/richer-js-t266 && (setsid nohup bash scripts/tmp-t266-ab-run.sh <臂名…> > /dev/null 2>&1 < /dev/null &)
#      例：bash scripts/tmp-t266-ab-run.sh base tpa   /   bash scripts/tmp-t266-ab-run.sh w1003-base w1003-tpa
#          bash scripts/tmp-t266-ab-run.sh tpa-id=<expId> | w1003-tpa-id=<expId>   （复用已克隆且已写好 tpaGate 配置的实验行）
# ⚠ 主包若在两臂启动之间被重新部署，两臂解析到的版本会不同——跑完用 tmp-t266-ab-report.cjs 看「解析包版本」是否一致。
L=/home/ubuntu/richer-js-t266/logs
TAG=${T266_TAG:-}   # 可选后缀（如 -fix）：加在实验名与日志名上，用于同一臂的不同补丁版本
W=/home/ubuntu/richer-js-t266
mkdir -p $L
cd $W || exit 1
log () { echo "[$(date -u +%m-%d\ %H:%M:%S)] $*" >> $L/t266-ab-driver.log; }
clone () {  # $1=实验名 $2=克隆源实验 $3=描述 → 输出 NEW_ID
  node scripts/clone-experiment.cjs --src "$2" --name "$1$TAG" --pack trading-standard-v1 --desc "$3" 2>&1 | grep '^NEW_ID=' | tail -1 | cut -d= -f2
}
run_exp () {  # $1=实验 id $2=族名 $3=臂名
  log "START $2-$3$TAG $1"
  node src/run-engine.js "$1" > "$L/t266-ab-$2-$3$TAG.out" 2>&1
  log "END $2-$3$TAG exit=$?"
}
with_tpa_patch () {  # $1=族名 $2=实验 id（已克隆且已写好 tpaGate 配置）
  node scripts/tmp-t266-tpa-patch.cjs on >> $L/t266-ab-driver.log 2>&1 || { log "PATCH FAIL"; exit 1; }
  run_exp "$2" "$1" tpa
  node scripts/tmp-t266-tpa-patch.cjs off >> $L/t266-ab-driver.log 2>&1
}
base_arm () {  # $1=族名 $2=克隆源 $3=描述
  local id; id=$(clone "t266-$1-base" "$2" "$3")
  if [ -z "$id" ]; then log "CLONE FAIL $1-base"; return 1; fi
  log "NEW $1-base $id"; run_exp "$id" "$1" base
}
tpa_arm () {   # $1=族名 $2=克隆源 $3=描述（克隆 → 写 tpaGate 配置 → 补丁 on → 跑 → 补丁 off）
  local id; id=$(clone "t266-$1-tpa" "$2" "$3")
  if [ -z "$id" ]; then log "CLONE FAIL $1-tpa"; return 1; fi
  log "NEW $1-tpa $id"
  node scripts/tmp-t266-prep.cjs set-tpa-config "$id" 36500 >> $L/t266-ab-driver.log 2>&1 || { log "SET-CONFIG FAIL $1-tpa"; return 1; }
  with_tpa_patch "$1" "$id"
}
log "==== T266 A/B batch begin (worktree $(git rev-parse --short HEAD); tag=${TAG:-none}; arms: $*) ===="
for arm in "$@"; do
  case "$arm" in
    base)         base_arm coll 9c4cf824-27cb-4fda-a90d-183746c46dab "T266 引擎 A/B·集合窗同批基线（主包现行版，TPA 门不激活）" ;;
    tpa)          tpa_arm  coll 9c4cf824-27cb-4fda-a90d-183746c46dab "T266 引擎 A/B·集合窗 TPA 臂（TPA 门激活·画像回看不限·T266 新归因口径）" ;;
    tpa-id=*)     with_tpa_patch coll "${arm#tpa-id=}" ;;
    w1003-base)   base_arm w1003 592b9f42-a4d9-47cb-8005-d9339be164c2 "T266 引擎 A/B·w1003 同批基线（主包现行版，TPA 门不激活）" ;;
    w1003-tpa)    tpa_arm  w1003 592b9f42-a4d9-47cb-8005-d9339be164c2 "T266 引擎 A/B·w1003 TPA 臂（TPA 门激活·画像回看不限·T266 新归因口径）" ;;
    w1003-tpa-id=*) with_tpa_patch w1003 "${arm#w1003-tpa-id=}" ;;
    *) log "unknown arm $arm" ;;
  esac
done
log "ALL DONE"
