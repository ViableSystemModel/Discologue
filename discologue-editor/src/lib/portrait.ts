import { ExpectedError } from "~/errors/errors";

/** The server refuses anything over 256 by 512 pixels or 100 KB. Nothing shows portraits larger. */
const MAX_HEIGHT = 256;
const MAX_WIDTH = 512;
const MAX_BYTES = 100_000;

/** Shrinks a picture until it's small enough for everyone in a Game to download. */
export async function shrinkPortrait(picture: Blob): Promise<Uint8Array<ArrayBuffer>> {
  const bitmap = await createImageBitmap(picture).catch(() => {
    throw new ExpectedError("This file isn't a picture that your browser can read.");
  });
  try {
    const scale = Math.min(1, MAX_HEIGHT / bitmap.height, MAX_WIDTH / bitmap.width);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new ExpectedError("Your browser couldn't shrink this picture.");
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

    // Browsers that can't write WebP give a PNG instead, which can be too large. JPEG then does.
    for (const type of ["image/webp", "image/jpeg"]) {
      for (const quality of [0.85, 0.6, 0.35]) {
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
        if (blob?.type === type && blob.size <= MAX_BYTES) return new Uint8Array(await blob.arrayBuffer());
      }
    }
    throw new ExpectedError("This picture couldn't be made small enough.");
  } finally {
    bitmap.close();
  }
}
