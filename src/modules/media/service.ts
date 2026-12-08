import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { env } from "../../config/env.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { audit } from "../../lib/audit.js";
import { AppError } from "../../lib/errors.js";
import { logger } from "../../lib/logger.js";
import { prisma } from "../../lib/prisma.js";
import { toWebp } from "./image.js";

export const uploadDir = resolve(env.UPLOAD_DIR);

export const mediaSelect = { id: true, path: true, alt: true, width: true, height: true } as const;
export type Media = Prisma.MediaGetPayload<{ select: typeof mediaSelect }>;

const notFound = () => new AppError("NOT_FOUND", "Image not found");

const fileOf = (path: string) => join(uploadDir, basename(path));

export function listMedia(): Promise<Media[]> {
  return prisma.media.findMany({ select: mediaSelect, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
}

/** userId is null for system actions such as seeding. */
export async function saveImage(buffer: Buffer, alt: string, userId: string | null = null): Promise<Media> {
  const { data, width, height } = await toWebp(buffer);
  const path = `/media/${randomUUID()}.webp`;
  await mkdir(uploadDir, { recursive: true });

  // The file comes first, so a record never points at nothing.
  try {
    await writeFile(fileOf(path), data, { flag: "wx" });
    return await prisma.$transaction(async (tx) => {
      const media = await tx.media.create({ data: { path, alt, width, height }, select: mediaSelect });
      await audit(tx, userId, "create", "Media", media.id);
      return media;
    });
  } catch (error) {
    await rm(fileOf(path), { force: true });
    throw error;
  }
}

export function updateMedia(id: string, alt: string, userId: string): Promise<Media> {
  return prisma.$transaction(async (tx) => {
    const [media] = await tx.media.updateManyAndReturn({ where: { id }, data: { alt }, select: mediaSelect });
    if (!media) throw notFound();
    await audit(tx, userId, "update", "Media", id);
    return media;
  });
}

/** Section content is JSON, so no foreign key knows which images it names. */
function sectionImageIds(content: Prisma.JsonValue): unknown[] {
  const { mediaIds, rows } = (content ?? {}) as { mediaIds?: unknown; rows?: unknown };
  return [
    ...(Array.isArray(mediaIds) ? mediaIds : []),
    ...(Array.isArray(rows) ? rows.map((row: { mediaId?: unknown } | null) => row?.mediaId) : []),
  ];
}

const SECTION_NAMES = {
  collection_banner: "a home page collection banner",
  promo_rows: "the home page promo rows",
} as const;

/** Where the image is shown, in words for the admin; empty when nowhere. Inactive items count too. */
export async function findUsage(mediaId: string, db: Prisma.TransactionClient = prisma): Promise<string[]> {
  // One at a time: a transaction has a single connection.
  const categories = await db.category.findMany({
    where: { imageId: mediaId },
    select: { name: true },
    orderBy: { name: "asc" },
  });
  const products = await db.product.findMany({
    where: { images: { some: { mediaId } } },
    select: { title: true },
    orderBy: { title: "asc" },
  });
  const sections = await db.homeSection.findMany({
    where: { type: { in: ["collection_banner", "promo_rows"] } },
    select: { type: true, content: true },
    orderBy: [{ type: "asc" }, { order: "asc" }],
  });

  return [
    ...categories.map(({ name }) => `category "${name}"`),
    ...products.map(({ title }) => `product "${title}"`),
    ...new Set(
      sections
        .filter(({ content }) => sectionImageIds(content).includes(mediaId))
        .map(({ type }) => SECTION_NAMES[type as keyof typeof SECTION_NAMES]),
    ),
  ];
}

const SHOWN = 3;

function usageMessage(usage: string[]): string {
  const more = usage.length > SHOWN ? ` and ${usage.length - SHOWN} more` : "";
  return `This image is used by ${usage.slice(0, SHOWN).join(", ")}${more}. Remove it there first`;
}

export async function deleteMedia(id: string, userId: string): Promise<void> {
  const path = await prisma.$transaction(async (tx) => {
    // The lock holds off a product or category that is about to point at this image.
    const [media] = await tx.$queryRaw<{ path: string }[]>`SELECT path FROM "Media" WHERE id = ${id} FOR UPDATE`;
    if (!media) throw notFound();
    const usage = await findUsage(id, tx);
    if (usage.length) throw new AppError("IN_USE", usageMessage(usage));

    await tx.media.delete({ where: { id } });
    await audit(tx, userId, "delete", "Media", id);
    return media.path;
  });

  // After the commit: a failure here leaves an unused file, never a record without one.
  try {
    await rm(fileOf(path), { force: true });
  } catch (error) {
    logger.error({ err: error, path }, "Could not remove an image file");
  }
}
