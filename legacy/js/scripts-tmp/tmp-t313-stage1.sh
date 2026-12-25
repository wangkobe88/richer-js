#!/bin/bash
# T313 阶段 1：金狗集合（afd3c34f，68 票）上跑 A 臂两个口径——
#   A0 = 现行判据只删捆绑密度子句（字面最小改动）
#   A2 = 识别层整体换口径（节奏键 ∧ 同块双钱包占比 ≥60 ∧ 开盘簇 ∧ 价格带 ∧ 块数/跨度）
# 两臂严格串行（注册表补丁在同一工作树，跑完一臂再换下一臂，杜绝运行中改码）。
# 用法（182，对拍工作树）：setsid nohup bash scripts/tmp-t313-stage1.sh > logs/t313-stage1.out 2>&1 &
set -uo pipefail
WT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$WT" || exit 1
mkdir -p logs
SUM="logs/t313-stage1-summary.txt"
rm -f "$SUM"
BASE="a890427c-93bc-4e00-bdb3-217229427be7"   # 金狗集合-近期新一轮-68票（主包 v105 现行判据）
note() { echo "[$(date -u +%FT%TZ)] $*" | tee -a "$SUM"; }

run_arm() { # <变体> <包名> <实验名> <描述>
  local V="$1" PACK="$2" NAME="$3" DESC="$4"
  note "━━ 臂 $V 开始"
  node scripts/tmp-t313-patch-registry.cjs "$V" || { note "FAIL $V 注册表补丁"; return 1; }
  node scripts/tmp-t313-pack.cjs "$PACK" "$DESC" | grep '^PACK_RESULT=' | tee -a "$SUM" || { note "FAIL $V 建包"; return 1; }
  local OUT ID
  OUT=$(node scripts/clone-experiment.cjs --src "$BASE" --name "$NAME" --desc "$DESC" --pack "$PACK" 2>&1) || { echo "$OUT" | tail -5; note "FAIL $V 克隆"; return 1; }
  ID=$(echo "$OUT" | grep -a '^NEW_ID=' | tail -1 | cut -d= -f2)
  [ -n "$ID" ] || { echo "$OUT" | tail -5; note "FAIL $V 克隆无 NEW_ID"; return 1; }
  note "$V 实验=$ID 名称=$NAME 包=$PACK"
  bash scripts/tmp-t313-run-one.sh "$ID" "$PACK" 1800 > "logs/t313-run-$V.out" 2>&1
  local RC=$?
  cat "logs/t313-done-$ID.txt" 2>/dev/null | tee -a "$SUM"
  note "$V 跑批器退出码=$RC"
  return $RC
}

note "T313 阶段 1 开始 HEAD=$(git rev-parse --short HEAD)"
run_arm a0 t313-a0-mm-nodensity "t313A0-金狗68-只删捆绑密度" "T313 A0：现行做市判据只删 bundleBlockDensityPct>=55（同块双钱包占比子句原样保留），其余买点过滤不动；金狗集合 68 票召回测试" ; R0=$?
run_arm a2 t313-a2-mm-swap "t313A2-金狗68-识别层换口径" "T313 A2：做市识别层整体换口径——节奏键 ∧ 同块双钱包占比>=60 ∧ 开盘簇<=40 ∧ 价格带[80,600] ∧ 块数>=8 ∧ 跨度>=8（去掉捆绑密度/首块占比/庄无钱门/早熟窗/famous/集中度/dev）；金狗集合 68 票召回测试" ; R2=$?
note "T313 阶段 1 结束 rc_a0=$R0 rc_a2=$R2"
echo "STAGE1_DONE rc_a0=$R0 rc_a2=$R2" >> "$SUM"
