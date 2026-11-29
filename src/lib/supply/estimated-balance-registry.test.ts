import test from "node:test";
import assert from "node:assert/strict";
import { appendEstimatedBalance, viewEstimatedBalance, type EstimatedBalanceDeclaration } from "./estimated-balance-registry";

const now = Date.parse("2026-11-29T19:21:00Z");
const valid: EstimatedBalanceDeclaration = {
  provider: "openai",
  amountUsd: 50,
  recordedAt: "2026-11-29T18:00:00.000Z",
  source: "owner_dashboard",
  expiresAt: "2026-12-06T18:00:00.000Z",
};

test("a usable declaration stays ESTIMATED and GRAY and is never REAL or GREEN", () => {
  const added = appendEstimatedBalance([], valid);
  assert.equal(added.ok, true);
  if (!added.ok) return;
  const view = viewEstimatedBalance({ history: added.history, provider: "openai", nowMs: now, consumptionUsd: 10, commitmentsUsd: 5, reservationsUsd: 0 });
  assert.equal(view.usable, true);
  assert.equal(view.freeUsd, 35);
  assert.equal(view.balanceStatus, "ESTIMATED");
  assert.equal(view.operationalLevel, "GRAY");
  assert.equal(view.balanceApi, false);
  assert.equal(view.source, "owner_dashboard");
  assert.equal(view.recordedAt, valid.recordedAt);
  assert.equal(view.expiresAt, valid.expiresAt);
  assert.notEqual(view.balanceStatus, "REAL");
  assert.notEqual(view.operationalLevel, "GREEN");
});

test("expired or missing declarations are not usable and do not invent a balance", () => {
  const missing = viewEstimatedBalance({ history: [], provider: "anthropic", nowMs: now });
  assert.equal(missing.usable, false);
  assert.equal(missing.reason, "MISSING");
  assert.equal(missing.freeUsd, null);
  assert.equal(missing.balanceStatus, "ESTIMATED");

  const added = appendEstimatedBalance([], valid);
  assert.equal(added.ok, true);
  if (!added.ok) return;
  const expired = viewEstimatedBalance({ history: added.history, provider: "openai", nowMs: Date.parse("2026-12-06T18:00:00.000Z") });
  assert.equal(expired.usable, false);
  assert.equal(expired.expired, true);
  assert.equal(expired.reason, "EXPIRED");
  assert.equal(expired.freeUsd, null);
  assert.equal(expired.amountUsd, 50);
});

test("manual updates are append-only and reject incomplete figures", () => {
  const first = appendEstimatedBalance([], valid);
  assert.equal(first.ok, true);
  if (!first.ok) return;
  const second = appendEstimatedBalance(first.history, { ...valid, amountUsd: 40, recordedAt: "2026-11-29T19:00:00.000Z", source: "owner_invoice" });
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.history.length, 2);
  assert.equal(first.history.length, 1);
  const view = viewEstimatedBalance({ history: second.history, provider: "openai", nowMs: now });
  assert.equal(view.amountUsd, 40);
  assert.equal(view.source, "owner_invoice");

  for (const bad of [
    { ...valid, amountUsd: -1 },
    { ...valid, source: "  " },
    { ...valid, recordedAt: "n/a" },
    { ...valid, expiresAt: valid.recordedAt },
    { ...valid, expiresAt: "2026-11-29T17:00:00.000Z" },
  ]) {
    const rejected = appendEstimatedBalance(first.history, bad);
    assert.equal(rejected.ok, false);
  }
});

