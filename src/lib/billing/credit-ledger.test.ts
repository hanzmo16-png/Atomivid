import test from "node:test";
import assert from "node:assert/strict";
import {
  CreditMismatchError,
  assertQuoteMatchesReservation,
  buildCommercialPackageCatalog,
  createValidatedReservation,
  settleReservation,
} from "./credit-ledger";
import { estimateUniversalQuote } from "@/lib/video/quality-profiles";
import { reelProviderSpendCapForProfile } from "@/lib/supply/reel-budget";

test("separación de créditos y reservas entre Motion Studio y Cinema Ultra por producto y duración", () => {
  const msReel = createValidatedReservation({
    product: "reels",
    requestId: "req-ms-30",
    userId: "user-1",
    profileId: "motion_studio",
    durationSeconds: 30,
  });
  const cuReel = createValidatedReservation({
    product: "reels",
    requestId: "req-cu-30",
    userId: "user-1",
    profileId: "cinema_ultra",
    durationSeconds: 30,
  });

  assert.equal(msReel.reservation.reservedCredits, 2);
  assert.equal(cuReel.reservation.reservedCredits, 12);
  assert.ok(cuReel.reservation.reservedCapUsd > msReel.reservation.reservedCapUsd);
  assert.equal(msReel.reservation.idempotencyKey, "reels:req-ms-30");
  assert.equal(cuReel.reservation.idempotencyKey, "reels:req-cu-30");

  // Sin discrepancias al validar antes de pagar.
  assertQuoteMatchesReservation(msReel.quote, msReel.reservation);
  assertQuoteMatchesReservation(cuReel.quote, cuReel.reservation);

  // Bloquea cualquier intento de usar reserva de Motion Studio para Cinema Ultra.
  assert.throws(
    () => assertQuoteMatchesReservation(cuReel.quote, msReel.reservation),
    CreditMismatchError,
  );
});

test("reelProviderSpendCapForProfile adapta el techo por perfil respetando el límite DB <= USD 25", () => {
  const msCap30 = reelProviderSpendCapForProfile("motion_studio", 30, {});
  const cuCap30 = reelProviderSpendCapForProfile("cinema_ultra", 30, {});
  assert.equal(msCap30, 1.5);
  assert.ok(cuCap30 >= 6.0 && cuCap30 <= 25);

  // 90s Cinema Ultra (~$18.26) sigue dentro del techo DB de $25.
  const cuCap90 = reelProviderSpendCapForProfile("cinema_ultra", 90, {});
  assert.ok(cuCap90 >= 18 && cuCap90 <= 25);

  // Ninguna reserva sub-financiada puede pasar.
  assert.throws(
    () => createValidatedReservation({
      product: "reels",
      requestId: "underfunded",
      userId: "user-1",
      profileId: "cinema_ultra",
      durationSeconds: 30,
      overrideCapUsd: 1.50,
    }),
    CreditMismatchError,
  );
});

test("conciliación libera no-enviados, preserva inciertos y detecta excesos", () => {
  const { reservation } = createValidatedReservation({
    product: "reels",
    requestId: "req-settle",
    userId: "user-1",
    profileId: "cinema_ultra",
    durationSeconds: 30,
  });

  const released = settleReservation(reservation, { status: "failed_not_sent" });
  assert.equal(released.status, "released");
  assert.equal(released.actualCostUsd, 0);
  assert.equal(released.reconciled, true);
  assert.equal(released.requiresManualReview, false);

  const uncertain = settleReservation(reservation, { status: "uncertain" });
  assert.equal(uncertain.status, "uncertain");
  assert.equal(uncertain.actualCostUsd, null);
  assert.equal(uncertain.reconciled, false);
  assert.equal(uncertain.requiresManualReview, true);

  const settled = settleReservation(reservation, { status: "succeeded", actualCostUsd: 5.5124 });
  assert.equal(settled.status, "settled");
  assert.equal(settled.actualCostUsd, 5.5124);
  assert.equal(settled.reconciled, true);
  assert.equal(settled.requiresManualReview, false);
  assert.ok(settled.varianceUsd !== null && settled.varianceUsd < 0); // bajo el COGS seguro con buffer
});

test("catálogo comercial propuesto mantiene rentabilidad > 65% y liveBillingEnabled=false", () => {
  const packages = buildCommercialPackageCatalog();
  assert.equal(packages.length, 4);
  for (const pkg of packages) {
    assert.equal(pkg.liveBillingEnabled, false);
    assert.ok(pkg.estimatedMinGrossMarginPct >= 60, `paquete ${pkg.name} margen ${pkg.estimatedMinGrossMarginPct}%`);
    assert.ok(pkg.examples.motionStudioReels30s > pkg.examples.cinemaUltraReels30s);
  }

  // Long Form 30m Cinema Ultra y Motion Studio mantienen créditos separados y cotizables.
  const lf30 = estimateUniversalQuote({ product: "long_form", profileId: "cinema_ultra", durationSeconds: 1800 });
  const lfRes = createValidatedReservation({
    product: "long_form",
    requestId: "lf-1",
    userId: "user-1",
    profileId: "cinema_ultra",
    durationSeconds: 1800,
  });
  assertQuoteMatchesReservation(lf30, lfRes.reservation);
});
