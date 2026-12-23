import assert from "node:assert/strict";
import test from "node:test";
import { GapFillBudget, memoryGapFillStore, parseScopedGapFill } from "./gap-fill";

const REQ_A = "2039d475-ab8a-496d-9d4d-51d48f1dc044";
const REQ_B = "11111111-2222-4333-8444-555555555555";

test("parseScopedGapFill scopes strictly to the matching request UUID and enforces safety bounds", () => {
  const cfg = parseScopedGapFill(`${REQ_A}:164:26:0.04`, REQ_A);
  assert.deepEqual(cfg, {
    requestId: REQ_A,
    maxExtraImages: 164,
    maxTotalUsd: 26,
    externalFixedUsd: 0.04,
  });
  assert.equal(parseScopedGapFill(`${REQ_A}:164:26:0.04`, REQ_B), null);
  assert.equal(parseScopedGapFill(`${REQ_A}:164:31:0.04`, REQ_A), null, "rejects > MAX_SCOPED_REQUEST_BUDGET_USD");
  assert.equal(parseScopedGapFill(`${REQ_A}:300:26:0.04`, REQ_A), null, "rejects > 250 extra images");
  assert.equal(parseScopedGapFill(`${REQ_A}:0:26`, REQ_A), null);
  assert.equal(parseScopedGapFill(undefined, REQ_A), null);
});

test("GapFillBudget is idempotent per shot, enforces maxExtraImages, never widens on reopen, and releases zero-charge slots", async () => {
  const store = memoryGapFillStore();
  const cfg = { requestId: REQ_A, maxExtraImages: 2, maxTotalUsd: 26, externalFixedUsd: 0.04 };
  const b = await GapFillBudget.open(store, cfg);
  assert.equal(await b.reserve("shot-1"), true);
  assert.equal(await b.reserve("shot-1"), true, "idempotent for same shot");
  assert.equal(await b.reserve("shot-2"), true);
  assert.equal(await b.reserve("shot-3"), false, "refuses beyond maxExtraImages");

  await b.release("shot-2");
  assert.equal(await b.reserve("shot-3"), true, "slot freed only after zero-charge release");

  const reopened = await GapFillBudget.open(store, { ...cfg, maxExtraImages: 50, maxTotalUsd: 30, styleId: "fullbleed-style-1234" });
  assert.equal(reopened.snapshot().maxExtraImages, 2, "never widens existing cap");
  assert.equal(reopened.snapshot().maxTotalUsd, 26, "never widens existing total USD ceiling");
  assert.equal(reopened.styleId, "fullbleed-style-1234");
  assert.equal(await reopened.reserve("shot-4"), false);

  const withStyle = parseScopedGapFill(`${REQ_A}:164:27:0.18:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee`, REQ_A);
  assert.equal(withStyle?.styleId, "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
  assert.equal(withStyle?.externalFixedUsd, 0.18);
  assert.equal(withStyle?.maxTotalUsd, 27);
});
