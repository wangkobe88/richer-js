#!/usr/bin/env node
'use strict';
/**
 * OQ-4 external strategy-pack snapshot generator: exports the live JS
 * `deploy-trading-strategy.cjs` PACK_DEFINITION + ENTRY_DESC into the
 * versioned JSON data file `config/strategy-packs/<name>.json`
 * (Rust `strategy deploy` reads this instead of hardcoding content).
 *
 * Zero DB / zero network.
 * Usage:
 *   node scripts/rust-parity/m3-tools-pack-snapshot.cjs          # write
 *   node scripts/rust-parity/m3-tools-pack-snapshot.cjs --check  # byte compare
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..', '..');
const deploy = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));
const src = fs.readFileSync(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'), 'utf8');
const m = src.match(/^const ENTRY_DESC = (.+);$/m);
if (!m) throw new Error('ENTRY_DESC anchor missing');
const ENTRY_DESC = vm.runInNewContext(`(${m[1]})`);
if (typeof ENTRY_DESC !== 'string') throw new Error('ENTRY_DESC not string');

const doc = {
  schemaVersion: 1,
  name: deploy.ENTRY_NAME,
  description: ENTRY_DESC,
  version: 0,
  definition: deploy.PACK_DEFINITION,
};
const text = `${JSON.stringify(doc, null, 2)}\n`;
const outDir = path.join(ROOT, 'config', 'strategy-packs');
const outPath = path.join(outDir, `${deploy.ENTRY_NAME}.json`);
if (process.argv.includes('--check')) {
  const cur = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : null;
  if (cur !== text) {
    console.error(`MISMATCH ${outPath}`);
    process.exit(1);
  }
  console.log(`OK --check：${path.relative(ROOT, outPath)} 字节一致`);
} else {
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(outPath, text, 'utf8');
  console.log(`wrote ${path.relative(ROOT, outPath)}（buy ${deploy.PACK_DEFINITION.buyLegs.length} / sell ${deploy.PACK_DEFINITION.sellLegs.length} 腿）`);
}
