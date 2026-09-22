import { requireAdmin } from "@/server/auth";
import { tooMany } from "@/server/errors";
import { apiHandler, json } from "@/server/http";
import { getJournalState, syncJournal } from "@/server/journal";
import { rateLimit } from "@/server/ratelimit";
import { journalAction } from "@/server/validation";

// JAZ://JOURNAL — owner-only mirror of the separate entries page. GET reads
// the cached rows; POST {action:"sync"} pulls the page right now. The daily
// cron also syncs, so the mirror stays fresh with nobody pressing anything.

export const GET = apiHandler(async () => {
  const { session } = await requireAdmin();
  if (!rateLimit(`journal:${session.id}`, 60, 60_000)) throw tooMany();
  return json({ journal: await getJournalState() }, { headers: { "Cache-Control": "no-store" } });
});

export const POST = apiHandler(async (req) => {
  const { session } = await requireAdmin();
  if (!rateLimit(`journal-sync:${session.id}`, 6, 60_000)) {
    throw tooMany("the mirror can only be polished so often.");
  }
  journalAction.parse(await req.json());
  return json({ journal: await syncJournal() });
});
