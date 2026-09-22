import { NextResponse } from "next/server";
import { requireUser } from "@/server/auth";
import { tooMany } from "@/server/errors";
import { apiHandler, json } from "@/server/http";
import { getUnsealedSelfie, purgeSelfie, saveSelfie } from "@/server/protocols";
import { rateLimit } from "@/server/ratelimit";
import { selfieAction } from "@/server/validation";

type Ctx = { params: Promise<{ id: string }> };

// Serves ONE unsealed selfie's bytes to an authenticated session — the only
// door the images ever leave through. no-store keeps the kill switch honest:
// a purged (or vanished) face is not lingering in some cache. DELETE is that
// kill switch (owner: any; recipient: only his own dish — rules in
// server/protocols.ts). PATCH {action:"save"} stops the 24h vanish clock.

export const GET = apiHandler(async (req, ctx: Ctx) => {
  const { session } = await requireUser();
  if (!rateLimit(`selfie-view:${session.id}`, 120, 60_000)) throw tooMany();
  const { id } = await ctx.params;
  const { mime, bytes } = await getUnsealedSelfie(id);
  return new NextResponse(new Uint8Array(bytes), {
    headers: {
      "Content-Type": mime,
      "Cache-Control": "private, no-store",
      "Content-Disposition": "inline",
    },
  });
});

export const PATCH = apiHandler(async (req, ctx: Ctx) => {
  const { user, session } = await requireUser();
  if (!rateLimit(`selfie-save:${session.id}`, 30, 60_000)) throw tooMany();
  const { id } = await ctx.params;
  selfieAction.parse(await req.json()); // "save" is the only verb today
  return json({ protocols: await saveSelfie(id, user.role) });
});

export const DELETE = apiHandler(async (req, ctx: Ctx) => {
  const { user, session } = await requireUser();
  if (!rateLimit(`selfie-purge:${session.id}`, 20, 60_000)) throw tooMany();
  const { id } = await ctx.params;
  return json({ protocols: await purgeSelfie(id, user.role) });
});
