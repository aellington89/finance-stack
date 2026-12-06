// Shared helpers for integration tests that race two sessions on a lock
// (Issue #463, moved here by Issue #542). Not a *.test.ts file, so the
// integration project's include glob doesn't collect it.
//
// A race test sets up its interleaving deterministically: a gate holds one
// transaction open, and waitForBlockedSessions() proves the other is actually
// blocked before the gate opens. Nothing depends on a sleep being long enough.

import { sql } from "drizzle-orm";
import { db } from "@/lib/db";

/** A promise to wait on, and the function that resolves it. */
export function gate(): { open: () => void; wait: Promise<void> } {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => (open = resolve));
  return { open, wait };
}

/**
 * Polls until `n` sessions in this database are blocked on a lock: any lock,
 * row or advisory. Throws after about five seconds.
 */
export async function waitForBlockedSessions(n: number): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const result = await db.execute<{ waiting: number }>(sql`
      SELECT count(*)::int AS waiting FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'
    `);
    if (result.rows[0].waiting >= n) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for ${n} blocked session(s)`);
}
