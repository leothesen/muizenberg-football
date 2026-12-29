import { and, desc, eq, isNull, lt, sql } from "drizzle-orm";
import {
  buildYearReview,
  type YearGame,
  type YearQuestion,
  type YearReview,
  type YearVote,
} from "@/domain/year-review";
import type { SeasonStatRow } from "@/domain/leaderboards";
import { db } from "@/lib/db";
import {
  fixtures,
  fixtureTeams,
  ratingEvents,
  vPlayerFixtureStats,
  yearReviews,
  yearVotes,
} from "@/lib/db/schema";
import { seasonTable } from "./stats";

/** The end-of-year review: what happened, and what people voted for underneath it. */

export type YearReviewRow = typeof yearReviews.$inferSelect;

/**
 * The season table as it stood at the end of the season.
 *
 * `seasonTable` reads the rating a player has today. That is the same thing on the day
 * the album goes out, and stops being once January's games move it, while the
 * "My 2026" button goes on being pressed.
 */
async function finalTable(seasonId: string): Promise<SeasonStatRow[]> {
  const [rows, last] = await Promise.all([
    seasonTable(seasonId),
    db()
      .selectDistinctOn([ratingEvents.player_id], {
        player_id: ratingEvents.player_id,
        rating: ratingEvents.rating_after,
      })
      .from(ratingEvents)
      .innerJoin(fixtures, eq(fixtures.id, ratingEvents.fixture_id))
      .where(eq(fixtures.season_id, seasonId))
      .orderBy(ratingEvents.player_id, desc(fixtures.kickoff_at)),
  ]);

  const ratings = new Map(last.map((row) => [row.player_id, Number(row.rating)]));
  return rows.map((row) => ({ ...row, rating: ratings.get(row.playerId) ?? row.rating }));
}

async function gamesOf(seasonId: string): Promise<YearGame[]> {
  const [teams, claims] = await Promise.all([
    db()
      .select({
        id: fixtures.id,
        kickoff_at: fixtures.kickoff_at,
        name: fixtureTeams.name,
        goals: fixtureTeams.goals,
      })
      .from(fixtures)
      .innerJoin(fixtureTeams, eq(fixtureTeams.fixture_id, fixtures.id))
      .where(and(eq(fixtures.season_id, seasonId), eq(fixtures.status, "played")))
      .orderBy(fixtures.kickoff_at, fixtureTeams.side),
    db()
      .select({
        id: vPlayerFixtureStats.fixture_id,
        goals: sql<string>`sum(${vPlayerFixtureStats.goals})`,
      })
      .from(vPlayerFixtureStats)
      .where(eq(vPlayerFixtureStats.season_id, seasonId))
      .groupBy(vPlayerFixtureStats.fixture_id),
  ]);

  const claimed = new Map(claims.map((row) => [row.id, Number(row.goals)]));
  const games = new Map<string, YearGame>();
  for (const row of teams) {
    const game = games.get(row.id) ?? {
      kickoffAt: new Date(row.kickoff_at),
      sides: [],
      claimed: claimed.get(row.id) ?? 0,
    };
    game.sides.push({ name: row.name, goals: row.goals });
    games.set(row.id, game);
  }
  return [...games.values()];
}

export interface YearData {
  review: YearReview;
  rows: SeasonStatRow[];
}

export async function yearData(seasonId: string, year: number): Promise<YearData> {
  const [rows, games] = await Promise.all([finalTable(seasonId), gamesOf(seasonId)]);
  return { review: buildYearReview(year, rows, games), rows };
}

export async function yearReviewRow(year: number): Promise<YearReviewRow | null> {
  const [row] = await db().select().from(yearReviews).where(eq(yearReviews.year, year));
  return row ?? null;
}

/** Take the year, so a cron that fires twice cannot post the album twice. */
export async function claimYearReview(params: {
  year: number;
  seasonId: string;
  chatId: number;
}): Promise<boolean> {
  const inserted = await db()
    .insert(yearReviews)
    .values({ year: params.year, season_id: params.seasonId, chat_id: params.chatId })
    .onConflictDoNothing()
    .returning({ year: yearReviews.year });
  return inserted.length > 0;
}

/** Nothing was sent after all, so let the next run try again. */
export async function releaseYearReview(year: number): Promise<void> {
  await db().delete(yearReviews).where(eq(yearReviews.year, year));
}

export async function rememberYearMessage(year: number, messageId: number): Promise<void> {
  await db().update(yearReviews).set({ message_id: messageId }).where(eq(yearReviews.year, year));
}

/** Shut the vote on the last review from before this year. Null when there is none. */
export async function closeYearVote(thisYear: number): Promise<YearReviewRow | null> {
  const [closed] = await db()
    .update(yearReviews)
    .set({ closed_at: sql`now()` })
    .where(
      and(
        isNull(yearReviews.closed_at),
        lt(yearReviews.year, thisYear),
        eq(yearReviews.year, sql`(select max(year) from year_reviews where year < ${thisYear})`),
      ),
    )
    .returning();
  return closed ?? null;
}

export async function reopenYearVote(year: number): Promise<void> {
  await db().update(yearReviews).set({ closed_at: null }).where(eq(yearReviews.year, year));
}

export async function yearVotesFor(year: number): Promise<YearVote[]> {
  return db()
    .select({
      question: yearVotes.question,
      voterId: yearVotes.voter_id,
      choiceId: yearVotes.choice_id,
    })
    .from(yearVotes)
    .where(eq(yearVotes.year, year));
}

/** One answer each: answering again changes it. */
export async function castYearVote(params: {
  year: number;
  question: YearQuestion;
  voterId: string;
  choiceId: string;
}): Promise<void> {
  await db()
    .insert(yearVotes)
    .values({
      year: params.year,
      question: params.question,
      voter_id: params.voterId,
      choice_id: params.choiceId,
    })
    .onConflictDoUpdate({
      target: [yearVotes.year, yearVotes.question, yearVotes.voter_id],
      set: { choice_id: params.choiceId },
    });
}
