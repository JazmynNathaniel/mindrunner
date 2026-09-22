"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { FoldToggle } from "@/components/FoldToggle";
import type { JournalStateDTO } from "@/lib/types";

/**
 * JAZ://JOURNAL — the owner's mirror of her entries page. Owner-only surface
 * for an owner-only API (/api/admin/journal): the recipient has no route to
 * this data, so there is nothing here to hide client-side. Entries fold like
 * everything else; [sync now] pulls the page immediately, cron does the rest.
 */
export function JournalPanel() {
  const [state, setState] = useState<JournalStateDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api<{ journal: JournalStateDTO }>("/api/admin/journal");
      setState(res.journal);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "mirror unreachable.");
    }
  }, []);

  useEffect(() => {
    // initial fetch: setState happens after awaited network I/O
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  async function sync() {
    setBusy(true);
    try {
      const res = await api<{ journal: JournalStateDTO }>("/api/admin/journal", {
        method: "POST",
        body: JSON.stringify({ action: "sync" }),
      });
      setState(res.journal);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "sync failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel p-4" aria-label="journal mirror">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-grid pb-2">
        <h2 className="panel-title glow-violet text-lg tracking-widest">JAZ://JOURNAL</h2>
        <button type="button" className="btn text-xs" disabled={busy} onClick={() => void sync()}>
          {busy ? "syncing..." : "sync now"}
        </button>
      </div>
      <p className="mt-1 text-xs text-dim">mirrored from the entries page. his eyes never touch this.</p>

      {state === null && !error && (
        <p className="mt-3 text-xs text-dim">
          &gt; polishing the mirror... <span className="cursor-blink" aria-hidden="true" />
        </p>
      )}

      {state !== null && (
        <>
          <p className="mt-2 text-xs tracking-widest text-faint">
            LAST SYNC ::{" "}
            {state.lastSyncAt ? new Date(state.lastSyncAt).toLocaleString() : "NEVER"} ·{" "}
            {state.entries.length} ENTRIES
          </p>
          {state.lastError && (
            <p className="mt-1 text-xs text-alert" role="status">
              &gt; {state.lastError}
            </p>
          )}

          {state.entries.length === 0 && !state.lastError && (
            <p className="mt-3 text-xs text-dim">&gt; the page is blank. the mirror waits.</p>
          )}

          <ul className="mt-2 space-y-1">
            {state.entries.map((e) => (
              <li key={e.id} className="text-sm">
                <FoldToggle
                  open={openId === e.id}
                  onToggle={() => setOpenId(openId === e.id ? null : e.id)}
                >
                  <span className="text-faint">{e.date}</span>
                  {e.title && <span className="ml-2">{e.title}</span>}
                </FoldToggle>
                {openId === e.id && (
                  <p className="mt-1 border-l border-grid pl-3 text-sm whitespace-pre-wrap text-dim">
                    {e.body || "(a dateline with nothing under it)"}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      {error && (
        <p className="mt-2 text-xs text-alert" role="status">
          &gt; {error}
        </p>
      )}
    </section>
  );
}
