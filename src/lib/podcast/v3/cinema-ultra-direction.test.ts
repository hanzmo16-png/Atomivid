import assert from "node:assert/strict";
import test from "node:test";
import {
  ABSOLUTE_MAX_STILL_HOLD_SEC,
  auditStoryboardSemantics,
  buildFaceSafeAvatarFilter,
  planVisualShotsForTurn,
  selectSemanticStillForSegment,
} from "./cinema-ultra-direction";

test("P0: filtro de avatar es face-safe (decrease sin recorte de rostro en 16:9)", () => {
  const f = buildFaceSafeAvatarFilter(1920, 1080, 30);
  assert.ok(f.includes("force_original_aspect_ratio=decrease"), "el frente debe escalarse sin recortar");
  assert.ok(f.includes("gblur="), "el fondo debe ir desenfocado");
  assert.ok(f.includes("overlay=(W-w)/2:(H-h)/2"), "el presentador debe ir centrado");
});

test("P2: pirámide mesoamericana prohibida fuera de contexto mesoamericano y permitida dentro", () => {
  const biblical = selectSemanticStillForSegment(
    "Azazel y los Vigilantes descendieron en el monte Hermón según el Libro de Enoc.",
    2,
  );
  assert.notEqual(biblical.id, "img-12", "nunca mostrar pirámide mexicana hablando de Vigilantes/Enoc");
  assert.equal(biblical.domain, "enochic");

  const meso = selectSemanticStillForSegment(
    "En Mesoamérica, los mexicas hablaban de los Quinametzin que construyeron Teotihuacán.",
    8,
  );
  assert.equal(meso.id, "img-12");
});

test("P1 + P3: turnos largos se dividen en planos <= 12 s con correspondencia semántica auditada", () => {
  const text =
    "En Qumrán aparecieron fragmentos del Libro de los Gigantes como 4Q530 con el gigante Ohya. " +
    "Mientras tanto, en Mesopotamia el mito de Gilgamesh ya hablaba del diluvio y reyes legendarios. " +
    "Finalmente, la arqueología moderna analiza la cama de basalto de Og rey de Basán.";
  const shots = planVisualShotsForTurn(text, 7, 26, []);
  assert.ok(shots.length >= 4, `esperado >=4 planos dinámicos para 26s, obtenido ${shots.length}`);
  for (const s of shots) {
    assert.ok(s.durationSec <= ABSOLUTE_MAX_STILL_HOLD_SEC);
  }
  const audit = auditStoryboardSemantics(shots);
  assert.equal(audit.ok, true);
  assert.equal(audit.overlongShots, 0);
  assert.equal(audit.strictDomainMismatches.length, 0);
});

test("identidad editorial: audio-podcast vs video-podcast nunca mezclan marca", async () => {
  const { getShowBrandForFormat, assertShowBrandMatchesFormat } = await import("./cinema-ultra-direction");
  assert.equal(getShowBrandForFormat("audio-podcast"), "Decodificando el Misterio");
  assert.equal(getShowBrandForFormat("video-podcast"), "Crónicas y Misterios del Universo");

  assert.equal(
    assertShowBrandMatchesFormat("video-podcast", "Bienvenidos a Crónicas y Misterios del Universo.").ok,
    true,
  );
  assert.equal(
    assertShowBrandMatchesFormat("video-podcast", "Bienvenidos a Decodificando el Misterio.").ok,
    false,
  );
  assert.equal(
    assertShowBrandMatchesFormat("audio-podcast", "Bienvenidos a Decodificando el Misterio.").ok,
    true,
  );
  assert.equal(
    assertShowBrandMatchesFormat("audio-podcast", "Bienvenidos a Crónicas y Misterios del Universo.").ok,
    false,
  );
});

test("dirección artística Cinema Ultra: detecta exceso de manuscritos/ruinas y aprueba balance épico", async () => {
  const { ART_DIRECTION_POLICY, auditArtDirectionBalance } = await import("./cinema-ultra-direction");
  assert.equal(ART_DIRECTION_POLICY.maxManuscriptOrRuinsSharePct, 15);
  assert.equal(ART_DIRECTION_POLICY.minEpicRecreationSharePct, 45);
  assert.equal(ART_DIRECTION_POLICY.requireFaceSafeAvatarFraming, true);

  const mk = (stillId: string, i: number) => ({
    index: i,
    startOffsetSec: i * 6,
    durationSec: 6,
    stillId,
    stillDomain: "enochic" as const,
    label: stillId,
    textSnippet: "test",
    motion: "zoom_in" as const,
  });

  // Exceso de manuscritos/ruinas debe alertar
  const docHeavy = auditArtDirectionBalance([mk("img-02", 0), mk("img-04", 1), mk("img-06", 2), mk("img-01", 3)]);
  assert.equal(docHeavy.meetsArtDirection, false);
  assert.ok(docHeavy.recommendations.length > 0);

  // Mezcla épica con ciencia y pocos manuscritos debe aprobar
  const balanced = auditArtDirectionBalance([
    mk("img-01", 0), mk("img-05", 1), mk("img-08", 2), mk("img-09", 3),
    mk("img-11", 4), mk("img-16", 5), mk("img-15", 6), mk("img-02", 7),
  ]);
  assert.equal(balanced.meetsArtDirection, true);
  assert.equal(balanced.manuscriptOrRuinsPct, 12.5);
  assert.equal(balanced.epicRecreationPct, 75);
});

test("directriz NEFILIM V3: subtítulos obligatorios y clasificación de assets epic-*", async () => {
  const { ART_DIRECTION_POLICY, classifyStillVisualCategory } = await import("./cinema-ultra-direction");
  assert.equal(ART_DIRECTION_POLICY.requireBurnedInSubtitles, true);
  assert.equal(ART_DIRECTION_POLICY.requireDownloadableSrt, true);
  assert.equal(ART_DIRECTION_POLICY.requireSubtitleVerificationBeforeDelivery, true);

  assert.equal(
    classifyStillVisualCategory({
      id: "epic-01",
      label: "Gigante Nefilim",
      domain: "enochic",
      keywords: ["nefilim"],
      chapters: [0],
    }),
    "epic_recreation",
  );
  assert.equal(
    classifyStillVisualCategory({
      id: "epic-34",
      label: "Escala anatómica",
      domain: "paleontology",
      keywords: ["gigantismo"],
      chapters: [9],
    }),
    "science_or_archive",
  );
});

