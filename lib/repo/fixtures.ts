import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { and, asc, desc, eq, gt, gte, inArray, isNull, lte } from "drizzle-orm";
import { db } from "@/lib/db";
import { fixtures, seasons } from "@/lib/db/schema";
import type { Venue } from "@/domain/venues";
import { LEAGUE_TIMEZONE, scheduleFor } from "@/domain/schedule";
import { leagueYear } from "@/domain/year-review";
import type { FixtureRow } from "./mappers";

export type SeasonRow = typeof seasons.$inferSelect;

export async function currentSeason(): Promise<SeasonRow | null> {
  const [row] = await db().select().from(seasons).where(isNull(seasons.ended_on)).limit(1);

  return row ?? null;
}

/**
 * The season for the year it is now, opening it if the year has just turned.
 *
 * One season is one calendar year, so the end-of-year review sums up exactly one of
 * them. Ratings belong to the player and are not touched: a new season empties the
 * table and nothing else.
 *
 * `now` is always the time it is, never the kickoff being booked. A January game
 * called in December would otherwise end the season before its last games and its
 * review. That game goes in the old season and is moved across when the new one opens.
 */
export async function ensureSeason(now: Date): Promise<SeasonRow> {
  const existing = await currentSeason();
  const year = leagueYear(now);
  if (existing && Number(existing.started_on.slice(0, 4)) >= year) return existing;

  const opened = await db().transaction(async (tx) => {
    if (existing) {
      const closed = await tx
        .update(seasons)
        .set({ ended_on: `${year - 1}-12-31` })
        .where(and(eq(seasons.id, existing.id), isNull(seasons.ended_on)))
        .returning({ id: seasons.id });
      // Somebody else turned the year over first.
      if (closed.length === 0) return null;
    }

    const [created] = await tx
      .insert(seasons)
      .values({
        name: String(year),
        started_on: existing
          ? `${year}-01-01`
          : formatInTimeZone(now, LEAGUE_TIMEZONE, "yyyy-MM-dd"),
      })
      .returning();

    if (existing) {
      await tx
        .update(fixtures)
        .set({ season_id: created!.id })
        .where(
          and(
            eq(fixtures.season_id, existing.id),
            gte(
              fixtures.kickoff_at,
              fromZonedTime(`${year}-01-01T00:00:00`, LEAGUE_TIMEZONE).toISOString(),
            ),
          ),
        );
    }

    return created!;
  });

  const season = opened ?? (await currentSeason());
  if (!season) throw new Error(`could not open a season for ${year}`);
  return season;
}

export async function fixtureById(id: string): Promise<FixtureRow | null> {
  const [row] = await db().select().from(fixtures).where(eq(fixtures.id, id)).limit(1);

  return (row as FixtureRow) ?? null;
}

/**
 * The fixture currently taking RSVPs, if any.
 *
 * Only one that has not kicked off. A game nobody picked sides for stays `open` for
 * ever, and without the kickoff check it was still "the open fixture" the next week:
 * the poll cron found it, saw its poll already posted, and never booked the new game.
 */
export async function openFixture(now: Date): Promise<FixtureRow | null> {
  const [row] = await db()
    .select()
    .from(fixtures)
    .where(
      and(
        inArray(fixtures.status, ["scheduled", "open"]),
        gt(fixtures.kickoff_at, now.toISOString()),
      ),
    )
    .orderBy(asc(fixtures.kickoff_at))
    .limit(1);

  return (row as FixtureRow) ?? null;
}

/**
 * The kickoffs of recent fixtures, newest first.
 *
 * Feeds domain/nights.ts defaultNightFrom, which reads the night the group last
 * actually played and makes that the fallback for a poll nobody answers. A handful is
 * enough: it only has to find the most recent weeknight, and looking further back
 * would let a long-abandoned habit outvote a recent one.
 */
export async function recentKickoffs(limit = 8): Promise<Date[]> {
  const rows = await db()
    .select({ kickoff_at: fixtures.kickoff_at })
    .from(fixtures)
    .where(inArray(fixtures.status, ["played", "locked"]))
    .orderBy(desc(fixtures.kickoff_at))
    .limit(limit);

  return rows.map((row) => new Date(row.kickoff_at));
}

/**
 * The next fixture that has not happened yet, whatever stage it is at.
 *
 * Unlike openFixture this includes `locked` — a fixture whose teams are already
 * picked. That is deliberate and is the whole point: the hours between picking sides
 * and kicking off are exactly when the weather turns, and a selector that stopped at
 * `open` meant nothing could reach the game on the afternoon it mattered.
 *
 * "Not happened yet" is kickoff, not status: a game stays `locked` until settlement
 * runs, hours after it is over. Selecting on status alone offered a newcomer who
 * joined that evening ✅ for a game that had already been played.
 */
