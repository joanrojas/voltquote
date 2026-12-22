/** Enough pixels for handwriting, well below the 4 MB browser guard. */
const MAX_EDGE_PX = 2_400;
const JPEG_QUALITY = 0.88;

/**
 * Re-encodes a phone photo before upload. This applies the EXIF rotation, so
 * the highlighted regions match what the rep sees, and drops GPS metadata.
 * If the browser cannot decode the file, the original goes to the server.
 */
export async function preparePhotoForUpload(file: File): Promise<File> {
  if (!/\.(jpe?g|png|webp)$/i.test(file.name)) return file;
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, MAX_EDGE_PX / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const context = canvas.getContext("2d");
    if (!context) return file;
    // Transparent PNG areas would turn black in JPEG.
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY));
    if (!blob) return file;
    return new File([blob], file.name.replace(/\.[^.]+$/, ".jpg"), { type: "image/jpeg" });
  } catch {
    return file;
  }
}
