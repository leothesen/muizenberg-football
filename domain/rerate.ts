import type { RatingChange } from "./rating";
import { STARTING_RATING } from "./rating";
import { settleFixture, type SettlementPlayer, type SubmittedReport } from "./settle";
import type { Scoreline } from "./scoring";

/**
 * Re-rating the whole league under today's rules.
 *
 * The rating formula has changed under a season that was already being played: it
 * used to count goals, assists and the rest, and now only the result, man-of-the-match
 * votes and turning up move it. Changing the formula only changes the nights settled
 * afterwards, so the table kept every point the old rules handed out. This replays
 * every night from the start so the whole table is on one set of rules.
 *
 * It goes through `settleFixture` rather than repeating the formula, so a replay can
 * never disagree with what the bot does on a Wednesday night. Only the ratings are
 * taken from it. The result is always the score already on record, never one worked
 * out again from the questionnaires, so replaying cannot change who won a game.
 */

export interface ReplayNight {
  fixtureId: string;
  /** Everyone on a team sheet. Ratings are ignored; the replay supplies its own. */
  players: Omit<SettlementPlayer, "rating">[];
  reports: SubmittedReport[];
  /** The score on record, or null when the night never had one agreed. */
  score: Scoreline | null;
}

export interface ReplayedEvent {
  fixtureId: string;
  playerId: string;
  change: RatingChange;
}

export interface Replay {
  /** One per player per night, in the order the nights were played. */
  events: ReplayedEvent[];
  /** Where everybody who played ends up. Anybody missing never played: 65. */
  ratings: Map<string, number>;
}

/** Nights must be oldest first: each one is rated against the ratings before it. */
export function replayRatings(nights: readonly ReplayNight[]): Replay {
  const ratings = new Map<string, number>();
  const events: ReplayedEvent[] = [];

  for (const night of nights) {
    const settlement = settleFixture({
      players: night.players.map((p) => ({
        ...p,
        rating: ratings.get(p.playerId) ?? STARTING_RATING,
      })),
      // The reported scores are blanked so the recorded one always wins. The votes
      // in these reports are what man of the match is decided from, so they stay.
      reports: night.reports.map((r) => ({ ...r, goalsFor: null, goalsAgainst: null })),
      recordedScore: night.score,
      // Badges are not being replayed, and nothing in the rating reads these.
      careerBefore: new Map(),
      streakBefore: new Map(),
      badgesHeld: new Map(),
      firstToRespondPlayerId: null,
      promotedPlayerIds: new Set(),
    });

    for (const player of settlement.players) {
      events.push({ fixtureId: night.fixtureId, playerId: player.playerId, change: player.rating });
      ratings.set(player.playerId, player.rating.after);
    }
  }

  return { events, ratings };
}
