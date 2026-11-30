import { asc, eq, inArray, sql } from "drizzle-orm";
import { replayRatings, type Replay, type ReplayNight } from "@/domain/rerate";
import { STARTING_RATING } from "@/domain/rating";
import { db } from "@/lib/db";
import { fixtures, ratingEvents } from "@/lib/db/schema";
import {
  playerProfiles,
  recordedScoreFor,
  selectedForFixture,
  submittedReportsFor,
} from "./settlement";

/**
 * Re-rates every played night under the current rules. See `domain/rerate.ts` for why.
 *
 * Reads the same team sheets, questionnaires and recorded scores the settlement reads,
 * so the only thing that differs from the original settle is the formula. Only ratings
 * are rewritten: scores, badges and reports are left exactly as they are.
 */

export interface RerateResult {
  replay: Replay;
  nights: number;
  /** Rating events that belong to no team sheet any more, removed on apply. */
  orphanedEvents: number;
}

export async function loadReplayNights(): Promise<ReplayNight[]> {
  const played = await db()
    .select({ id: fixtures.id })
    .from(fixtures)
    .where(eq(fixtures.status, "played"))
    .orderBy(asc(fixtures.kickoff_at), asc(fixtures.id));

  const nights: ReplayNight[] = [];

  for (const fixture of played) {
    const selected = await selectedForFixture(fixture.id);
    if (selected.length === 0) continue;

    const [profiles, reports, score] = await Promise.all([
      playerProfiles(selected.map((s) => s.playerId)),
      submittedReportsFor(fixture.id),
      recordedScoreFor(fixture.id),
    ]);

    nights.push({
      fixtureId: fixture.id,
      players: selected.map((s) => ({
        playerId: s.playerId,
        side: s.side,
        isSub: s.isSub,
        displayName: profiles.get(s.playerId)?.displayName ?? "Someone",
        emoji: profiles.get(s.playerId)?.emoji ?? "⚽",
      })),
      reports,
      score,
    });
  }

  return nights;
}

export async function rerateHistory({ apply }: { apply: boolean }): Promise<RerateResult> {
  const nights = await loadReplayNights();
  const replay = replayRatings(nights);

  const replayed = new Set(replay.events.map((e) => `${e.playerId}:${e.fixtureId}`));
  const existing = await db()
    .select({
      id: ratingEvents.id,
      player_id: ratingEvents.player_id,
      fixture_id: ratingEvents.fixture_id,
    })
    .from(ratingEvents);
  const orphans = existing.filter((e) => !replayed.has(`${e.player_id}:${e.fixture_id}`));

  if (apply) {
    // A handful of set-based statements rather than one per row: a transaction held
    // open across a hundred-odd round trips on the serverless driver timed out and
    // dropped its connection. One transaction still, so it lands whole or not at all.
    await db().transaction(async (tx) => {
      if (orphans.length > 0) {
        await tx.delete(ratingEvents).where(
          inArray(
            ratingEvents.id,
            orphans.map((o) => o.id),
          ),
        );
      }

      if (replay.events.length > 0) {
        // The original reason and timestamp are kept: they say what happened on the
        // night, which has not changed. Only the numbers move.
        await tx
          .insert(ratingEvents)
          .values(
            replay.events.map((event) => ({
              player_id: event.playerId,
              fixture_id: event.fixtureId,
              reason: event.change.reason,
              rating_before: String(event.change.before),
              rating_after: String(event.change.after),
              delta: String(event.change.delta),
            })),
          )
          .onConflictDoUpdate({
            target: [ratingEvents.player_id, ratingEvents.fixture_id],
            set: {
              rating_before: sql`excluded.rating_before`,
              rating_after: sql`excluded.rating_after`,
              delta: sql`excluded.delta`,
            },
          });
      }

      // Everybody who played goes to where the replay finishes; everybody else to 65.
      const finals = [...replay.ratings].map(
        ([id, rating]) => sql`(${id}::uuid, ${String(rating)}::numeric)`,
      );
      await tx.execute(sql`
        UPDATE players p
        SET rating = COALESCE(f.rating, ${String(STARTING_RATING)}::numeric)
        FROM players p2
        LEFT JOIN (VALUES ${sql.join(finals, sql`, `)}) AS f(id, rating) ON f.id = p2.id
        WHERE p.id = p2.id
      `);
    });
  }

  return { replay, nights: nights.length, orphanedEvents: orphans.length };
}
