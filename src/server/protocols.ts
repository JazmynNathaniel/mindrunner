import { prisma } from "./db";
import { badRequest, forbidden, notFound } from "./errors";
import type { Dish, DishStateDTO, ProtocolsStateDTO } from "@/lib/types";

/**
 * CHICKEN PROTOCOLS — selfie mechanics. Each dish names a person (HONEY = the
 * owner, JERK = the recipient), so you press the OTHER dish and you upload
 * only your OWN. Pressing unseals the oldest stashed selfie instantly; a bare
 * stash opens a live demand that blares on the subject's side until an upload
 * fulfills it. Rules:
 *   - selfie bytes never leave the server except through /api/selfie/[id],
 *     which serves UNSEALED images to authenticated sessions only
 *   - one open demand per dish; the presser may rescind it
 *   - purge: the owner purges anything; the recipient only his own face
 *   - VANISH CLOCK: an unsealed selfie is deleted 24h after unsealing unless
 *     either side saves it. Sealed stash stock never rots — the clock starts
 *     at the reveal, so a demand-comply upload vanishes 24h after upload.
 */

/** Whose face a role uploads (you are your own dish). */
export const dishOfRole = (role: string): Dish => (role === "ADMIN" ? "HONEY" : "JERK");

/** Who is allowed to press a dish's button (the one craving the other). */
const presserRole = (dish: Dish): string => (dish === "HONEY" ? "RECIPIENT" : "ADMIN");

const isPresser = (dish: Dish, role: string) =>
  (role === "ADMIN" ? "ADMIN" : "RECIPIENT") === presserRole(dish);

const MAX_BYTES = 2 * 1024 * 1024; // post-shrink safety cap, well under Vercel's body limit
const VANISH_MS = 24 * 60 * 60 * 1000; // unsealed + unsaved = gone in a day

/**
 * Magic-byte sniff. The multipart-declared content-type is client-controlled;
 * the first bytes of the payload are not. Whatever we store is re-served with
 * this mime, so it is derived from the bytes and never from the claim.
 */
