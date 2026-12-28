/**
 * Deterministic Editorial QA Gate for Reels & Shorts (USD 0.00, zero network).
 *
 * Runs BEFORE paid TTS synthesis and BEFORE final Remotion render to catch:
 * - Non-existent / garbled / blended words (e.g. "bolsuras", corrupted UTF-8, mixed-script homoglyphs)
 * - Known Spanish/English spelling errors
 * - Incomplete sentences (dangling conjunctions/prepositions/articles, unclosed quotes/parentheses)
 * - High-precision Spanish article-noun gender/number mismatches
 * - Word/phrase duplications ("la la", repeated 3+ word n-grams)
 * - Defective punctuation (double punctuation, missing space, unmatched ¿/? or ¡/!)
 * - Narration ↔ subtitle parity (dropped, altered, reordered, or mid-word-split tokens)
 * - Caption hygiene (max lines estimate, reading speed, orphaned punctuation)
 */
import type { GeneratedScript, ScriptLanguage } from "@/lib/providers/types";
import type { Caption } from "../../../remotion/VerticalReel";

export type EditorialIssueCode =
  | "NON_EXISTENT_WORD"
  | "SPELLING_ERROR"
  | "CORRUPTED_ENCODING"
  | "MIXED_SCRIPT_WORD"
  | "INCOMPLETE_SENTENCE"
  | "AGREEMENT_ERROR"
  | "WORD_DUPLICATION"
  | "PHRASE_DUPLICATION"
  | "PUNCTUATION_DEFECT"
  | "CAPTION_PARITY_MISMATCH"
  | "CAPTION_SEGMENTATION_DEFECT"
  | "CAPTION_READING_SPEED";

export type EditorialIssue = {
  code: EditorialIssueCode;
  severity: "error" | "warning";
  sceneIndex?: number;
  captionIndex?: number;
  token?: string;
  detail: string;
  suggestion?: string;
};

export type EditorialQaResult = {
  ok: boolean;
  errors: EditorialIssue[];
  warnings: EditorialIssue[];
};

const KNOWN_BAD_WORDS_ES: Record<string, string> = {
  bolsuras: "bolsas",
  bolsura: "bolsa",
  intercelular: "interestelar",
  colapsarian: "colapsarían",
  haber: "haber", // sentinel skipped below
  haiga: "haya",
  hubieron: "hubo",
  naiden: "nadie",
  nadien: "nadie",
  enserio: "en serio",
  osea: "o sea",
  atravéz: "a través",
  atravez: "a través",
  expresion: "expresión",
  conclucion: "conclusión",
  desicion: "decisión",
  inmencionable: "indecible",
  aproximadament: "aproximadamente",
  cientificos: "científicos",
  tecnologia: "tecnología",
  gobiernos: "gobiernos", // valid
  catastrofes: "catástrofes",
  revelacion: "revelación",
  civilizacion: "civilización",
};

const KNOWN_BAD_WORDS_EN: Record<string, string> = {
  teh: "the",
  recieve: "receive",
  seperate: "separate",
  occured: "occurred",
  goverment: "government",
  enviroment: "environment",
  definately: "definitely",
  acommodate: "accommodate",
  wierd: "weird",
  untill: "until",
};

// High-precision Spanish article-noun gender/number mismatches only (avoid false positives).
const ES_AGREEMENT_MISTAKES: ReadonlyArray<{ pattern: RegExp; suggestion: string }> = [
  { pattern: /\bel\s+bolsas\b/gi, suggestion: "las bolsas" },
  { pattern: /\bla\s+bolsas\b/gi, suggestion: "las bolsas" },
  { pattern: /\bel\s+señal\b/gi, suggestion: "la señal" },
  { pattern: /\bun\s+señal\b/gi, suggestion: "una señal" },
  { pattern: /\blas\s+señal\b/gi, suggestion: "la señal" },
  { pattern: /\blos\s+señal\b/gi, suggestion: "la señal" },
  { pattern: /\bla\s+problemas?\b/gi, suggestion: "el problema / los problemas" },
  { pattern: /\bla\s+planetas?\b/gi, suggestion: "el planeta / los planetas" },
  { pattern: /\bla\s+sistemas?\b/gi, suggestion: "el sistema / los sistemas" },
  { pattern: /\bla\s+gobiernos?\b/gi, suggestion: "el gobierno / los gobiernos" },
  { pattern: /\bel\s+civilizacion(?:es)?\b/gi, suggestion: "la civilización / las civilizaciones" },
  { pattern: /\bel\s+naciones\b/gi, suggestion: "las naciones" },
  { pattern: /\blos\s+naciones\b/gi, suggestion: "las naciones" },
  { pattern: /\blos\s+emociones\b/gi, suggestion: "las emociones" },
];

