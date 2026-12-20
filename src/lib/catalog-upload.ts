import { ApiError } from "./errors";
import { parseMultipartCapped } from "./upload-cap";

export async function readCatalogUpload(request: Request): Promise<{ name: string; bytes: Buffer }> {
  const form = await parseMultipartCapped(request);
  const value = form.get("file") ?? form.get("catalog") ?? form.get("files");
  if (!(value instanceof File)) {
    throw new ApiError(400, "VALIDATION_ERROR", "Adjunta un archivo de catálogo");
  }
  return {
    name: value.name,
    bytes: Buffer.from(await value.arrayBuffer()),
  };
}
