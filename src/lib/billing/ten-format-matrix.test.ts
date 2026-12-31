import assert from "node:assert/strict";
import test from "node:test";
import { buildTenFormatMatrix } from "./ten-format-matrix";

test("matriz de 10 formatos cubre todos los productos y cero formatos deficitarios", () => {
  const rows = buildTenFormatMatrix();
  assert.equal(rows.length, 10);
  const expectedIds = [
    "reel-30s", "reel-60s", "yt-5m", "yt-10m", "yt-15m",
    "yt-20m", "yt-25m", "yt-30m", "audio-podcast-30m", "video-podcast-30m",
  ];
  assert.deepEqual(rows.map((r) => r.id), expectedIds);
  for (const r of rows) {
    assert.equal(r.isLossMaking, false, `${r.id} no debe dar pérdida`);
    assert.ok(r.grossMarginPct >= 60, `${r.id} margen ${r.grossMarginPct}% < 60%`);
  }
});
