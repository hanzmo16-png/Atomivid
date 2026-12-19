/** Original customer asset, verified before paid work. No remote URL or generated substitute. */
import { sniffImage } from "./long-form/curation-upload";
import { createHash } from "node:crypto";
import { resolveProductionProfile, type ProductionProfile, type ProductionEngine } from "./brand";
export const MAX_BRAND_LOGO_BYTES = 2 * 1024 * 1024;
export function originalLogoDataUrl(bytes: Buffer, logo: NonNullable<NonNullable<ProductionProfile["brand"]>["logo"]>): string {
  const image = sniffImage(bytes);
  if (!bytes.length || bytes.length > MAX_BRAND_LOGO_BYTES || "error" in image || image.mime !== logo.mime
    || image.width < 1 || image.height < 1 || image.width > 4096 || image.height > 4096
    || createHash("sha256").update(bytes).digest("hex") !== logo.sha256) throw new Error("Logo original no verificable: formato, dimensiones, tamaño o SHA-256 incorrecto.");
  return `data:${logo.mime};base64,${bytes.toString("base64")}`;
}
/** Decode with the same installed image library used by the production QC; a header alone is insufficient. */
export async function assertOriginalLogoDecodes(bytes:Buffer):Promise<void> {
  try {const sharp=(await import("sharp")).default;await sharp(bytes,{limitInputPixels:4096*4096,failOn:"warning"}).stats();}
  catch {throw new Error("El logo original no se pudo decodificar íntegro; no se inicia ninguna llamada pagada.");}
}
export async function loadOriginalBrandLogo(profile: ProductionProfile | undefined, engine: ProductionEngine, ownerId: string, storage: {
  list: (folder: string, options: { search: string; limit: number }) => PromiseLike<{ data: { name: string; metadata?: { size?: number } | null }[] | null; error: unknown }>;
  download: (path: string) => PromiseLike<{ data: Blob | null; error: unknown }>;
}): Promise<string | undefined> {
  const checked = resolveProductionProfile(profile, engine, ownerId), logo = checked?.brand?.logo;
  if (!logo) return undefined;
  const split = logo.path.lastIndexOf("/"), filename = logo.path.slice(split + 1);
  const listed = await storage.list(logo.path.slice(0, split), { search: filename, limit: 100 });
  const entry = listed.data?.find(x => x.name === filename), size = Number(entry?.metadata?.size);
  if (listed.error || !entry || !Number.isSafeInteger(size) || size <= 0 || size > MAX_BRAND_LOGO_BYTES) throw new Error("Logo original sin tamaño verificable; no se inicia la producción.");
  const downloaded = await storage.download(logo.path);
  if (downloaded.error || !downloaded.data || downloaded.data.size !== size) throw new Error("No se pudo recuperar íntegro el logo original.");
  const bytes=Buffer.from(await downloaded.data.arrayBuffer());
  const url=originalLogoDataUrl(bytes, logo);
  await assertOriginalLogoDecodes(bytes);
  return url;
}
