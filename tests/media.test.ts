import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { prisma } from "../src/lib/prisma.js";
import { findUsage, saveImage } from "../src/modules/media/service.js";
import { adminAgent, createCategory, makeProduct, resetDb } from "./helpers.js";

const MEDIA = "/api/v1/admin/media";
const LIMIT = 8 * 1024 * 1024;

let admin: Awaited<ReturnType<typeof adminAgent>>;

beforeEach(async () => {
  await resetDb();
  await rm(env.UPLOAD_DIR, { recursive: true, force: true });
  admin = await adminAgent();
});
afterAll(() => prisma.$disconnect());

const blank = (width = 40, height = 20) =>
  sharp({ create: { width, height, channels: 3, background: "#336699" } });
const png = (width?: number, height?: number) => blank(width, height).png().toBuffer();

/** A valid JPEG followed by enough zero bytes to be exactly `size` long. */
async function jpegOfSize(size: number) {
  const image = await blank().jpeg().toBuffer();
  return Buffer.concat([image, Buffer.alloc(size - image.length)]);
}

const upload = (file: Buffer, filename = "photo.png", alt = "A photo") =>
  admin.post(MEDIA).field("alt", alt).attach("file", file, filename);

async function uploaded(file?: Buffer, alt?: string) {
  const res = await upload(file ?? (await png()), "photo.png", alt);
  expect(res.status, res.text).toBe(201);
  return res.body as { id: string; path: string; alt: string; width: number; height: number };
}

