'use strict';
/**
 * buy-point run.mjs JS oracle sandbox preload: only freezes Date for
 * deterministic `bp-run-<ts>.json` filenames / `ranAt` (filesystem writes are
 * already isolated by the recorder's temp root). Zero DB/network.
 */
const FROZEN = Number(process.env.BP_FIXED_NOW || 1767225600000);
const RealDate = Date;
class FakeDate extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(FROZEN);
    else super(...args);
  }
  static now() { return FROZEN; }
}
global.Date = FakeDate;
