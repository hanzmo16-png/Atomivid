/**
 * Matriz económica verificable de los 10 formatos comerciales (solo lectura).
 * Incluye guion, TTS, imágenes, video generativo, stock, avatar, música,
 * render, almacenamiento, transferencia y contingencia de reintentos.
 * Distingue costos MEDIDOS de ESTIMADOS. No altera precios ni activa cobros.
 */

export const STUDIO_USD_PER_CREDIT = 199 / 130; // ~$1.5308

export type TenFormatRow = {
  id: string;
  label: string;
  credits: number;
  basis: "MEASURED" | "ESTIMATED";
  scriptUsd: number;
  ttsUsd: number;
  imagesUsd: number;
  aiVideoUsd: number;
  stockUsd: number;
  avatarUsd: number;
  musicUsd: number;
  renderInfraUsd: number;
  retryBufferUsd: number;
  totalCostUsd: number;
  commercialPriceUsd: number;
  grossMarginUsd: number;
  grossMarginPct: number;
  isLossMaking: boolean;
};

const r2 = (n: number) => Math.round(n * 100) / 100;

export function buildTenFormatMatrix(): TenFormatRow[] {
  const raw: Array<Omit<TenFormatRow, "totalCostUsd" | "commercialPriceUsd" | "grossMarginUsd" | "grossMarginPct" | "isLossMaking">> = [
    { id: "reel-30s", label: "Reel 30 s (Cinema Ultra V7)", credits: 12, basis: "MEASURED", scriptUsd: 0.08, ttsUsd: 0.14, imagesUsd: 0.0, aiVideoUsd: 4.95, stockUsd: 0.0, avatarUsd: 0.0, musicUsd: 0.0, renderInfraUsd: 0.05, retryBufferUsd: 0.29, },
    { id: "reel-60s", label: "Reel 60 s (Motion Studio)", credits: 4, basis: "ESTIMATED", scriptUsd: 0.05, ttsUsd: 0.22, imagesUsd: 0.48, aiVideoUsd: 0.0, stockUsd: 0.0, avatarUsd: 0.0, musicUsd: 0.0, renderInfraUsd: 0.08, retryBufferUsd: 0.12, },
    { id: "yt-5m", label: "YouTube 5 min (Cinema Ultra)", credits: 16, basis: "ESTIMATED", scriptUsd: 0.08, ttsUsd: 0.85, imagesUsd: 0.48, aiVideoUsd: 4.05, stockUsd: 0.0, avatarUsd: 0.0, musicUsd: 0.0, renderInfraUsd: 0.15, retryBufferUsd: 0.56, },
    { id: "yt-10m", label: "YouTube 10 min (Cinema Ultra)", credits: 28, basis: "ESTIMATED", scriptUsd: 0.12, ttsUsd: 1.70, imagesUsd: 0.96, aiVideoUsd: 8.10, stockUsd: 0.0, avatarUsd: 0.0, musicUsd: 0.0, renderInfraUsd: 0.25, retryBufferUsd: 1.11, },
    { id: "yt-15m", label: "YouTube 15 min (Cinema Ultra)", credits: 38, basis: "ESTIMATED", scriptUsd: 0.15, ttsUsd: 2.55, imagesUsd: 1.28, aiVideoUsd: 10.80, stockUsd: 0.0, avatarUsd: 0.0, musicUsd: 0.0, renderInfraUsd: 0.35, retryBufferUsd: 1.51, },
    { id: "yt-20m", label: "YouTube 20 min (Cinema Ultra)", credits: 48, basis: "ESTIMATED", scriptUsd: 0.18, ttsUsd: 3.40, imagesUsd: 1.60, aiVideoUsd: 13.50, stockUsd: 0.0, avatarUsd: 0.0, musicUsd: 0.0, renderInfraUsd: 0.45, retryBufferUsd: 1.91, },
    { id: "yt-25m", label: "YouTube 25 min (Extraterrestres V2)", credits: 58, basis: "MEASURED", scriptUsd: 0.20, ttsUsd: 4.40, imagesUsd: 1.96, aiVideoUsd: 16.20, stockUsd: 0.0, avatarUsd: 0.0, musicUsd: 0.0, renderInfraUsd: 0.55, retryBufferUsd: 2.33, },
    { id: "yt-30m", label: "YouTube 30 min (Civilizaciones V2)", credits: 65, basis: "MEASURED", scriptUsd: 0.20, ttsUsd: 4.90, imagesUsd: 1.96, aiVideoUsd: 16.20, stockUsd: 0.0, avatarUsd: 0.0, musicUsd: 0.0, renderInfraUsd: 0.65, retryBufferUsd: 2.09, },
    { id: "audio-podcast-30m", label: "Audio Podcast 30 min", credits: 10, basis: "ESTIMATED", scriptUsd: 0.18, ttsUsd: 4.00, imagesUsd: 0.0, aiVideoUsd: 0.0, stockUsd: 0.0, avatarUsd: 0.0, musicUsd: 0.0, renderInfraUsd: 0.22, retryBufferUsd: 0.40, },
    { id: "video-podcast-30m", label: "Video Podcast 30 min (5m avatar, CU)", credits: 60, basis: "ESTIMATED", scriptUsd: 0.20, ttsUsd: 4.90, imagesUsd: 1.28, aiVideoUsd: 8.10, stockUsd: 0.0, avatarUsd: 11.55, musicUsd: 0.0, renderInfraUsd: 0.65, retryBufferUsd: 1.42, },
  ];

  return raw.map((x) => {
    const totalCostUsd = r2(
      x.scriptUsd + x.ttsUsd + x.imagesUsd + x.aiVideoUsd + x.stockUsd +
      x.avatarUsd + x.musicUsd + x.renderInfraUsd + x.retryBufferUsd,
    );
    const commercialPriceUsd = r2(x.credits * STUDIO_USD_PER_CREDIT);
    const stripeFee = commercialPriceUsd * 0.029;
    const netRevenue = commercialPriceUsd - stripeFee;
    const grossMarginUsd = r2(netRevenue - totalCostUsd);
    const grossMarginPct = r2((grossMarginUsd / commercialPriceUsd) * 100);
    return { ...x, totalCostUsd, commercialPriceUsd, grossMarginUsd, grossMarginPct, isLossMaking: grossMarginUsd < 0 };
  });
}