test("t1024u owner-console figures are ESTIMATED/GRAY; 24h staleness is independent of prepaid credit expiry", () => {
  const recordedAt = "2026-11-29T19:26:00.000Z";
  const expiresAt = "2026-11-30T19:26:00.000Z";
  const openai: EstimatedBalanceDeclaration = {
    provider: "openai",
    amountUsd: 16.38,
    recordedAt,
    source: "owner_console_screenshot",
    expiresAt,
    autoRecharge: false,
    prepaidCreditExpiresAt: "2027-10-31",
  };
  const anthropic: EstimatedBalanceDeclaration = {
    provider: "anthropic",
    amountUsd: 28.23,
    recordedAt,
    source: "owner_console_screenshot",
    expiresAt,
    autoRecharge: false,
    prepaidCreditExpiresAt: null,
  };
  const first = appendEstimatedBalance([], openai);
  assert.equal(first.ok, true);
  if (!first.ok) return;
  const both = appendEstimatedBalance(first.history, anthropic);
  assert.equal(both.ok, true);
  if (!both.ok) return;

  const asOf = Date.parse("2026-11-29T19:33:38.000Z");
  const openaiView = viewEstimatedBalance({
    history: both.history,
    provider: "openai",
    nowMs: asOf,
    consumptionUsd: 0,
    commitmentsUsd: 0.415,
    reservationsUsd: 6.33,
  });
  assert.equal(openaiView.usable, true);
  assert.equal(openaiView.freeUsd, 9.635);
  assert.equal(openaiView.balanceStatus, "ESTIMATED");
  assert.equal(openaiView.operationalLevel, "GRAY");
  assert.equal(openaiView.autoRecharge, false);
  assert.equal(openaiView.prepaidCreditExpiresAt, "2027-10-31");
  assert.equal(openaiView.expiresAt, expiresAt);
  assert.notEqual(openaiView.balanceStatus, "REAL");
  assert.notEqual(openaiView.operationalLevel, "GREEN");

  const anthropicView = viewEstimatedBalance({
    history: both.history,
    provider: "anthropic",
    nowMs: asOf,
    consumptionUsd: 0,
    commitmentsUsd: 0.1399,
    reservationsUsd: 0.897,
  });
  assert.equal(anthropicView.usable, true);
  assert.equal(anthropicView.freeUsd, 27.1931);
  assert.equal(anthropicView.balanceStatus, "ESTIMATED");
  assert.equal(anthropicView.operationalLevel, "GRAY");
  assert.equal(anthropicView.prepaidCreditExpiresAt, null);

  const afterWindow = viewEstimatedBalance({
    history: both.history,
    provider: "openai",
    nowMs: Date.parse("2026-11-30T19:26:00.000Z"),
    consumptionUsd: 0,
    commitmentsUsd: 0.415,
    reservationsUsd: 6.33,
  });
  assert.equal(afterWindow.usable, false);
  assert.equal(afterWindow.expired, true);
  assert.equal(afterWindow.reason, "EXPIRED");
  assert.equal(afterWindow.freeUsd, null);
  assert.equal(afterWindow.prepaidCreditExpiresAt, "2027-10-31");
  assert.equal(afterWindow.amountUsd, 16.38);
});

test("an observation still fresh is unusable after prepaid credit expiry, without mixing the two clocks", () => {
  const declaration: EstimatedBalanceDeclaration = {
    provider: "openai",
    amountUsd: 50,
    recordedAt: "2026-11-29T18:00:00.000Z",
    source: "owner_console_screenshot",
    expiresAt: "2026-11-30T18:00:00.000Z",
    autoRecharge: false,
    prepaidCreditExpiresAt: "2026-11-29T19:00:00.000Z",
  };
  const added = appendEstimatedBalance([], declaration);
  assert.equal(added.ok, true);
  if (!added.ok) return;
  const afterCredit = viewEstimatedBalance({
    history: added.history,
    provider: "openai",
    nowMs: Date.parse("2026-11-29T20:00:00.000Z"),
  });
  assert.equal(afterCredit.usable, false);
  assert.equal(afterCredit.freeUsd, null);
  assert.equal(afterCredit.reason, "PREPAID_CREDIT_EXPIRED");
  assert.equal(afterCredit.expired, false);
  assert.equal(afterCredit.expiresAt, declaration.expiresAt);
  assert.equal(afterCredit.prepaidCreditExpiresAt, "2026-11-29T19:00:00.000Z");
  assert.equal(afterCredit.amountUsd, 50);
  assert.equal(afterCredit.balanceStatus, "ESTIMATED");
  assert.equal(afterCredit.operationalLevel, "GRAY");

  const beforeCredit = viewEstimatedBalance({
    history: added.history,
    provider: "openai",
    nowMs: Date.parse("2026-11-29T18:30:00.000Z"),
  });
  assert.equal(beforeCredit.usable, true);
  assert.equal(beforeCredit.freeUsd, 50);
  assert.equal(beforeCredit.reason, undefined);

  // Date-only expiry is inclusive of that day in America/Cancun.
  const dated: EstimatedBalanceDeclaration = {
    ...declaration,
    expiresAt: "2027-12-01T00:00:00.000Z",
    prepaidCreditExpiresAt: "2027-10-31",
  };
  const datedHist = appendEstimatedBalance([], dated);
  assert.equal(datedHist.ok, true);
  if (!datedHist.ok) return;
  const stillOnExpiryDay = viewEstimatedBalance({
    history: datedHist.history,
    provider: "openai",
    nowMs: Date.parse("2027-10-31T23:59:59-05:00"),
  });
  assert.equal(stillOnExpiryDay.usable, true);
  const nextMorning = viewEstimatedBalance({
    history: datedHist.history,
    provider: "openai",
    nowMs: Date.parse("2027-11-01T00:00:00-05:00"),
  });
  assert.equal(nextMorning.usable, false);
  assert.equal(nextMorning.reason, "PREPAID_CREDIT_EXPIRED");
  assert.equal(nextMorning.freeUsd, null);
  assert.equal(nextMorning.prepaidCreditExpiresAt, "2027-10-31");
  assert.equal(nextMorning.expiresAt, dated.expiresAt);
});
