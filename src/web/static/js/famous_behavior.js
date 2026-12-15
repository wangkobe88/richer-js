/**
 * famous 钱包行为分组——页面侧展示口径（T320，2026-12-15 用户「信号页和 ticks 页上 famous 标记的浮框
 * 要不要显示分组名：要」）。
 *
 * 数据源 = GET /api/rosters/famous-wallets 的两段（名单 config/rosters/famous-copy-wallets.json 原样透传）：
 *   data.behavior          { 钱包(小写): 分组id }——极短收割 scalper / 中短波段 swing / 长持 holder /
 *                          快进不清仓 partial / 样本不足 unknown
 *   data.behaviorTaxonomy  { 分组id: { label, rule } }
 *
 * 本文件零 DOM 零网络：只做「接口两段 → 查询表」「钱包 → 分组中文名」「钱包 → 浮框行」。
 * 分组的中文名只认名单 behaviorTaxonomy.label（单一真相源 = 名单文件）——这里刻意不内置一份回落表：
 * 名单改了名而页面还显示旧名，比显示分组 id 更糟；taxonomy 缺这个 id 的 label 时原样显示分组 id（看得出来）。
 * 名单没有 behavior 段 / behavior 不是对象 → normalize 返回 null（= 不出分组行，页面脚本各自判空）。
 * UMD 形态——浏览器挂 window.FamousBehavior，Node 下 module.exports 供单测。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FamousBehavior = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /**
   * 接口两段 → 查询表。
   * @param {Object|null|undefined} behavior   { 钱包: 分组id }
   * @param {Object|null|undefined} taxonomy   { 分组id: { label, rule } }
   * @returns {{byWallet: Map<string,string>, labels: Object<string,string>}|null}
   *   behavior 不是对象（名单没有这一段 / 旧版 web-server 没返回）→ null；钱包键统一小写（重复键首个为准）；
   *   labels 只收 taxonomy 里带非空 label 的分组
   */
  function normalize(behavior, taxonomy) {
    if (!behavior || typeof behavior !== 'object' || Array.isArray(behavior)) return null;
    const labels = {};
    if (taxonomy && typeof taxonomy === 'object' && !Array.isArray(taxonomy)) {
      for (const id of Object.keys(taxonomy)) {
        const def = taxonomy[id];
        if (def && typeof def === 'object' && typeof def.label === 'string' && def.label) labels[id] = def.label;
      }
    }
    const byWallet = new Map();
    for (const wallet of Object.keys(behavior)) {
      const group = behavior[wallet];
      if (typeof group !== 'string' || !group) continue;
      const w = wallet.toLowerCase();
      if (!byWallet.has(w)) byWallet.set(w, group);
    }
    return { byWallet, labels };
  }

  /**
   * 钱包的行为分组中文名。
   * @param {ReturnType<normalize>|null|undefined} table
   * @param {string} wallet
   * @returns {string|null} 名单里这个钱包的分组 label；taxonomy 没有这个分组的 label → 原样分组 id；
   *   表未加载 / 钱包不在 behavior 段 → null
   */
  function groupLabel(table, wallet) {
    if (!table || !wallet) return null;
    const group = table.byWallet.get(String(wallet).toLowerCase());
    if (!group) return null;
    return table.labels[group] || group;
  }

  /**
   * 浮框行文案。
   * @returns {string|null} `分组: 中短波段`；没分组 / 表未加载 → null（调用方不加这一行）
   */
  function groupLine(table, wallet) {
    const label = groupLabel(table, wallet);
    return label ? '分组: ' + label : null;
  }

  return { normalize, groupLabel, groupLine };
}));