function sniffImageMime(b: Uint8Array): string | null {
  if (b.length > 11 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    return "image/png";
  }
  if (b.length > 2 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    b.length > 11 &&
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && // "RIFF"
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50 // "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

/**
 * The vanish clock's broom: delete unsealed selfies past the window that
 * nobody saved. Runs lazily on every state read (the panel polls, so active
 * use sweeps constantly) and from the daily cron so bytes never linger in
 * Postgres on a quiet day. /api/selfie/[id] enforces the deadline on read
 * regardless, so a stale id can never serve a vanished face.
 */
export async function sweepVanishedSelfies(): Promise<void> {
  await prisma.selfie.deleteMany({
    where: { savedAt: null, unsealedAt: { lt: new Date(Date.now() - VANISH_MS) } },
  });
}

async function dishState(dish: Dish): Promise<DishStateDTO> {
  const [stock, demand, unsealed] = await Promise.all([
    prisma.selfie.count({ where: { dish, unsealedAt: null } }),
    prisma.selfieDemand.findFirst({ where: { dish, metAt: null }, orderBy: { createdAt: "asc" } }),
    prisma.selfie.findMany({
      where: { dish, unsealedAt: { not: null } },
      orderBy: { unsealedAt: "desc" },
      select: { id: true, unsealedAt: true, savedAt: true, savedBy: true },
    }),
  ]);
  return {
    dish,
    stock,
    demand: demand ? { id: demand.id, at: demand.createdAt.toISOString() } : null,
    unsealed: unsealed.map((s) => ({
      id: s.id,
      at: s.unsealedAt!.toISOString(),
      vanishesAt: s.savedAt ? null : new Date(s.unsealedAt!.getTime() + VANISH_MS).toISOString(),
      savedBy: s.savedAt ? ((s.savedBy ?? null) as "OWNER" | "RECIPIENT" | null) : null,
    })),
  };
}

export async function getProtocolsState(): Promise<ProtocolsStateDTO> {
  await sweepVanishedSelfies();
  const [honey, jerk] = await Promise.all([dishState("HONEY"), dishState("JERK")]);
  return { honey, jerk };
}

/**
 * Press a protocol: unseal the OLDEST stashed selfie (the subject curates the
 * order by stocking chronologically), or open a demand if the stash is bare.
 * `unlocked` tells the client whether it should rain immediately or wait.
 */
export async function pressProtocol(
  dish: Dish,
  role: string
): Promise<{ protocols: ProtocolsStateDTO; unlocked: boolean }> {
  if (!isPresser(dish, role)) {
    throw forbidden("you cannot demand your own dish. that is just a mirror.");
  }
  const open = await prisma.selfieDemand.findFirst({ where: { dish, metAt: null } });
  if (open) throw badRequest("the demand is already blaring. patience.");

  const next = await prisma.selfie.findFirst({
    where: { dish, unsealedAt: null },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  let unlocked = false;
  if (next) {
    await prisma.selfie.update({ where: { id: next.id }, data: { unsealedAt: new Date() } });
    unlocked = true;
  } else {
    await prisma.selfieDemand.create({ data: { dish } });
  }
  return { protocols: await getProtocolsState(), unlocked };
}

/** The presser withdraws their own unanswered demand. */
export async function rescindDemand(dish: Dish, role: string): Promise<ProtocolsStateDTO> {
  if (!isPresser(dish, role)) throw forbidden("that demand is not yours to withdraw.");
  const open = await prisma.selfieDemand.findFirst({ where: { dish, metAt: null } });
  if (!open) throw notFound("demand");
  await prisma.selfieDemand.delete({ where: { id: open.id } });
  return getProtocolsState();
}

/**
 * Upload your own face. An open demand for your dish is fulfilled immediately
 * (the selfie unseals on arrival); otherwise the selfie stocks the stash.
 */
export async function addSelfie(
  role: string,
  bytes: Uint8Array<ArrayBuffer>
): Promise<ProtocolsStateDTO> {
  if (bytes.length === 0) throw badRequest("the image arrived empty.");
  if (bytes.length > MAX_BYTES) {
    throw badRequest("image too large. the shrink ray appears to have failed.");
  }
  const mime = sniffImageMime(bytes);
  if (!mime) throw badRequest("unreadable image format. webp, jpeg or png only.");
  const dish = dishOfRole(role);
  const open = await prisma.selfieDemand.findFirst({
    where: { dish, metAt: null },
    orderBy: { createdAt: "asc" },
  });
  await prisma.selfie.create({
    data: { dish, mime, bytes, unsealedAt: open ? new Date() : null },
  });
  if (open) {
    await prisma.selfieDemand.update({ where: { id: open.id }, data: { metAt: new Date() } });
  }
  return getProtocolsState();
}

/**
 * Serve one UNSEALED selfie's bytes. Sealed stash items are nobody's to view,
 * and a face past its vanish deadline is enforced-deleted right here — the
 * lazy sweep may lag, but the bytes door never serves an expired photo.
 */
export async function getUnsealedSelfie(id: string) {
  const s = await prisma.selfie.findUnique({ where: { id } });
  if (!s || !s.unsealedAt) throw notFound("selfie");
  if (!s.savedAt && s.unsealedAt.getTime() + VANISH_MS <= Date.now()) {
    await prisma.selfie.delete({ where: { id } });
    throw notFound("selfie");
  }
  return { mime: s.mime, bytes: s.bytes };
}

/**
 * Stop the vanish clock on an unsealed selfie. Either side may save — the
 * photo was already revealed to both, so keeping it is not an escalation.
 * Idempotent: a second save changes nothing (first saver keeps the credit).
 */
export async function saveSelfie(id: string, role: string): Promise<ProtocolsStateDTO> {
  const s = await prisma.selfie.findUnique({
    where: { id },
    select: { unsealedAt: true, savedAt: true },
  });
  if (!s || !s.unsealedAt) throw notFound("selfie");
  if (!s.savedAt) {
    await prisma.selfie.update({
      where: { id },
      data: { savedAt: new Date(), savedBy: role === "ADMIN" ? "OWNER" : "RECIPIENT" },
    });
  }
  return getProtocolsState();
}

export async function purgeSelfie(id: string, role: string): Promise<ProtocolsStateDTO> {
  const s = await prisma.selfie.findUnique({ where: { id }, select: { dish: true } });
  if (!s) throw notFound("selfie");
  if (role !== "ADMIN" && s.dish !== dishOfRole(role)) {
    throw forbidden("that face is not yours to purge.");
  }
  await prisma.selfie.delete({ where: { id } });
  return getProtocolsState();
}
