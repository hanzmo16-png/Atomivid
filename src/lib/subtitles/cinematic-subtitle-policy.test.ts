import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildBurnedSubtitleFilter,
  buildCinematicAss,
  CINEMATIC_SUBTITLE_POLICY,
  formatCueLines,
  lintSubtitleText,
  verifySubtitlesBeforeDelivery,
} from "./cinematic-subtitle-policy";

const VALID_SRT = "1\n00:00:00,200 --> 00:00:03,400\nBienvenidos a Crónicas y Misterios del Universo.\n";

describe("cinematic-subtitle-policy (NEFILIM V3 permanent directive)", () => {
  it("enforces burned-in, downloadable SRT, pre-delivery check and zero cost on all 3 formats", () => {
    for (const fmt of ["video-podcast", "long-form", "reels"] as const) {
      const p = CINEMATIC_SUBTITLE_POLICY[fmt];
      assert.equal(p.burnedInRequired, true);
      assert.equal(p.downloadableSrtRequired, true);
      assert.equal(p.preDeliveryVerificationRequired, true);
      assert.equal(p.costImpactUsd, 0);
      assert.equal(p.maxLines, 2);
    }
    assert.ok(CINEMATIC_SUBTITLE_POLICY.reels.safeMarginBottomPct > CINEMATIC_SUBTITLE_POLICY["long-form"].safeMarginBottomPct);
  });

  it("wraps text into at most 2 readable lines", () => {
    const lines = formatCueLines(
      "Los manuscritos del mar Muerto conservaron fragmentos arameos del Libro de los Gigantes.",
      44,
      2,
    );
    assert.ok(lines.length <= 2);
    assert.ok(lines.every((l) => l.length > 0));
  });

  it("generates valid cinematic ASS with safe margins and escaped FFmpeg filter", () => {
    const ass = buildCinematicAss("video-podcast", [
      { startSeconds: 0.2, endSeconds: 3.4, text: "Bienvenidos a Crónicas y Misterios del Universo." },
    ]);
    assert.match(ass, /PlayResX: 1920/);
    assert.match(ass, /PlayResY: 1080/);
    assert.match(ass, /Style: Cinema,/);
    assert.match(ass, /Dialogue: 0,0:00:00\.20,0:00:03\.40,Cinema/);
    assert.equal(buildBurnedSubtitleFilter("/tmp/sub:1.ass"), "ass='/tmp/sub\\:1.ass'");
  });

  it("lints malformed tags, placeholders, and unbalanced Spanish punctuation", () => {
    const bad = lintSubtitleText("<font>Hola</font> undefined ¿listo");
    assert.equal(bad.errors.length, 2);
    assert.ok(bad.warnings.some((w) => w.includes("interrogación")));
    const good = lintSubtitleText("¿Existieron gigantes en la Tierra?");
    assert.equal(good.errors.length, 0);
    assert.equal(good.warnings.length, 0);
  });

  it("passes pre-delivery check when burned-in, SRT, sync, orthography, and safe margins are valid", () => {
    const res = verifySubtitlesBeforeDelivery({
      format: "video-podcast",
      cues: [
        { startSeconds: 0.2, endSeconds: 3.4, text: "Bienvenidos a Crónicas y Misterios del Universo." },
        { startSeconds: 3.5, endSeconds: 6.2, text: "¿Existieron gigantes en la Tierra?" },
      ],
      durationSeconds: 10,
      burnedInPresent: true,
      downloadableSrtContent: VALID_SRT,
      marginBottomPct: 0.075,
    });
    assert.equal(res.ok, true);
    assert.equal(res.costImpactUsd, 0);
    assert.equal(res.errors.length, 0);
  });

  it("fails closed when burned-in subtitles, SRT, sync, or safe margins are violated", () => {
    const res = verifySubtitlesBeforeDelivery({
      format: "reels",
      cues: [
        { startSeconds: 0, endSeconds: 3, text: "Texto inicial." },
        { startSeconds: 2.5, endSeconds: 12, text: "**artifact**" },
      ],
      durationSeconds: 10,
      burnedInPresent: false,
      downloadableSrtContent: "",
      marginBottomPct: 0.04,
    });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes("quemados")));
    assert.ok(res.errors.some((e) => e.includes("SRT")));
    assert.ok(res.errors.some((e) => e.includes("solapa")));
    assert.ok(res.errors.some((e) => e.includes("fuera de la duración")));
    assert.ok(res.errors.some((e) => e.includes("Margen inferior inseguro")));
    assert.ok(res.errors.some((e) => e.includes("Etiqueta o marcador")));
  });
});