async function storedFiles(): Promise<string[]> {
  try {
    return await readdir(env.UPLOAD_DIR);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

const onDisk = (path: string) => join(env.UPLOAD_DIR, path.replace("/media/", ""));

async function expectRejected(res: request.Response) {
  expect(res.status, res.text).toBe(400);
  expect(res.body.error.code).toBe("VALIDATION");
  expect(res.body.error.fields.file).toBeTypeOf("string");
  expect(await storedFiles()).toEqual([]);
  expect(await prisma.media.count()).toBe(0);
}

const auditRows = () =>
  prisma.auditLog.findMany({
    where: { entity: "Media" },
    select: { userId: true, action: true, entityId: true },
    orderBy: { createdAt: "asc" },
  });

describe("upload", () => {
  it("shrinks to 2000 on the longest edge and stores WebP under a random name", async () => {
    const res = await upload(await png(3000, 1500), "photo.png", "  Prayer mat  ");

    expect(res.status, res.text).toBe(201);
    expect(res.body).toEqual({ id: res.body.id, path: res.body.path, alt: "Prayer mat", width: 2000, height: 1000 });
    expect(res.body.path).toMatch(/^\/media\/[0-9a-f-]{36}\.webp$/);
    const stored = await sharp(await readFile(onDisk(res.body.path))).metadata();
    expect(stored).toMatchObject({ format: "webp", width: 2000, height: 1000 });
    expect(await auditRows()).toEqual([{ userId: admin.userId, action: "create", entityId: res.body.id }]);
  });

  it("limits a tall image by its height and does not enlarge a small one", async () => {
    expect(await uploaded(await png(1000, 4000))).toMatchObject({ width: 500, height: 2000 });
    expect(await uploaded(await png(30, 10))).toMatchObject({ width: 30, height: 10 });
  });

  it("turns the picture the way the camera says and strips the metadata", async () => {
    const photo = await blank(400, 200)
      .jpeg()
      .withExif({ IFD0: { Copyright: "private note" } })
      .withMetadata({ orientation: 6 })
      .toBuffer();
    expect((await sharp(photo).metadata()).exif).toBeDefined();

    const media = await uploaded(photo);

    expect(media).toMatchObject({ width: 200, height: 400 });
    const stored = await sharp(await readFile(onDisk(media.path))).metadata();
    expect(stored.exif).toBeUndefined();
    expect(stored.orientation).toBeUndefined();
    expect(stored.xmp).toBeUndefined();
    expect(stored.icc).toBeUndefined();
  });

  it("goes by the content, not the name: a WebP called .txt is accepted", async () => {
    const res = await upload(await blank().webp().toBuffer(), "notes.txt");
    expect(res.status, res.text).toBe(201);
    expect(res.body.path).toMatch(/\.webp$/);
  });

  it("takes the fields in either order", async () => {
    const res = await admin.post(MEDIA).attach("file", await png(), "a.png").field("alt", "after the file");
    expect(res.status, res.text).toBe(201);
    expect(res.body.alt).toBe("after the file");
  });

  it("has no decoder for other formats", async () => {
    // The loaders themselves are blocked, so a hostile SVG or TIFF is never parsed.
    await expect(sharp(await blank().tiff().toBuffer()).metadata()).rejects.toThrow();
    await expect(
      sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>')).metadata(),
    ).rejects.toThrow();
  });

  it("defaults alt to an empty string", async () => {
    const res = await admin.post(MEDIA).attach("file", await png(), "a.png");
    expect(res.status, res.text).toBe(201);
    expect(res.body.alt).toBe("");
  });

  it.each([
    ["a text file named x.jpg", "x.jpg", async () => Buffer.from("not an image at all")],
    [
      "an SVG",
      "x.png",
      async () => Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect/></svg>'),
    ],
    ["a GIF", "x.png", () => blank().gif().toBuffer()],
    ["a TIFF", "x.jpg", () => blank().tiff().toBuffer()],
    ["an empty file", "x.png", async () => Buffer.alloc(0)],
    ["a truncated JPEG", "x.jpg", async () => (await blank(400, 400).jpeg().toBuffer()).subarray(0, 400)],
  ])("rejects %s and writes nothing", async (_name, filename, content) => {
    await expectRejected(await upload(await content(), filename));
  });

  it("rejects a small file that unpacks into a huge picture", async () => {
    const bomb = await png(9000, 9000);
    expect(bomb.length).toBeLessThan(LIMIT);

    const res = await upload(bomb);
    await expectRejected(res);
    expect(res.body.error.fields.file).toContain("64 megapixels");
  });

  it("accepts exactly 8 MB", async () => {
    const res = await upload(await jpegOfSize(LIMIT), "big.jpg");
    expect(res.status, res.text).toBe(201);
  });

  it("rejects anything over 8 MB", async () => {
    await expectRejected(await upload(await jpegOfSize(LIMIT + 1), "big.jpg"));
  });

  it("needs a file in the field called file", async () => {
    await expectRejected(await admin.post(MEDIA).field("alt", "x"));
    await expectRejected(await admin.post(MEDIA).send({ alt: "x" }));
    await expectRejected(await admin.post(MEDIA).attach("image", await png(), "a.png"));
  });

  it("takes one file at a time", async () => {
    const file = await png();
    await expectRejected(await admin.post(MEDIA).attach("file", file, "a.png").attach("file", file, "b.png"));
  });

  it("answers a broken multipart body with 400", async () => {
    const res = await admin
      .post(MEDIA)
      .set("content-type", "multipart/form-data; boundary=xyz")
      .send('--xyz\r\nContent-Disposition: form-data; name="alt"\r\n\r\ncut off');
    await expectRejected(res);

    await expectRejected(await admin.post(MEDIA).set("content-type", "multipart/form-data").send("x"));
  });

  it("rejects an unusable alt and writes nothing", async () => {
    for (const alt of ["a\u0000b", "x".repeat(301)]) {
      const res = await upload(await png(), "a.png", alt);
      expect(res.status, res.text).toBe(400);
      expect(res.body.error.fields.alt).toBeTypeOf("string");
    }
    expect(await storedFiles()).toEqual([]);
  });

  it("needs a session", async () => {
    const res = await request(createApp()).post(MEDIA).attach("file", await png(), "a.png");
    expect(res.status).toBe(401);
    expect(await storedFiles()).toEqual([]);
  });

  it("removes the file again when the record cannot be saved", async () => {
    await expect(saveImage(await png(), "a\u0000b")).rejects.toThrow();
    expect(await storedFiles()).toEqual([]);
  });

  it("can be called without a user, for seeding", async () => {
    const media = await saveImage(await png(), "Seeded");

    expect(media).toEqual({ id: media.id, path: media.path, alt: "Seeded", width: 40, height: 20 });
    expect(await storedFiles()).toHaveLength(1);
    expect(await auditRows()).toEqual([{ userId: null, action: "create", entityId: media.id }]);
  });
});

describe("serving /media", () => {
  it("serves the file for a year, to any origin, without a session", async () => {
    const media = await uploaded();

    const res = await request(createApp()).get(media.path);

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("image/webp");
    expect(res.headers["cache-control"]).toContain("max-age=31536000");
    expect(res.headers["cache-control"]).toContain("immutable");
    expect(res.headers["cross-origin-resource-policy"]).toBe("cross-origin");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
  });

  it.each([
    ["a Range past the end of the file", "range", "bytes=999999-", 416],
    ["an If-Match that no longer holds", "if-match", '"something-else"', 412],
  ])("does not let the answer to %s be cached", async (_what, header, value, status) => {
    const media = await uploaded();

    const res = await request(createApp()).get(media.path).set(header, value);

    expect(res.status, res.text).toBe(status);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["content-type"]).toContain("application/json");
    expect(res.headers).not.toHaveProperty("last-modified");
    expect(res.body.error.code).toBe("VALIDATION");
    if (status === 416) expect(res.headers["content-range"]).toMatch(/^bytes \*\/\d+$/);
  });

  it("keeps the same-origin policy everywhere else", async () => {
    const res = await request(createApp()).get("/api/v1/health");
    expect(res.headers["cross-origin-resource-policy"]).toBe("same-origin");
  });

  it("serves only uploaded images, never a path outside the folder", async () => {
    await mkdir(env.UPLOAD_DIR, { recursive: true });
    await writeFile(join(env.UPLOAD_DIR, "notes.txt"), "private");
    const outside = `${randomUUID()}.webp`;
    await writeFile(join(env.UPLOAD_DIR, "..", outside), "private");
    const app = createApp();

    try {
      for (const path of [
        "/media/notes.txt",
        `/media/..%2f${outside}`,
        `/media/..%5c${outside}`,
        `/media/%2e%2e/${outside}`,
        "/media/..%2f..%2fpackage.json",
        `/media/${randomUUID()}.webp`,
        "/media/%00",
        "/media/",
        "/media",
      ]) {
        const res = await request(app).get(path);
        expect(res.status, path).toBe(404);
        expect(res.body.error.code, path).toBe("NOT_FOUND");
        expect(res.headers["cache-control"], path).toBe("no-store");
      }
    } finally {
      await rm(join(env.UPLOAD_DIR, "..", outside), { force: true });
    }
  });
});

describe("list and edit", () => {
  it("lists newest first as a bare array", async () => {
    const first = await uploaded(undefined, "first");
    const second = await uploaded(undefined, "second");

    const res = await admin.get(MEDIA);

    expect(res.status).toBe(200);
    expect(res.body).toEqual([second, first]);
  });

  it("changes the alt text", async () => {
    const media = await uploaded();

    const res = await admin.patch(`${MEDIA}/${media.id}`).send({ alt: " New words ", path: "/media/other.webp" });

    expect(res.status, res.text).toBe(200);
    expect(res.body).toEqual({ ...media, alt: "New words" });
    expect((await auditRows()).at(-1)).toEqual({ userId: admin.userId, action: "update", entityId: media.id });
  });

  it("refuses a missing alt or an unknown image", async () => {
    const media = await uploaded();
    expect((await admin.patch(`${MEDIA}/${media.id}`).send({})).status).toBe(400);
    expect((await admin.patch(`${MEDIA}/nope`).send({ alt: "x" })).status).toBe(404);
    expect((await admin.delete(`${MEDIA}/nope`)).status).toBe(404);
  });
});

const section = (type: "collection_banner" | "promo_rows", content: object) =>
  prisma.homeSection.create({ data: { type, content, active: false } });

describe("delete", () => {
  async function expectInUse(media: { id: string; path: string }, where: string) {
    const res = await admin.delete(`${MEDIA}/${media.id}`);
    expect(res.status, res.text).toBe(409);
    expect(res.body.error.code).toBe("IN_USE");
    expect(res.body.error.message).toContain(where);
    expect(await prisma.media.count({ where: { id: media.id } })).toBe(1);
    expect(await storedFiles()).toContain(media.path.replace("/media/", ""));
  }

  it("removes an unused image and its file", async () => {
    const media = await uploaded();

    expect((await admin.delete(`${MEDIA}/${media.id}`)).status).toBe(204);

    expect(await storedFiles()).toEqual([]);
    expect(await prisma.media.count()).toBe(0);
    expect((await request(createApp()).get(media.path)).status).toBe(404);
    expect((await auditRows()).at(-1)).toEqual({ userId: admin.userId, action: "delete", entityId: media.id });
  });

  it("still succeeds when the file is already gone", async () => {
    const media = await uploaded();
    await rm(onDisk(media.path));

    expect((await admin.delete(`${MEDIA}/${media.id}`)).status).toBe(204);
  });

  it("keeps an image used by a product", async () => {
    const media = await uploaded();
    await makeProduct({ images: [{ mediaId: media.id, colourId: null, display: "cover", order: 0 }] });

    await expectInUse(media, 'product "Namaz Guide"');
  });

  it("waits for a save that is about to use the image, then refuses", async () => {
    const media = await uploaded();
    const category = await createCategory("Caps");
    let deletion!: Promise<request.Response>;

    await prisma.$transaction(async (tx) => {
      await tx.category.update({ where: { id: category.id }, data: { imageId: media.id } });
      deletion = admin.delete(`${MEDIA}/${media.id}`).then((res) => res);
      // Long enough for the delete to reach the row this transaction holds.
      await new Promise((done) => setTimeout(done, 500));
    });

    const res = await deletion;
    expect(res.status, res.text).toBe(409);
    expect(res.body.error.code).toBe("IN_USE");
    expect(await storedFiles()).toHaveLength(1);
  });

  it("keeps an image used by a category", async () => {
    const media = await uploaded();
    const category = await createCategory("Caps");
    await prisma.category.update({ where: { id: category.id }, data: { imageId: media.id } });

    await expectInUse(media, 'category "Caps"');
  });

  it("keeps an image used by a collection banner", async () => {
    const media = await uploaded();
    await section("collection_banner", { heading: "Books", mediaIds: ["other", media.id] });

    await expectInUse(media, "collection banner");
  });

  it("keeps an image used by a promo row", async () => {
    const media = await uploaded();
    await section("promo_rows", { rows: [{ mediaId: "other" }, { mediaId: media.id }] });

    await expectInUse(media, "promo rows");
  });
});

describe("findUsage", () => {
  it("names every place once, and nothing for an unused image", async () => {
    const media = await uploaded();
    const other = await uploaded();
    expect(await findUsage(media.id)).toEqual([]);

    const category = await createCategory("Caps");
    await prisma.category.update({ where: { id: category.id }, data: { imageId: media.id } });
    const image = { mediaId: media.id, colourId: null, display: "cover" as const, order: 0 };
    await makeProduct({ images: [image, { ...image, order: 1 }] });
    await section("collection_banner", { mediaIds: [media.id, media.id] });
    await section("promo_rows", { rows: [{ mediaId: media.id }] });

    expect(await findUsage(media.id)).toEqual([
      'category "Caps"',
      'product "Namaz Guide"',
      "a home page collection banner",
      "the home page promo rows",
    ]);
    expect(await findUsage(other.id)).toEqual([]);
  });

  it("copes with section content of an unexpected shape", async () => {
    await section("collection_banner", {});
    await section("promo_rows", { rows: [null, "x"] });
    await section("promo_rows", []);

    expect(await findUsage("anything")).toEqual([]);
  });
});
