/**
 * Regression suite for generalized Cinematic V6 semantic, homonym, non-person,
 * chart-relevance, attribution-hygiene, and legacy-approval rehydration guards.
 *
 * Uses only built-in node:test / node:assert/strict and pure modules so it can
 * execute both locally under Node 22 (--experimental-strip-types) AND in CI (tsx).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  scoreCommonsProposalForContract,
  validateCreditText,
  validateSemanticContractMatch,
} from "./asset-semantics";

const COSMO_TOPIC =
  "Los grandes misterios del universo que la ciencia todavía no puede explicar";

const HUBBLE_CONTRACT = { kind: "IDENTITY" as const, name: "Edwin Hubble" };
const RUBIN_CONTRACT = { kind: "IDENTITY" as const, name: "Vera Rubin" };
const TURNER_CONTRACT = { kind: "IDENTITY" as const, name: "Michael Turner" };
const HAWKING_CONTRACT = { kind: "IDENTITY" as const, name: "Stephen Hawking" };
const EXPANSION_CONTRACT = {
  kind: "EVIDENCE" as const,
  sourceIds: ["web-1", "web-6"],
  proposition: "que ambos resultados, el local y el del fondo cósmico, divergen sobre la expansión del universo",
};
const ROTATION_CONTRACT = {
  kind: "EVIDENCE" as const,
  sourceIds: ["web-6"],
  proposition: "curva de rotación galáctica plana como evidencia de materia oscura",
};
const ANTENNAE_CONTRACT = {
  kind: "EVIDENCE" as const,
  sourceIds: ["web-6"],
  proposition: "la evidencia observacional en galaxias en interacción es sólida",
};

const assetOf = (
  id: string,
  description = "",
  extra: { creditText?: string; sourceUrl?: string; categories?: string[] } = {},
) => ({
  id,
  sourceUrl: extra.sourceUrl ?? `https://commons.wikimedia.org/wiki/${encodeURIComponent(id)}`,
  description,
  creditText: extra.creditText,
  categories: extra.categories,
});

// ---------------------------------------------------------------------------
// NEGATIVE CASES (mandatory regressions)
// ---------------------------------------------------------------------------

test("negativo: una casa no puede representar a su propietario (Hubble y caso genérico)", () => {
  const r1 = validateSemanticContractMatch(
    assetOf("commons:File:Hubble,_Edwin,_House_(8722418078).jpg", "Historic house of Edwin Hubble in San Marino"),
    HUBBLE_CONTRACT,
    { topicContext: COSMO_TOPIC },
  );
  assert.ok(r1.some((r) => /lugar\/edificio\/objeto/.test(r)), JSON.stringify(r1));

  const r2 = validateSemanticContractMatch(
    assetOf("commons:File:Edwin_Powell_Hubble_House,_San_Marino_(Los_Angeles_County,_California).jpg", "Edwin Powell Hubble House exterior"),
    HUBBLE_CONTRACT,
    { topicContext: COSMO_TOPIC },
  );
  assert.ok(r2.some((r) => /lugar\/edificio\/objeto/.test(r)), JSON.stringify(r2));

  // Generalized case (unrelated fictional person).
  const r3 = validateSemanticContractMatch(
    assetOf("commons:File:Elena_Marquez_House_Madrid.jpg", "Former residence of Elena Marquez"),
    { kind: "IDENTITY", name: "Elena Marquez" },
    { topicContext: "Historia de la literatura europea" },
  );
  assert.ok(r3.some((r) => /lugar\/edificio\/objeto/.test(r)), JSON.stringify(r3));
});

test("negativo: un observatorio no puede representar a la científica que le da nombre", () => {
  const r = validateSemanticContractMatch(
    assetOf(
      "commons:File:Vera_C_Rubin_Observatory_in_the_Snow_(IMG_0315-CC).jpg",
      "Vera C. Rubin Observatory under winter snow on Cerro Pachón",
    ),
    RUBIN_CONTRACT,
    { topicContext: COSMO_TOPIC },
  );
  assert.ok(r.some((r) => /lugar\/edificio\/objeto/.test(r)), JSON.stringify(r));
});

test("negativo: Apollo 11 Crew y Buzz Aldrin no pueden representar a Edwin Hubble", () => {
  const apollo = validateSemanticContractMatch(
    assetOf("commons:File:Apollo_11_Crew.jpg", "Neil Armstrong, Michael Collins, and Edwin Buzz Aldrin"),
    HUBBLE_CONTRACT,
    { topicContext: COSMO_TOPIC },
  );
  assert.ok(apollo.some((r) => /apellido "hubble"/.test(r)), JSON.stringify(apollo));

  const aldrin = validateSemanticContractMatch(
    assetOf(
      "commons:File:PORTRAIT_-_ALDRIN,_EDWIN_E_,_JR_,_ASTRONAUT_(s63-20056).jpg",
      "Official NASA portrait of Edwin E. Aldrin Jr.",
    ),
    HUBBLE_CONTRACT,
    { topicContext: COSMO_TOPIC },
  );
  assert.ok(aldrin.some((r) => /retrato de otra persona/.test(r)), JSON.stringify(aldrin));
  assert.ok(aldrin.some((r) => /apellido "hubble"/.test(r)), JSON.stringify(aldrin));
});

test("negativo: un deportista no puede representar a un cosmólogo homónimo (y caso genérico)", () => {
  const mt = validateSemanticContractMatch(
    assetOf("commons:File:Michael_Turner_2013_Playoffs.jpg", "Atlanta Falcons running back Michael Turner during the 2013 NFL playoffs"),
    TURNER_CONTRACT,
    { topicContext: COSMO_TOPIC },
  );
  assert.ok(mt.some((r) => /homónimo.*sports/.test(r)), JSON.stringify(mt));

  const generic = validateSemanticContractMatch(
    assetOf("commons:File:John_Smith_NFL_Quarterback.jpg", "Quarterback John Smith throwing a touchdown pass"),
    { kind: "IDENTITY", name: "John Smith" },
    { topicContext: "La física cuántica y el origen de la materia" },
  );
  assert.ok(generic.some((r) => /homónimo.*sports/.test(r)), JSON.stringify(generic));
});

test("negativo: un gráfico médico, ferroviario o genérico sin relación no puede explicar la expansión del universo", () => {
  const medical = validateSemanticContractMatch(
    assetOf(
      "commons:File:Pie_chart_of_colorectal_polyp_etiologies.png",
      "Relative incidences of colorectal polyp etiologies from endoscopic resections",
    ),
    EXPANSION_CONTRACT,
    { topicContext: COSMO_TOPIC },
  );
  assert.ok(medical.some((r) => /medicine_health/.test(r)), JSON.stringify(medical));

  const rail = validateSemanticContractMatch(
    assetOf(
      "commons:File:Pie_chart_--_South_Australian_end-loading_passenger_car_builders.png",
      "Share of South Australian railway passenger car builders",
    ),
    EXPANSION_CONTRACT,
    { topicContext: COSMO_TOPIC },
  );
  assert.ok(rail.some((r) => /transport_industrial/.test(r)), JSON.stringify(rail));

  const generic = validateSemanticContractMatch(
    assetOf("commons:File:Pie_chart_of_research_components.jpg", "Generic pie chart of research components"),
    EXPANSION_CONTRACT,
    { topicContext: COSMO_TOPIC },
  );
  assert.ok(generic.some((r) => /gráfico\/diagrama genérico sin relación temática/.test(r)), JSON.stringify(generic));
});

test("negativo: documentos históricos sin relación (Mashpee Accounts) no pueden representar a Vera Rubin", () => {
  for (const title of [
    "commons:File:Mashpee_Accounts,_1800_-_DPLA_-_a6557391cf728d2cfb34e2449e53ca93_(page_2).jpg",
    "commons:File:Mashpee_Accounts,_1769_-_DPLA_-_2069fbd955c7bbd427b4328f1569e668_(page_2).jpg",
  ]) {
    const r = validateSemanticContractMatch(assetOf(title, "Historical account ledger page"), RUBIN_CONTRACT, {
      topicContext: COSMO_TOPIC,
    });
    assert.ok(r.some((x) => /documento ajeno/.test(x)), JSON.stringify(r));
    assert.ok(r.some((x) => /apellido "rubin"/.test(x)), JSON.stringify(r));
  }
});

test("negativo: créditos vacíos, genéricos, enlaces rotos y metadatos contaminados se rechazan", () => {
  for (const bad of [
    "",
    "   ",
    "/",
    "-",
    "( direct link )",
    "Own work",
    "own work",
    "Self-made",
    "edit Own work References [ edit ] Relative incidences",
    "File URL IIIF manifest Catalog record",
    "https://commons.wikimedia.org/wiki/File:Example.jpg",
    "Public domain",
    "CC BY",
    "Unknown",
    "Wikimedia Commons",
    "x",
  ]) {
    const res = validateCreditText(bad);
    assert.equal(res.valid, false, `debe rechazar crédito inválido: ${JSON.stringify(bad)}`);
  }
});

// ---------------------------------------------------------------------------
// POSITIVE CONTROLS (must never reject legitimate resources)
// ---------------------------------------------------------------------------

test("positivo: recursos legítimos del documental de cosmología y créditos institucionales pasan", () => {
  // Retratos auténticos (incluye foto tomada EN un observatorio con actividad humana).
  assert.deepEqual(
    validateSemanticContractMatch(
      assetOf("commons:File:Vera_Rubin_measuring_spectra.png", "Astronomer Vera Rubin measuring galaxy spectra at Kitt Peak National Observatory"),
      RUBIN_CONTRACT,
      { topicContext: COSMO_TOPIC },
    ),
    [],
  );
  assert.deepEqual(
    validateSemanticContractMatch(
      assetOf("commons:File:Studio_portrait_photograph_of_Edwin_Powell_Hubble_(cropped).JPG", "Studio Portrait of Edwin Powell Hubble by Johan Hagemeyer"),
      HUBBLE_CONTRACT,
      { topicContext: COSMO_TOPIC },
    ),
    [],
  );
  assert.deepEqual(
    validateSemanticContractMatch(
      assetOf("commons:File:Physicist_Stephen_Hawking_in_Zero_Gravity_NASA.jpg", "Stephen Hawking experiencing zero gravity aboard NASA aircraft"),
      HAWKING_CONTRACT,
      { topicContext: COSMO_TOPIC },
    ),
    [],
  );
  assert.deepEqual(
    validateSemanticContractMatch(
      assetOf("commons:File:Michael_Turner2011.jpg", "Cosmologist Michael Turner speaking at astrophysics conference"),
      TURNER_CONTRACT,
      { topicContext: COSMO_TOPIC },
    ),
    [],
  );

  // Evidencias científicas auténticas.
  assert.deepEqual(
    validateSemanticContractMatch(
      assetOf("commons:File:galaxy-rotation-curve.png", "Galaxy rotation curve diagram showing flat velocity"),
      ROTATION_CONTRACT,
      { topicContext: COSMO_TOPIC },
    ),
    [],
  );
  assert.deepEqual(
    validateSemanticContractMatch(
      assetOf("commons:File:Infographic_on_Hubble_Constant_(2020-04-4600).png", "Infographic explaining the Hubble constant and universe expansion"),
      EXPANSION_CONTRACT,
      { topicContext: COSMO_TOPIC },
    ),
    [],
  );
  assert.deepEqual(
    validateSemanticContractMatch(
      assetOf("commons:File:Antennae_Galaxies_reloaded.jpg", "ESA/Hubble composite image of colliding Antennae Galaxies"),
      ANTENNAE_CONTRACT,
      { topicContext: COSMO_TOPIC },
    ),
    [],
  );

  // Créditos legítimos.
  for (const good of [
    "ESO",
    "ESA/Hubble",
    "NOIRLab/NSF/AURA",
    "ESA and the Planck Collaboration",
    "NASA / Jim Campbell / Aero-News Network (CC BY 3.0)",
    "NASA, ESA, CSA, STScI, A. Riess (JHU/STScI)",
    "Johan Hagemeyer / Huntington Library",
    "PhilHibbs",
    "Foto Studio · CC BY 4.0 · Wikimedia Commons",
  ]) {
    assert.equal(validateCreditText(good).valid, true, `debe aceptar crédito legítimo: ${good}`);
  }
});

test("positivo: desambiguación sensible al tema — atleta válido en documental deportivo y gráfico médico en salud", () => {
  assert.deepEqual(
    validateSemanticContractMatch(
      assetOf("commons:File:Michael_Turner_2013_Playoffs.jpg", "Running back Michael Turner during the 2013 NFL playoffs"),
      TURNER_CONTRACT,
      { topicContext: "Historia del fútbol americano profesional y los playoffs de la NFL" },
    ),
    [],
  );
  assert.deepEqual(
    validateSemanticContractMatch(
      assetOf("commons:File:Pie_chart_of_colorectal_polyp_etiologies.png", "Colorectal polyp etiologies in clinical patients"),
      { kind: "EVIDENCE", sourceIds: ["med-1"], proposition: "incidencia de pólipos colorrectales en estudios clínicos" },
      { topicContext: "Prevención del cáncer colorrectal y salud digestiva" },
    ),
    [],
  );
});

test("ranking: prioriza el retrato auténtico sobre coincidencias débiles al seleccionar alternativas", () => {
  const best = scoreCommonsProposalForContract(
    {
      title: "File:Studio portrait photograph of Edwin Powell Hubble (cropped).JPG",
      description: "Studio portrait of astronomer Edwin Powell Hubble",
      attribution: "Johan Hagemeyer / Huntington Library",
    },
    HUBBLE_CONTRACT,
    { topicContext: COSMO_TOPIC },
  );
  const weak = scoreCommonsProposalForContract(
    {
      title: "File:Archive photo 1924.jpg",
      description: "Group photograph mentioning Hubble",
      attribution: "Own work",
    },
    HUBBLE_CONTRACT,
    { topicContext: COSMO_TOPIC },
  );
  assert.ok(best > weak, `expected ${best} > ${weak}`);
});

test("microajuste: científica trabajando dentro de un observatorio pasa cuando la descripción muestra presencia humana (el exterior sigue rechazado)", () => {
  assert.deepEqual(
    validateSemanticContractMatch(
      assetOf(
        "commons:File:Vera_Rubin_at_Kitt_Peak_Observatory.jpg",
        "Astronomer Vera Rubin working at the telescope control room",
      ),
      RUBIN_CONTRACT,
      { topicContext: COSMO_TOPIC },
    ),
    [],
  );
  // House still requires depiction cue in the title itself.
  const house = validateSemanticContractMatch(
    assetOf(
      "commons:File:Edwin_Hubble_House.jpg",
      "Historic residence where Edwin Hubble was working",
    ),
    HUBBLE_CONTRACT,
    { topicContext: COSMO_TOPIC },
  );
  assert.ok(house.some((r) => /lugar\/edificio\/objeto/.test(r)), JSON.stringify(house));
  // Observatory exterior without human depiction stays strictly rejected.
  const exterior = validateSemanticContractMatch(
    assetOf(
      "commons:File:Vera_C_Rubin_Observatory_in_the_Snow.jpg",
      "Night view of the dome and snow around the observatory",
    ),
    RUBIN_CONTRACT,
    { topicContext: COSMO_TOPIC },
  );
  assert.ok(exterior.some((r) => /lugar\/edificio\/objeto/.test(r)), JSON.stringify(exterior));
});

test("microajuste: documentales de economía (inflación, PIB, banco central) desambiguan homónimos deportivos", () => {
  const econTopic = "Historia de la inflación, los bancos centrales y la recesión económica";
  const badAthlete = validateSemanticContractMatch(
    assetOf("commons:File:Carlos_Gomez_NFL_Playoffs.jpg", "Running back Carlos Gomez during NFL playoffs"),
    { kind: "IDENTITY", name: "Carlos Gomez" },
    { topicContext: econTopic },
  );
  assert.ok(badAthlete.some((r) => /homónimo.*sports/.test(badAthlete.join("; "))), JSON.stringify(badAthlete));

  const validEcon = validateSemanticContractMatch(
    assetOf("commons:File:Inflation_rate_chart_1970_2025.png", "Historical inflation and central bank interest rate chart"),
    { kind: "EVIDENCE", sourceIds: ["econ-1"], proposition: "evolución de la inflación y tasa de interés del banco central" },
    { topicContext: econTopic },
  );
  assert.deepEqual(validEcon, []);
});

test("IDENTITY: científico real cuya descripción menciona una enfermedad no es falso homónimo médico", () => {
  const hawking = validateSemanticContractMatch(
    assetOf(
      "manual:stephen-hawking-nasa-zerog-credit-clean",
      "Physicist Stephen Hawking experiencing zero gravity aboard NASA aircraft despite motor neuron disease",
    ),
    { kind: "IDENTITY", name: "Stephen Hawking" },
    { topicContext: COSMO_TOPIC },
  );
  assert.deepEqual(hawking, []);

  // Control negativo: médico/enfermedad sin confirmación científica sigue bloqueado.
  const badMedicalPerson = validateSemanticContractMatch(
    assetOf(
      "commons:File:Stephen_Hawking_colorectal_endoscopy.jpg",
      "Clinical colonoscopy and carcinoma biopsy etiology study",
    ),
    { kind: "IDENTITY", name: "Stephen Hawking" },
    { topicContext: COSMO_TOPIC },
  );
  assert.ok(badMedicalPerson.some((r) => /homónimo.*medicine_health/.test(r)), JSON.stringify(badMedicalPerson));
});

