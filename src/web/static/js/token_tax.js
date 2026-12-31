/**
 * 代币税率信息展示公共模块（UMD）：网站各处代币信息统一渲染税率徽章。
 * 数据来源：后端各 token/signal/trade 响应上的 token_tax 对象（token_tax_profiles 行）：
 *   { buy_tax_bps, sell_tax_bps, is_tax_token, protocol_fee_bps, read_status, ... }
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.TokenTax = factory();
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  function pct(bps) {
    if (bps === null || bps === undefined || bps === '') return null;
    var n = Number(bps);
    if (!isFinite(n)) return null;
    var v = Math.round((n / 100) * 100) / 100;
    return v + '%';
  }

  function normalize(tax) {
    if (!tax || typeof tax !== 'object') return null;
    if (tax.read_status && tax.read_status !== 'ok') return null;
    var buy = Number(tax.buy_tax_bps);
    var sell = Number(tax.sell_tax_bps);
    if (tax.buy_tax_bps === null || tax.buy_tax_bps === undefined || !isFinite(buy)) return null;
    if (tax.sell_tax_bps === null || tax.sell_tax_bps === undefined || !isFinite(sell)) return null;
    var protoRaw = tax.protocol_fee_bps;
    var proto = (protoRaw === null || protoRaw === undefined || protoRaw === '') ? 100 : Number(protoRaw);
    if (!isFinite(proto)) proto = 100;
    return {
      buy: buy,
      sell: sell,
      protocol: proto,
      totalBuy: buy + proto,
      totalSell: sell + proto,
      isTax: buy > 0 || sell > 0
    };
  }

  function text(tax) {
    var n = normalize(tax);
    if (!n) return '';
    var head = n.isTax
      ? '买税 ' + pct(n.buy) + ' / 卖税 ' + pct(n.sell)
      : '无交易税';
    return head + '（含协议费 买 ' + pct(n.totalBuy) + ' / 卖 ' + pct(n.totalSell) + '）';
  }

  function shortText(tax) {
    var n = normalize(tax);
    if (!n) return '';
    if (!n.isTax) return '无税·费' + pct(n.protocol);
    return '税' + pct(n.buy) + '/' + pct(n.sell) + '·实扣' + pct(n.totalBuy) + '/' + pct(n.totalSell);
  }

  function title(tax) {
    var n = normalize(tax);
    if (!n) return '';
    return '买入税 ' + pct(n.buy) + ' + 协议费 ' + pct(n.protocol) + ' = 买入实扣 ' + pct(n.totalBuy) +
      '；卖出税 ' + pct(n.sell) + ' + 协议费 ' + pct(n.protocol) + ' = 卖出实扣 ' + pct(n.totalSell);
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function badgeHtml(tax, opts) {
    var n = normalize(tax);
    if (!n) return '';
    opts = opts || {};
    var compact = !!opts.compact;
    var cls = n.isTax
      ? 'inline-flex items-center px-1 py-0.5 rounded text-[10px] font-medium bg-red-900/70 text-red-300 border border-red-700'
      : 'inline-flex items-center px-1 py-0.5 rounded text-[10px] font-medium bg-green-900/60 text-green-300 border border-green-700';
    var label = compact ? shortText(tax) : text(tax);
    return '<span class="token-tax-badge ' + cls + '" title="' + esc(title(tax)) + '">' + esc(label) + '</span>';
  }

  function taxOf(obj) {
    if (!obj || typeof obj !== 'object') return null;
    return obj.token_tax || obj.tokenTax || null;
  }

  function renderInto(el, tax, opts) {
    if (!el) return;
    el.innerHTML = badgeHtml(tax, opts);
  }

  function ensureBadgeAfter(anchorEl, tax, opts) {
    if (!anchorEl || !anchorEl.parentNode) return;
    var el = anchorEl.parentNode.querySelector('.token-tax-inline');
    if (!el) {
      el = document.createElement('span');
      el.className = 'token-tax-inline ml-1 align-middle';
      anchorEl.parentNode.insertBefore(el, anchorEl.nextSibling);
    }
    renderInto(el, tax, opts);
  }

  // ── 异步税率档案加载（GET /api/tokens/tax?addresses=a,b,c）──
  var cache = Object.create(null);
  function normAddr(a) { return String(a || '').trim().toLowerCase(); }

  function fetchMany(addresses) {
    var list = [];
    var seen = Object.create(null);
    (addresses || []).forEach(function (a) {
      var k = normAddr(a);
      if (!k || seen[k] || Object.prototype.hasOwnProperty.call(cache, k)) return;
      seen[k] = true;
      list.push(k);
    });
    if (!list.length) return Promise.resolve(cache);
    var chunks = [];
    for (var i = 0; i < list.length; i += 150) chunks.push(list.slice(i, i + 150));
    return Promise.all(chunks.map(function (chunk) {
      var url = '/api/tokens/tax?addresses=' + encodeURIComponent(chunk.join(','));
      return fetch(url).then(function (r) { return r.json(); }).then(function (j) {
        if (!j || !j.success || !j.data || typeof j.data !== 'object') return;
        chunk.forEach(function (a) {
          cache[a] = j.data[a] || null;
        });
      }).catch(function () { /* 展示失败静默：不缓存，允许后续重试 */ });
    })).then(function () { return cache; });
  }

  function get(address) {
    var k = normAddr(address);
    return Object.prototype.hasOwnProperty.call(cache, k) ? cache[k] : null;
  }

  function fill(el, address, opts) {
    if (!el || !address) return Promise.resolve();
    var k = normAddr(address);
    return fetchMany([k]).then(function () {
      var tax = get(k);
      if (tax) renderInto(el, tax, opts);
    });
  }

  function hydrate(root) {
    var scope = (root && root.querySelectorAll) ? root : document;
    var els = Array.prototype.slice.call(scope.querySelectorAll('[data-tax-addr]'));
    if (!els.length) return Promise.resolve();
    var addrs = els.map(function (e) { return e.getAttribute('data-tax-addr'); });
    return fetchMany(addrs).then(function () {
      els.forEach(function (el) {
        var addr = el.getAttribute('data-tax-addr');
        var tax = get(addr);
        if (!tax) return;
        var compact = el.getAttribute('data-tax-compact') !== 'false';
        renderInto(el, tax, { compact: compact });
      });
    });
  }

  return {
    fetchMany: fetchMany,
    get: get,
    fill: fill,
    hydrate: hydrate,
    normalize: normalize,
    text: text,
    shortText: shortText,
    title: title,
    badgeHtml: badgeHtml,
    taxOf: taxOf,
    renderInto: renderInto,
    ensureBadgeAfter: ensureBadgeAfter
  };
});
