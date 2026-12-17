'use strict';
// 写库：把圈选出的缺口金狗补进集合 afd3c34f（addToken 写行 + enqueueSync 串行同步 ticks/events）
// 182 跑；后台 setsid nohup（同步 122 张可能较久）。
const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const { CaseCollectionService } = require('../src/web/services/CaseCollectionService');

const COLLECTION = 'afd3c34f-19d7-431a-a13f-19d94f9aab0c';
const LIST = path.join(__dirname, '../logs/gd-golden-add-20261212.json');

async function main() {
  const svc = new CaseCollectionService();
  const list = JSON.parse(fs.readFileSync(LIST, 'utf8'));
  console.log(`[add-golden] 待添加 ${list.length} 张 → 集合 ${COLLECTION.slice(0, 8)}`);

  let added = 0, skipped = 0, failed = 0;
  for (const g of list) {
    try {
      await svc.addToken(COLLECTION, { tokenAddress: g.address });
      added++;
    } catch (e) {
      if (e.status === 409) { skipped++; console.log(`[skip] 已在集合 ${g.address}`); }
      else { failed++; console.error(`[FAIL] 添加失败 ${g.address}: ${e.message}`); }
    }
    if ((added + skipped + failed) % 20 === 0) console.log(`[add] 进度 ${added + skipped + failed}/${list.length}（added=${added} skipped=${skipped} failed=${failed}）`);
  }
  console.log(`[add-golden] 添加行完成: added=${added} skipped=${skipped} failed=${failed}`);

  // 等自动同步链跑完（addToken 内部 enqueueSync 入队；串行链）
  console.log('[add-golden] 等待同步链完成...');
  await svc._chain;
  console.log('[add-golden] 同步链完成');

  const status = await svc.syncStatus(COLLECTION);
  console.log(`[add-golden] 同步汇总: total=${status.summary.total} synced=${status.summary.synced} failed=${status.summary.failed} pending=${status.summary.pending} syncing=${status.summary.syncing}`);
  const failedTokens = status.tokens.filter((t) => t.syncState === 'failed');
  if (failedTokens.length) {
    console.error(`[add-golden] ${failedTokens.length} 张同步失败:`);
    for (const t of failedTokens) console.error(`  ${t.tokenAddress}: ${t.syncError}`);
  }
  console.log('[add-golden] DONE');
  process.exit(failed || failedTokens.length ? 2 : 0);
}
main().catch((e) => { console.error('[add-golden] FATAL:', e.message); process.exit(1); });
