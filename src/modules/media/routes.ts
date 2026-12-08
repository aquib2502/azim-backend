import express, { Router, type RequestHandler, type Response } from "express";
import multer from "multer";
import { idParamsSchema } from "../../lib/strings.js";
import { validate } from "../../middleware/validate.js";
import type { AdminIdentity } from "../auth/session.js";
import { badFile } from "./image.js";
import { updateMediaSchema, uploadSchema } from "./schema.js";
import { deleteMedia, listMedia, saveImage, updateMedia, uploadDir } from "./service.js";

const MAX_BYTES = 8 * 1024 * 1024;
const ONE_YEAR_MS = 365 * 24 * 60 * 60 * 1000;
const FILE_NAME = /^\/[0-9a-f-]{36}\.webp$/;

const parseUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES, files: 1, fields: 1, parts: 2, fieldSize: 10_000, fieldNestingDepth: 0 },
}).single("file");

/** With memory storage, whatever multer reports is a fault in what was sent. */
const receiveFile: RequestHandler = (req, res, next) => {
  parseUpload(req, res, (error: unknown) => {
    if (!error) return next();
    const tooLarge = error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE";
    next(badFile(tooLarge ? "The file is larger than 8 MB" : "Send one image in the field called file"));
  });
};

const actorId = (res: Response) => (res.locals.user as AdminIdentity).id;

// Mounted behind requireAdmin and requireCsrf, so nothing is read from a stranger.
export const mediaRoutes = Router();

mediaRoutes.get("/", async (_req, res) => {
  res.json(await listMedia());
});

mediaRoutes.post("/", receiveFile, async (req, res) => {
  if (!req.file) throw badFile("Choose an image");
  const { alt } = uploadSchema.parse(req.body);
  res.status(201).json(await saveImage(req.file.buffer, alt, actorId(res)));
});

mediaRoutes.patch("/:id", validate({ params: idParamsSchema, body: updateMediaSchema }), async (_req, res) => {
  res.json(await updateMedia(res.locals.input.params.id, res.locals.input.body.alt, actorId(res)));
});

mediaRoutes.delete("/:id", validate({ params: idParamsSchema }), async (_req, res) => {
  await deleteMedia(res.locals.input.params.id, actorId(res));
  res.status(204).end();
});

/**
 * The public files, mounted at /media. A name is never reused, so a browser may keep a file for ever.
 * Anything that is not an uploaded image falls through to the 404 handler.
 */
export function mediaFiles(): RequestHandler {
  const files = express.static(uploadDir, {
    index: false,
    redirect: false,
    immutable: true,
    maxAge: ONE_YEAR_MS,
    // The store is another origin; Helmet's default would stop it showing these.
    setHeaders: (res) => res.setHeader("Cross-Origin-Resource-Policy", "cross-origin"),
  });
  return (req, res, next) => (FILE_NAME.test(req.path) ? files(req, res, next) : next());
}
