import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildEvidenceRecord,
  ingestLiveBalancesSnapshot,
  SENTINEL_EVIDENCE_TTL_MS,
  SentinelEvidenceStore,
} from "./sentinel-live-evidence";

const NOW = Date.parse("2027-01-02T14:20:00.000Z");
const LIVE = {
  ts: "2027-01-02T14:19:46.204Z",
  runway: { status: "VERIFIED", usd: 41.7, http: 200 },
  heygen: { status: "VERIFIED", remainingBalance: 53.93, http: 200 },
  elevenlabs: { status: "VERIFIED", remainingChars: 789082, http: 200 },
  fal: { status: "VERIFIED", currentBalanceUsd: 9.13, http: 200 },
  gemini: { status: "VERIFIED", modelsCount: 50, http: 200 },
};

describe("sentinel-live-evidence (Issue #320 Phase 1)", () => {
  it("ingests live-balances, isolates by account scope, and treats catalog_only Gemini as UNKNOWN financially", () => {
    const store = new SentinelEvidenceStore();
    ingestLiveBalancesSnapshot(store, "qa-isolated", "github-actions:live-balances:53309595379", LIVE, NOW);

    assert.equal(store.evaluate("qa-isolated", "runway", NOW).state, "READY");
    assert.equal(store.evaluate("qa-isolated", "fal", NOW).state, "READY");
    assert.equal(store.evaluate("qa-isolated", "elevenlabs", NOW).state, "READY");
    assert.equal(store.evaluate("qa-isolated", "heygen", NOW).state, "READY");
    assert.equal(store.evaluate("qa-isolated", "gemini", NOW).state, "UNKNOWN");
    assert.equal(store.evaluate("other-customer", "runway", NOW).state, "UNKNOWN");
  });

  it("fails closed when evidence expires or timestamp is in the future", () => {
    const store = new SentinelEvidenceStore();
    ingestLiveBalancesSnapshot(store, "qa-isolated", "github-actions:live-balances:53309595379", LIVE, NOW);
    const expiredAt = NOW + SENTINEL_EVIDENCE_TTL_MS + 1000;
    const ev = store.evaluate("qa-isolated", "runway", expiredAt);
    assert.equal(ev.state, "UNKNOWN");
    assert.equal(ev.expired, true);
    assert.equal(ev.reason, "EVIDENCE_EXPIRED");

    assert.throws(() =>
      buildEvidenceRecord(
        {
          accountScope: "qa-isolated",
          provider: "runway",
          status: "VERIFIED",
          balance: 10,
          unit: "usd",
          httpStatus: 200,
          observedAtUtc: new Date(NOW + 3600_000).toISOString(),
          sourceRef: "github-actions:live-balances:999",
        },
        NOW,
      ),
    );
  });

  it("blocks secrets in provenance and guarantees idempotent concurrent upserts", async () => {
    const store = new SentinelEvidenceStore();
    assert.throws(() =>
      buildEvidenceRecord(
        {
          accountScope: "qa-isolated",
          provider: "runway",
          status: "VERIFIED",
          balance: 10,
          unit: "usd",
          httpStatus: 200,
          observedAtUtc: LIVE.ts,
          sourceRef: "sk_live_secretvalue123",
        },
        NOW,
      ),
    );

    const rec = buildEvidenceRecord(
      {
        accountScope: "qa-isolated",
        provider: "runway",
        status: "VERIFIED",
        balance: 41.7,
        unit: "usd",
        httpStatus: 200,
        observedAtUtc: LIVE.ts,
        sourceRef: "github-actions:live-balances:53309595379",
      },
      NOW,
    );
    const results = await Promise.all(Array.from({ length: 6 }, () => Promise.resolve(store.upsert(rec))));
    assert.equal(results.filter((r) => r.inserted).length, 1);
  });
});
