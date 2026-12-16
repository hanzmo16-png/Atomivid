import type { RenderWorker } from "./types";
/** Build-time counterpart of getRenderWorker's existing Vercel prohibition. */
export const inlineWorker: RenderWorker = {
  name: "inline",
  async trigger() {
    throw new Error("El render inline no está permitido en Vercel; configura el worker existente.");
  },
};
