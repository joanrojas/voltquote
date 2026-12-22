import type { CatalogMapping } from "./catalog-fields";
import { parseCatalogMapping } from "./catalog-mapping";
import { ApiError } from "./errors";
import { parseMultipartCapped } from "./upload-cap";

export async function readCatalogUpload(request: Request): Promise<{
  file: { name: string; bytes: Buffer };
  mapping: CatalogMapping | null;
}> {
  const form = await parseMultipartCapped(request);
  const value = form.get("file") ?? form.get("catalog") ?? form.get("files");
  if (!(value instanceof File)) {
    throw new ApiError(400, "VALIDATION_ERROR", "Adjunta un archivo de catálogo");
  }
  const mapping = form.get("mapping");
  if (mapping instanceof File) {
    throw new ApiError(400, "VALIDATION_ERROR", "La selección de columnas no es válida. Vuelve a elegirlas.");
  }
  return {
    file: { name: value.name, bytes: Buffer.from(await value.arrayBuffer()) },
    mapping: parseCatalogMapping(mapping),
  };
}