// Words that should never terminate a standalone narration segment.
const DANGLING_END_WORDS_ES = new Set([
  "el", "la", "los", "las", "un", "una", "unos", "unas",
  "de", "del", "en", "con", "por", "para", "sin", "sobre", "entre", "hacia", "hasta",
  "y", "o", "u", "ni", "que", "pero", "sino", "porque", "aunque", "si", "cuando", "donde",
]);
const DANGLING_END_WORDS_EN = new Set([
  "the", "a", "an", "of", "in", "on", "at", "to", "for", "with", "from", "by", "into",
  "and", "or", "but", "that", "which", "who", "if", "when", "where", "because",
]);

function stripEdgePunct(word: string): string {
  return word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

function normalizeToken(word: string): string {
  return stripEdgePunct(word)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function hasMixedScripts(word: string): boolean {
  const hasLatin = /[A-Za-zÀ-ÖØ-öø-ÿ]/.test(word);
  const hasCyrillic = /[\u0400-\u04FF]/.test(word);
  const hasGreek = /[\u0370-\u03FF]/.test(word);
  return (hasLatin && hasCyrillic) || (hasLatin && hasGreek);
}

function looksGarbled(clean: string): boolean {
  if (clean.length < 4) return false;
  // 3+ identical consecutive letters (except rare URLs/onomatopoeia)
  if (/([a-záéíóúñ])\1\1/i.test(clean)) return true;
  // 5+ consecutive consonants in Spanish/English
  if (/[bcdfghjklmnpqrstvwxyz]{6,}/i.test(clean)) return true;
  return false;
}

function checkSentencePunctuation(text: string, language: ScriptLanguage, sceneIndex: number, out: EditorialIssue[]) {
  if (/\uFFFD/.test(text)) {
    out.push({ code: "CORRUPTED_ENCODING", severity: "error", sceneIndex, detail: "Carácter de reemplazo UTF-8 corrupto ()." });
  }
  if (/[,;:.!?]{2,}/.test(text.replace(/\.{3}|…/g, ""))) {
    out.push({ code: "PUNCTUATION_DEFECT", severity: "error", sceneIndex, detail: `Puntuación duplicada detectada en: "${text.slice(0, 60)}"` });
  }
  if (/^[\s,.;:!?)]+/.test(text)) {
    out.push({ code: "PUNCTUATION_DEFECT", severity: "error", sceneIndex, detail: "La escena comienza con signo de puntuación huérfano." });
  }
  if (/[a-záéíóúñ],[A-Za-zÁÉÍÓÚÑ]/u.test(text)) {
    out.push({ code: "PUNCTUATION_DEFECT", severity: "warning", sceneIndex, detail: "Falta espacio después de una coma." });
  }
  if (language === "es") {
    const openQ = (text.match(/¿/g) ?? []).length;
    const closeQ = (text.match(/\?/g) ?? []).length;
    if (closeQ > openQ) {
      out.push({ code: "PUNCTUATION_DEFECT", severity: "warning", sceneIndex, detail: "Signo '?' sin '¿' de apertura en español." });
    }
    const openE = (text.match(/¡/g) ?? []).length;
    const closeE = (text.match(/!/g) ?? []).length;
    if (closeE > openE) {
      out.push({ code: "PUNCTUATION_DEFECT", severity: "warning", sceneIndex, detail: "Signo '!' sin '¡' de apertura en español." });
    }
  }
  const opens = (text.match(/\(/g) ?? []).length;
  const closes = (text.match(/\)/g) ?? []).length;
  if (opens !== closes) {
    out.push({ code: "INCOMPLETE_SENTENCE", severity: "error", sceneIndex, detail: "Paréntesis sin cerrar en la narración." });
  }
  const quotes = (text.match(/"/g) ?? []).length;
  if (quotes % 2 !== 0) {
    out.push({ code: "INCOMPLETE_SENTENCE", severity: "warning", sceneIndex, detail: "Comillas dobles sin cerrar en la narración." });
  }
}

export function checkScriptEditorialQuality(
  script: Pick<GeneratedScript, "segments">,
  opts: { language?: ScriptLanguage } = {},
): EditorialQaResult {
  const language: ScriptLanguage = opts.language ?? "es";
  const errors: EditorialIssue[] = [];
  const warnings: EditorialIssue[] = [];
  const push = (issue: EditorialIssue) => {
    if (issue.severity === "error") errors.push(issue);
    else warnings.push(issue);
  };

  const badDict = language === "es" ? KNOWN_BAD_WORDS_ES : KNOWN_BAD_WORDS_EN;
  const dangling = language === "es" ? DANGLING_END_WORDS_ES : DANGLING_END_WORDS_EN;
  const seenTrigrams = new Map<string, number>();

  script.segments.forEach((seg, i) => {
    const text = seg.text.trim();
    if (!text) {
      push({ code: "INCOMPLETE_SENTENCE", severity: "error", sceneIndex: i, detail: "Escena sin texto de narración." });
      return;
    }

    const tmpIssues: EditorialIssue[] = [];
    checkSentencePunctuation(text, language, i, tmpIssues);
    tmpIssues.forEach(push);

    const rawTokens = text.split(/\s+/).filter(Boolean);
    let prevNorm = "";
    rawTokens.forEach((tok) => {
      const clean = stripEdgePunct(tok);
      const lower = clean.toLowerCase();
      if (!lower) return;

      if (hasMixedScripts(clean)) {
        push({ code: "MIXED_SCRIPT_WORD", severity: "error", sceneIndex: i, token: clean, detail: `Palabra con alfabetos mezclados: "${clean}".` });
      }
      if (looksGarbled(clean)) {
        push({ code: "NON_EXISTENT_WORD", severity: "error", sceneIndex: i, token: clean, detail: `Palabra posiblemente corrupta o inexistente: "${clean}".` });
      }
      const fix = badDict[lower];
      if (fix && fix !== lower) {
        const isHardNonWord = lower === "bolsuras" || lower === "bolsura" || lower === "naiden" || lower === "nadien" || lower === "haiga";
        push({
          code: isHardNonWord ? "NON_EXISTENT_WORD" : "SPELLING_ERROR",
          severity: isHardNonWord ? "error" : "warning",
          sceneIndex: i,
          token: clean,
          detail: `${isHardNonWord ? "Palabra inexistente" : "Posible error ortográfico"}: "${clean}" → "${fix}".`,
          suggestion: fix,
        });
      }

      const norm = normalizeToken(tok);
      if (norm && norm === prevNorm && norm.length >= 2) {
        push({ code: "WORD_DUPLICATION", severity: "error", sceneIndex: i, token: clean, detail: `Palabra duplicada consecutivamente: "${clean} ${clean}".` });
      }
      prevNorm = norm;
    });

    if (language === "es") {
      for (const rule of ES_AGREEMENT_MISTAKES) {
        const match = text.match(rule.pattern);
        if (match) {
          push({
            code: "AGREEMENT_ERROR",
            severity: "error",
            sceneIndex: i,
            token: match[0],
            detail: `Error de concordancia: "${match[0]}" (sugerencia: "${rule.suggestion}").`,
            suggestion: rule.suggestion,
          });
        }
      }
    }

    const lastClean = normalizeToken(rawTokens[rawTokens.length - 1] ?? "");
    if (dangling.has(lastClean) && !/[.!?…]$/.test(text)) {
      push({
        code: "INCOMPLETE_SENTENCE",
        severity: "error",
        sceneIndex: i,
        token: lastClean,
        detail: `La escena ${i} termina de forma incompleta con "${lastClean}".`,
      });
    }

    // Track 4-word phrases across the script to flag obvious repeated templates.
    const norms = rawTokens.map(normalizeToken).filter(Boolean);
    for (let k = 0; k + 4 <= norms.length; k++) {
      const gram = norms.slice(k, k + 4).join(" ");
      const count = (seenTrigrams.get(gram) ?? 0) + 1;
      seenTrigrams.set(gram, count);
      if (count === 2) {
        push({
          code: "PHRASE_DUPLICATION",
          severity: "warning",
          sceneIndex: i,
          token: gram,
          detail: `Frase repetida en el guion: "${gram}".`,
        });
      }
    }
  });

  return { ok: errors.length === 0, errors, warnings };
}

/**
 * Verifies exact word-sequence parity between narration script and rendered captions.
 * Catches any dropped, altered, swapped, or corrupted word introduced by TTS alignment or captioning.
 */
export function verifyCaptionParity(
  script: Pick<GeneratedScript, "segments">,
  captions: ReadonlyArray<Pick<Caption, "text" | "startSeconds" | "endSeconds">>,
  opts: { maxCharsPerCaption?: number; maxCharsPerSecond?: number } = {},
): EditorialQaResult {
  const maxChars = opts.maxCharsPerCaption ?? 42;
  const maxCps = opts.maxCharsPerSecond ?? 24;
  const errors: EditorialIssue[] = [];
  const warnings: EditorialIssue[] = [];

  const scriptTokens = script.segments
    .flatMap((s) => s.text.split(/\s+/).filter(Boolean))
    .map((w) => ({ raw: w, norm: normalizeToken(w) }))
    .filter((w) => w.norm.length > 0);

  const captionTokens = captions
    .flatMap((c) => c.text.split(/\s+/).filter(Boolean))
    .map((w) => ({ raw: w, norm: normalizeToken(w) }))
    .filter((w) => w.norm.length > 0);

  if (scriptTokens.length !== captionTokens.length) {
    errors.push({
      code: "CAPTION_PARITY_MISMATCH",
      severity: "error",
      detail: `Cantidad distinta de palabras entre guion (${scriptTokens.length}) y subtítulos (${captionTokens.length}).`,
    });
  } else {
    for (let i = 0; i < scriptTokens.length; i++) {
      if (scriptTokens[i].norm !== captionTokens[i].norm) {
        errors.push({
          code: "CAPTION_PARITY_MISMATCH",
          severity: "error",
          token: captionTokens[i].raw,
          detail: `Diferencia entre narración ("${scriptTokens[i].raw}") y subtítulo ("${captionTokens[i].raw}") en palabra #${i + 1}.`,
          suggestion: scriptTokens[i].raw,
        });
        if (errors.length >= 5) break;
      }
    }
  }

  captions.forEach((cap, idx) => {
    const trimmed = cap.text.trim();
    if (!trimmed || /^[,.;:!?…\-–—]+$/.test(trimmed)) {
      errors.push({
        code: "CAPTION_SEGMENTATION_DEFECT",
        severity: "error",
        captionIndex: idx,
        detail: `Subtítulo #${idx} vacío o con puntuación huérfana: "${trimmed}".`,
      });
      return;
    }
    const dur = Math.max(0.05, cap.endSeconds - cap.startSeconds);
    const cps = trimmed.length / dur;
    if (trimmed.length > maxChars) {
      warnings.push({
        code: "CAPTION_SEGMENTATION_DEFECT",
        severity: "warning",
        captionIndex: idx,
        detail: `Subtítulo #${idx} supera ${maxChars} caracteres (${trimmed.length}); riesgo de 3 líneas.`,
      });
    }
    if (cps > maxCps) {
      warnings.push({
        code: "CAPTION_READING_SPEED",
        severity: "warning",
        captionIndex: idx,
        detail: `Subtítulo #${idx} con ritmo elevado (${cps.toFixed(1)} car/s > ${maxCps}).`,
      });
    }
  });

  return { ok: errors.length === 0, errors, warnings };
}
