import type { Prisma } from "../../generated/prisma/client.js";
import { audit } from "../../lib/audit.js";
import { prisma } from "../../lib/prisma.js";
import type { Settings } from "./schema.js";

const ID = "shop";

const DEFAULTS: Settings = {
  shopName: "Azim & Co.",
  tagline: "Islamic Essentials",
  phone: "+91 70210 87387",
  whatsappNumber: "917021087387",
  address: "",
  openingHours: "",
  footerBlurb: "",
  defaultLowStockThreshold: 3,
};

const select = {
  shopName: true,
  tagline: true,
  phone: true,
  whatsappNumber: true,
  address: true,
  openingHours: true,
  footerBlurb: true,
  defaultLowStockThreshold: true,
} satisfies Prisma.SettingSelect;

/** Safe when two callers arrive first at once. */
const createDefaults = (db: Prisma.TransactionClient) =>
  db.setting.createMany({ data: { id: ID, ...DEFAULTS }, skipDuplicates: true });

/** The row is created with the defaults when it is first read. */
export async function getSettings(): Promise<Settings> {
  const find = () => prisma.setting.findUnique({ where: { id: ID }, select });
  const settings = await find();
  if (settings) return settings;
  await createDefaults(prisma);
  return prisma.setting.findUniqueOrThrow({ where: { id: ID }, select });
}

export type PublicSettings = Omit<Settings, "defaultLowStockThreshold">;

/** For the store. Unlike getSettings it writes nothing: a missing row reads as the defaults. */
export async function getPublicSettings(): Promise<PublicSettings> {
  const row = await prisma.setting.findUnique({ where: { id: ID }, select });
  const settings: PublicSettings & Partial<Settings> = { ...(row ?? DEFAULTS) };
  delete settings.defaultLowStockThreshold;
  return settings;
}

/** Expects input parsed by settingsSchema. userId is null for system actions such as seeding. */
export function saveSettings(input: Settings, userId: string | null): Promise<Settings> {
  return prisma.$transaction(async (tx) => {
    await createDefaults(tx);
    const settings = await tx.setting.update({ where: { id: ID }, data: input, select });
    await audit(tx, userId, "update", "Setting", ID);
    return settings;
  });
}
