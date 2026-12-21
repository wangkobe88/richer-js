#!/usr/bin/env node
'use strict';
/**
 * 每日策略闭环：自动决策规则（仅 auto 模式使用；propose / interactive 不自动下结论）。
 * 纯函数，不读数据库、不改文件；输入 proposal JSON，输出 land / reject / hold_for_user。
 *
 * 用法：
 *   node decide.cjs --proposal proposal.json [--config config.json] [--policy policy.json]
 * 或 stdin 传入 proposal JSON：node decide.cjs --config config.json < proposal.json
 */
const fs = require('fs');
const path = require('path');

function mergePolicy(base, override) {
  return { ...(base || {}), ...(override || {}) };
}

function loadPolicy({ configFile, policyFile }) {
  const { loadMergedConfig } = require('./config.cjs');
  const cfg = loadMergedConfig({ configFile });
  let policy = mergePolicy({}, cfg.autoDecision || {});
  if (policyFile) policy = mergePolicy(policy, JSON.parse(fs.readFileSync(policyFile, 'utf8')));
  return policy;
}

function num(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function evaluateProposal(proposal, policy) {
  const p = policy || {};
  const checks = [];
  const add = (name, pass, detail) => checks.push({ name, pass, detail });

  const type = proposal && proposal.type;
  const mechanism = proposal && typeof proposal.mechanism === 'string' ? proposal.mechanism.trim() : '';
  if (p.requireMechanism !== false) {
    add('mechanism_present', mechanism.length >= 8, mechanism ? `机制长度 ${mechanism.length}` : '缺少机制说明');
  }

  const allowed = Array.isArray(p.allowedTypes) ? p.allowedTypes : [];
  const typeOk = allowed.includes(type)
    || (type === 'new_point_type' && p.allowNewPointType === true)
    || (type === 'new_factor_code' && p.allowNewFactorCode === true);
  add('type_auto_landable', typeOk, `type=${type || 'missing'} allowed=${allowed.join(',')}`);

  const ab = proposal && proposal.ab;
  if (!ab || ab.performed !== true) {
    add('ab_performed', false, '尚未提供引擎 A/B 结果');
    return {
      decision: 'hold_for_user',
      reasons: ['尚未跑引擎 A/B，不能自动落定'],
      checks,
    };
  }
  add('ab_performed', true, 'A/B 结果在场');

  const integrity = ab.integrity || {};
  const integrityOk = num(integrity.errorCount) === 0
    && num(integrity.writeFailCount) === 0
    && num(integrity.gateExceptionCount) === 0
    && num(integrity.buySignalUnmatched) === 0;
  if (p.requireIntegrityZeros !== false) {
    add('integrity_zero', integrityOk, JSON.stringify(integrity));
  }

  const overall = ab.overall || {};
  const deltaRoiPt = num(overall.deltaRoiPt);
  const treatmentRoiPct = num(overall.treatmentRoiPct);
  const deltaWinRatePt = num(overall.deltaWinRatePt);
  const volumeDropPct = num(ab.volumeDropPct) ?? num(overall.volumeDropPct);

  add('delta_roi_available', deltaRoiPt !== null, `deltaRoiPt=${deltaRoiPt}`);
  add('treatment_roi_floor', treatmentRoiPct === null || treatmentRoiPct >= (num(p.minTreatmentRoiPct) ?? 0),
    `treatmentRoiPct=${treatmentRoiPct} 门槛=${p.minTreatmentRoiPct ?? 0}`);

  const windows = Array.isArray(ab.windows) ? ab.windows : [];
  const deltaOf = (w) => {
    const c = num(w && w.control && w.control.roiPct);
    const t = num(w && w.treatment && w.treatment.roiPct);
    return c !== null && t !== null ? t - c : null;
  };
  const improved = windows.filter((w) => {
    const d = deltaOf(w);
    return d !== null && d > 0;
  }).length;
  const maxDrop = windows.reduce((mx, w) => {
    const d = deltaOf(w);
    return d === null ? mx : Math.max(mx, -d);
  }, 0);

  // 近窗核心优先（2026-12-21 用户强调）：近期窗口 w0/w1（可配 recentWindowKeys）的胜率/ROI/交易次数
  // 是主判据；允许为了近窗效果一定程度折损远窗，但远窗须满足「不要太差」护栏。
  const recentKeys = Array.isArray(p.recentWindowKeys) && p.recentWindowKeys.length ? p.recentWindowKeys : ['w0', 'w1'];
  const recentWs = windows.filter((w) => w && recentKeys.includes(w.key));
  const farWs = windows.filter((w) => w && !recentKeys.includes(w.key));
  if (recentWs.length > 0) {
    const recentImproved = recentWs.filter((w) => {
      const d = deltaOf(w);
      return d !== null && d > 0;
    }).length;
    const recentMaxDrop = recentWs.reduce((mx, w) => {
      const d = deltaOf(w);
      return d === null ? mx : Math.max(mx, -d);
    }, 0);
    const recentDeltas = recentWs.map(deltaOf).filter((x) => x !== null);
    const recentAvgDelta = recentDeltas.length
      ? recentDeltas.reduce((s, x) => s + x, 0) / recentDeltas.length
      : null;
    const recentDeltaRoiPt = num(ab.recent && ab.recent.deltaRoiPt) ?? recentAvgDelta;
    const minRecentImproved = num(p.minRecentWindowsImproved) ?? 2;
    const maxRecentDrop = num(p.maxRecentWindowRoiDropPt) ?? 1.5;
    const minRecentDelta = num(p.minRecentDeltaRoiPt) ?? 1;
    add('recent_delta_roi_positive', recentDeltaRoiPt !== null && recentDeltaRoiPt >= minRecentDelta,
      `recent deltaRoiPt=${recentDeltaRoiPt === null ? null : +recentDeltaRoiPt.toFixed(2)} 门槛=${minRecentDelta}`);
    add('recent_windows_improved', recentImproved >= minRecentImproved,
      `recent(${recentKeys.join('/')}) improved=${recentImproved}/${recentWs.length} 门槛=${minRecentImproved}`);
    add('recent_no_collapse', recentMaxDrop <= maxRecentDrop,
      `recent maxWindowRoiDropPt=${recentMaxDrop.toFixed(2)} 门槛=${maxRecentDrop}`);
    const recentWinRateDelta = num(ab.recent && ab.recent.deltaWinRatePt);
    if (recentWinRateDelta !== null) {
      add('recent_delta_winrate_non_negative', recentWinRateDelta >= 0,
        `recent deltaWinRatePt=${recentWinRateDelta}`);
    }
    if (farWs.length > 0) {
      const farMaxDrop = farWs.reduce((mx, w) => {
        const d = deltaOf(w);
        return d === null ? mx : Math.max(mx, -d);
      }, 0);
      const farDeltas = farWs.map(deltaOf).filter((x) => x !== null);
      const farAvgDelta = farDeltas.length ? farDeltas.reduce((s, x) => s + x, 0) / farDeltas.length : null;
      const maxFarDrop = num(p.maxFarWindowRoiDropPt) ?? 6;
      const minFarAvgDelta = num(p.minFarWindowAvgDeltaRoiPt) ?? -4;
      add('far_no_collapse', farMaxDrop <= maxFarDrop,
        `far maxWindowRoiDropPt=${farMaxDrop.toFixed(2)} 门槛=${maxFarDrop}`);
      add('far_avg_not_too_bad', farAvgDelta === null || farAvgDelta >= minFarAvgDelta,
        `far avgDeltaRoiPt=${farAvgDelta === null ? null : +farAvgDelta.toFixed(2)} 门槛=${minFarAvgDelta}`);
    }
  } else {
    // 无近期窗口键（兼容旧口径）：保留全窗门槛
    add('delta_roi_positive', deltaRoiPt !== null && deltaRoiPt >= (num(p.minDeltaRoiPt) ?? 0), `deltaRoiPt=${deltaRoiPt} 门槛=${p.minDeltaRoiPt ?? 0}`);
    add('delta_winrate_non_negative', deltaWinRatePt === null || deltaWinRatePt >= 0, `deltaWinRatePt=${deltaWinRatePt}`);
    const minWindowsImproved = num(p.minWindowsImproved) ?? 4;
    add('windows_improved', windows.length > 0 && improved >= minWindowsImproved,
      `improved=${improved}/${windows.length} 门槛=${minWindowsImproved}`);
    add('no_window_collapse', windows.length > 0 && maxDrop <= (num(p.maxWindowRoiDropPt) ?? 3),
      `maxWindowRoiDropPt=${maxDrop.toFixed(2)} 门槛=${p.maxWindowRoiDropPt ?? 3}`);
  }

  const top5Miss = num(ab.top5Miss) ?? 0;
  const graduationMiss = num(ab.graduationMiss) ?? 0;
  add('top5_protected', top5Miss <= (num(p.maxTop5Miss) ?? 0), `top5Miss=${top5Miss}`);
  add('graduation_protected', graduationMiss <= (num(p.maxGraduationMiss) ?? 0), `graduationMiss=${graduationMiss}`);

  if (volumeDropPct !== null) {
    add('volume_drop_ok', volumeDropPct <= (num(p.maxVolumeDropPct) ?? 50),
      `volumeDropPct=${volumeDropPct} 门槛=${p.maxVolumeDropPct ?? 50}`);
  }

  const hardRejectNames = ['integrity_zero', 'delta_roi_positive', 'windows_improved', 'recent_delta_roi_positive', 'recent_windows_improved', 'recent_no_collapse', 'far_no_collapse', 'far_avg_not_too_bad'];
  const failedHard = checks.filter((c) => !c.pass && hardRejectNames.includes(c.name));
  // integrity 不过或缺 A/B 或明显不达标 → 不采纳；其余取舍类失败 → 交用户裁定
  if (!integrityOk && p.requireIntegrityZeros !== false) {
    return { decision: 'reject', reasons: checks.filter((c) => !c.pass).map((c) => c.detail), checks };
  }
  if (deltaRoiPt === null) {
    return { decision: 'hold_for_user', reasons: ['缺少 deltaRoiPt'], checks };
  }
  if (failedHard.length) {
    return { decision: 'reject', reasons: checks.filter((c) => !c.pass).map((c) => c.detail), checks };
  }
  const failed = checks.filter((c) => !c.pass);
  if (failed.length) {
    return { decision: 'hold_for_user', reasons: failed.map((c) => c.detail), checks };
  }
  return { decision: 'land', reasons: ['全部自动决策闸门通过'], checks };
}

function readProposal(file) {
  if (file) return JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
  return JSON.parse(fs.readFileSync(0, 'utf8'));
}

function main() {
  const argv = process.argv.slice(2);
  const arg = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log('用法：node decide.cjs --proposal proposal.json [--config config.json] [--policy policy.json]');
    return;
  }
  const policy = loadPolicy({ configFile: arg('--config'), policyFile: arg('--policy') });
  const proposal = readProposal(arg('--proposal'));
  const r = evaluateProposal(proposal, policy);
  console.log(JSON.stringify({ ...r, evaluatedAt: new Date().toISOString() }, null, 2));
  process.exit(r.decision === 'land' ? 0 : r.decision === 'reject' ? 10 : 11);
}

module.exports = { evaluateProposal, loadPolicy, mergePolicy };

if (require.main === module) {
  try {
    main();
  } catch (e) {
    console.error('FATAL ' + (e.stack || e.message));
    process.exit(1);
  }
}