export async function upcomingFixture(now: Date): Promise<FixtureRow | null> {
  const [row] = await db()
    .select()
    .from(fixtures)
    .where(
      and(
        inArray(fixtures.status, ["scheduled", "open", "locked"]),
        gt(fixtures.kickoff_at, now.toISOString()),
      ),
    )
    .orderBy(asc(fixtures.kickoff_at))
    .limit(1);

  return (row as FixtureRow) ?? null;
}

export async function fixtureByKickoff(kickoffAt: Date): Promise<FixtureRow | null> {
  const [row] = await db()
    .select()
    .from(fixtures)
    .where(eq(fixtures.kickoff_at, kickoffAt.toISOString()))
    .limit(1);

  return (row as FixtureRow) ?? null;
}

/**
 * Idempotent by kickoff time: the unique index means a cron that fires twice cannot
 * create two fixtures for the same Wednesday.
 */
export async function ensureFixture(params: {
  seasonId: string;
  kickoffAt: Date;
  rsvpClosesAt: Date;
}): Promise<{ fixture: FixtureRow; created: boolean }> {
  const existing = await fixtureByKickoff(params.kickoffAt);
  if (existing) return { fixture: existing, created: false };

  // Two crons firing at once both pass the check above. The unique index settles it,
  // and `onConflictDoNothing` turns the loser's insert into zero rows rather than an
  // error — so the loser simply reads the winner's fixture, exactly as before.
  const [created] = await db()
    .insert(fixtures)
    .values({
      season_id: params.seasonId,
      kickoff_at: params.kickoffAt.toISOString(),
      rsvp_closes_at: params.rsvpClosesAt.toISOString(),
      status: "scheduled",
    })
    .onConflictDoNothing({ target: fixtures.kickoff_at })
    .returning();

  if (created) return { fixture: created as FixtureRow, created: true };

  const raced = await fixtureByKickoff(params.kickoffAt);
  if (raced) return { fixture: raced, created: false };

  throw new Error(
    `could not create a fixture for ${params.kickoffAt.toISOString()}: insert was refused but no row exists`,
  );
}

/**
 * Put a game on the books at a moment somebody chose.
 *
 * The chat-message counterpart of the Tuesday cron's ensureFixture: same idempotency
 * on the kickoff instant, but it finds or opens the season itself, because a player
 * typing /game on a Thursday has no idea a season is a thing.
 */
export async function bookFixture(
  kickoffAt: Date,
  now: Date,
): Promise<{ fixture: FixtureRow; created: boolean }> {
  const season = await ensureSeason(now);

  return ensureFixture({
    seasonId: season.id,
    kickoffAt,
    rsvpClosesAt: scheduleFor(kickoffAt).rsvpClosesAt,
  });
}

export async function attachRsvpMessage(
  fixtureId: string,
  chatId: number,
  messageId: number,
): Promise<void> {
  await db()
    .update(fixtures)
    .set({ rsvp_chat_id: chatId, rsvp_message_id: messageId, status: "open" })
    .where(eq(fixtures.id, fixtureId));
}

/**
 * Move a fixture to a different place.
 *
 * Anybody in the group can do this, so it is deliberately an update rather than a
 * request: the last person to say where the game is, is right. Coordinates are stored
 * only when the venue actually has them — a name with no pin writes nulls over any
 * previous pin, which is correct, because the old pin belonged to the old place.
 */
export async function setVenue(fixtureId: string, venue: Venue): Promise<void> {
  await db()
    .update(fixtures)
    .set({
      venue: venue.name,
      // numeric columns take a string; passing a JS number here rounds at the driver
      // and drops the sixth decimal, which is about ten centimetres of pitch.
      venue_lat: venue.lat === null ? null : String(venue.lat),
      venue_lon: venue.lon === null ? null : String(venue.lon),
      venue_url: venue.mapsUrl,
    })
    .where(eq(fixtures.id, fixtureId));
}

export async function setFixtureStatus(
  fixtureId: string,
  status: "scheduled" | "open" | "locked" | "played" | "cancelled",
  cancelledReason?: string,
): Promise<void> {
  await db()
    .update(fixtures)
    .set({ status, cancelled_reason: cancelledReason ?? null })
    .where(eq(fixtures.id, fixtureId));
}

/**
 * The fixture whose players should now be asked how it went: locked (so teams were
 * picked) and kicked off long enough ago that the game is over.
 */
export async function fixtureAwaitingReports(
  now: Date,
  afterHours = 1,
): Promise<FixtureRow | null> {
  const cutoff = new Date(now.getTime() - afterHours * 60 * 60 * 1000);

  const [row] = await db()
    .select()
    .from(fixtures)
    .where(and(eq(fixtures.status, "locked"), lte(fixtures.kickoff_at, cutoff.toISOString())))
    .orderBy(desc(fixtures.kickoff_at))
    .limit(1);

  return (row as FixtureRow) ?? null;
}
