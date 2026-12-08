import sharp from "sharp";
import { AppError } from "../../lib/errors.js";

// Only these three decoders may run. Every other format, SVG included, is refused before its parser
// sees a byte. This applies to the whole process.
sharp.block({ operation: ["VipsForeignLoad"] });
sharp.unblock({
  operation: ["VipsForeignLoadJpegBuffer", "VipsForeignLoadPngBuffer", "VipsForeignLoadWebpBuffer"],
});

/** Above any phone photo. A small file can claim far more and exhaust memory when unpacked. */
const MAX_PIXELS = 64_000_000;
const MAX_EDGE = 2000;
const QUALITY = 82;
const ACCEPTED = new Set(["jpeg", "png", "webp"]);
const UNREADABLE = "Not a readable JPEG, PNG or WebP image";

export const badFile = (message: string) => new AppError("VALIDATION", "Invalid input", { file: message });

/**
 * An uploaded JPEG, PNG or WebP as a new WebP: upright, no longer than MAX_EDGE on either side,
 * without metadata. The type comes from the content alone.
 */
export async function toWebp(input: Buffer): Promise<{ data: Buffer; width: number; height: number }> {
  try {
    // Reads the header only, so no limit is needed yet and an oversized picture gets its own message.
    const { format, width, height } = await sharp(input, { limitInputPixels: false }).metadata();
    if (!ACCEPTED.has(format)) throw badFile(UNREADABLE);
    if (width * height > MAX_PIXELS) throw badFile("The picture is too large. Use at most 64 megapixels");

    const { data, info } = await sharp(input, { limitInputPixels: MAX_PIXELS, failOn: "error" })
      .autoOrient()
      .resize({ width: MAX_EDGE, height: MAX_EDGE, fit: "inside", withoutEnlargement: true })
      .webp({ quality: QUALITY })
      .toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height };
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw badFile(UNREADABLE);
  }
}
