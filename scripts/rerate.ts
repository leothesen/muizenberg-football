/**
 * Re-rate every played night under the current rating rules.
 *
 *   DATABASE_URL=... pnpm dlx tsx scripts/rerate.ts           # preview, writes nothing
 *   DATABASE_URL=... pnpm dlx tsx scripts/rerate.ts --apply   # rewrite the ratings
 *
 * Prints the table as it is and as it would be. Take a Neon branch of production
 * before running with --apply; that branch is the undo.
 */
import { db } from "@/lib/db";
import { players } from "@/lib/db/schema";
import { rerateHistory } from "@/lib/repo/rerate";

async function main() {
  const apply = process.argv.includes("--apply");

  const before = await db()
    .select({ id: players.id, name: players.display_name, rating: players.rating })
    .from(players);

  const { replay, nights, orphanedEvents } = await rerateHistory({ apply });

  const rows = before
    .filter((p) => replay.ratings.has(p.id))
    .map((p) => {
      const now = Number(p.rating);
      const next = replay.ratings.get(p.id)!;
      return { name: p.name, now, next };
    })
    .sort((a, b) => b.next - a.next || a.name.localeCompare(b.name));

  const oldRank = [...rows].sort((a, b) => b.now - a.now);

  console.log(
    `${apply ? "APPLIED" : "PREVIEW"}: ${nights} nights, ${replay.events.length} ratings`,
  );
  if (orphanedEvents > 0) console.log(`${orphanedEvents} rating events with no team sheet`);
  console.log("");
  console.log("new  old  player             now     new    change");
  rows.forEach((r, i) => {
    const was = oldRank.indexOf(r) + 1;
    const change = r.next - r.now;
    console.log(
      `${String(i + 1).padStart(3)}  ${String(was).padStart(3)}  ${r.name.padEnd(17)} ${r.now.toFixed(2).padStart(6)}  ${r.next.toFixed(2).padStart(6)}  ${(change >= 0 ? "+" : "") + change.toFixed(2)}`,
    );
  });

  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
