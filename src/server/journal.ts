import { prisma } from "./db";
import type { JournalStateDTO } from "@/lib/types";

/**
 * JAZ://JOURNAL — a one-way mirror of the owner's entries page: a markdown
 * file living in its own private repo (the "separate static page"). Entries
 * are `## YYYY-MM-DD optional title` headings; everything until the next
 * `##` heading is the body. The file is the source of truth — sync inserts
 * new entries, updates edited ones, and deletes rows whose heading vanished.
 *
 * Sync runs from the daily cron AND from the owner's [sync now] button; both
 * funnel through syncJournal(), which never throws — failures land in
 * JournalSyncState.lastError so the panel can show them.
 *
 * Config (Vercel env — remember: env changes need a redeploy):
 *   JOURNAL_REPO  = "owner/repo" on GitHub (private; that is the point)
 *   JOURNAL_PATH  = path of the markdown file in it (default "entries.md")
 *   JOURNAL_TOKEN = fine-grained PAT, read-only Contents scope on that repo
 */

const HEADING = /^##\s+(\d{4}-\d{2}-\d{2})\s*(.*)$/;

type ParsedEntry = { date: string; title: string | null; body: string };

/** Split the page into entries. Text before the first dateline is ignored. */
export function parseEntries(md: string): ParsedEntry[] {
  const entries: ParsedEntry[] = [];
  let current: ParsedEntry | null = null;
  const lines: string[] = [];
  const flush = () => {
    if (current) {
      current.body = lines.join("\n").trim();
      entries.push(current);
      lines.length = 0;
    }
  };
  for (const line of md.split(/\r?\n/)) {
    const m = HEADING.exec(line);
    if (m) {
      flush();
      current = { date: m[1], title: m[2].trim() || null, body: "" };
    } else if (current) {
      lines.push(line);
    }
  }
  flush();
  return entries;
}

async function fetchPage(): Promise<string> {
  const repo = process.env.JOURNAL_REPO;
  const token = process.env.JOURNAL_TOKEN;
  const path = process.env.JOURNAL_PATH ?? "entries.md";
  if (!repo || !token) {
    throw new Error("mirror unconfigured: set JOURNAL_REPO and JOURNAL_TOKEN, then redeploy.");
  }
  const res = await fetch(`https://api.github.com/repos/${repo}/contents/${path}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github.raw+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`the page did not answer (${res.status}).`);
  return res.text();
}

/**
 * Pull the page and mirror it into JournalEntry. sourceKey is the entry's
 * dateline plus its ordinal among same-date entries in file order — stable
 * under body edits (an edit updates in place), regenerated on reorders
 * (harmless: the mirror just deletes and re-creates the moved rows).
 */
export async function syncJournal(): Promise<JournalStateDTO> {
  try {
    const parsed = parseEntries(await fetchPage());
    const counters = new Map<string, number>();
    const keyed = parsed.map((e) => {
      const n = counters.get(e.date) ?? 0;
      counters.set(e.date, n + 1);
      return { ...e, sourceKey: `${e.date}#${String(n).padStart(2, "0")}` };
    });
    const now = new Date();
    await prisma.$transaction(async (tx) => {
      // mirror semantics: rows whose heading left the file leave the table
      await tx.journalEntry.deleteMany({
        where: { sourceKey: { notIn: keyed.map((k) => k.sourceKey) } },
      });
      for (const e of keyed) {
        const entryDate = new Date(`${e.date}T00:00:00Z`);
        await tx.journalEntry.upsert({
          where: { sourceKey: e.sourceKey },
          create: { sourceKey: e.sourceKey, entryDate, title: e.title, body: e.body },
          update: { entryDate, title: e.title, body: e.body },
        });
      }
      await tx.journalSyncState.upsert({
        where: { id: 1 },
        create: { id: 1, lastSyncAt: now, lastError: null, entryCount: keyed.length },
        update: { lastSyncAt: now, lastError: null, entryCount: keyed.length },
      });
    });
  } catch (err) {
    const lastError = err instanceof Error ? err.message : "sync failed.";
    await prisma.journalSyncState.upsert({
      where: { id: 1 },
      create: { id: 1, lastError },
      update: { lastError },
    });
  }
  return getJournalState();
}

export async function getJournalState(): Promise<JournalStateDTO> {
  const [entries, state] = await Promise.all([
    prisma.journalEntry.findMany({ orderBy: [{ entryDate: "desc" }, { sourceKey: "desc" }] }),
    prisma.journalSyncState.findUnique({ where: { id: 1 } }),
  ]);
  return {
    entries: entries.map((e) => ({
      id: e.id,
      date: e.entryDate.toISOString().slice(0, 10),
      title: e.title,
      body: e.body,
      syncedAt: e.syncedAt.toISOString(),
    })),
    lastSyncAt: state?.lastSyncAt?.toISOString() ?? null,
    lastError: state?.lastError ?? null,
  };
}
