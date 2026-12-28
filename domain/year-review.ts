import { toZonedTime } from "date-fns-tz";
import {
  buildLeaderboard,
  LEADERBOARDS,
  ratingTable,
  type LeaderboardKey,
  type SeasonStatRow,
  type TableRow,
} from "./leaderboards";
import { LEAGUE_TIMEZONE } from "./schedule";

/**
 * The end-of-year review: every number in it, worked out in one place.
 *
 * The pictures, the caption and the "My 2026" card all read from here, so none of
 * them can disagree. Nothing here decides how anything is worded except where the
 * joke depends on the numbers.
 */

export function leagueYear(now: Date): number {
  return toZonedTime(now, LEAGUE_TIMEZONE).getFullYear();
}

/** One game that was played, whether or not anybody agreed the score. */
export interface YearGame {
  kickoffAt: Date;
  /** Goals are null when no score was agreed. */
  sides: { name: string; goals: number | null }[];
  /** Goals that individual players said were theirs. */
  claimed: number;
}

export interface YearAward {
  key: LeaderboardKey;
  emoji: string;
  title: string;
  winnerIds: string[];
  /** The winner, or how many people share it. */
  who: string;
  line: string;
}

export interface YearNight {
  kickoffAt: Date;
  high: number;
  low: number;
  claimed: number;
  /** Whether the highest-scoring night was also the most one-sided. */
  alsoBiggestWin: boolean;
}

export interface YearReview {
  year: number;
  games: number;
  players: number;
  goals: number;
  claimed: number;
  table: TableRow[];
  /** Everybody else with man-of-the-match votes, most first. */
  mentions: { displayName: string; votes: number }[];
  championVotes: number;
  awards: YearAward[];
  night: YearNight | null;
  /** Wins by shirt, most first. Null unless there were exactly two shirts. */
  shirts: { name: string; wins: number }[] | null;
  unscored: number;
  /** The weekday most games fell on. */
  weekday: { name: string; games: number } | null;
}

const MENTIONS = 4;

export function buildYearReview(
  year: number,
  rows: SeasonStatRow[],
  games: YearGame[],
): YearReview {
  const table = ratingTable(rows, rows.length);
  const champion = table[0];

  const scored = games.flatMap((game) => {
    const [a, b] = game.sides;
    if (!a || !b || a.goals === null || b.goals === null) return [];
    return [
      {
        game,
        total: a.goals + b.goals,
        margin: Math.abs(a.goals - b.goals),
        high: Math.max(a.goals, b.goals),
        low: Math.min(a.goals, b.goals),
        winner: a.goals === b.goals ? null : a.goals > b.goals ? a.name : b.name,
      },
    ];
  });

  // The first of equals, because it belongs to whoever got there first.
  const byDate = [...scored].sort(
    (x, y) => x.game.kickoffAt.getTime() - y.game.kickoffAt.getTime(),
  );
  const wildest = byDate.reduce<(typeof byDate)[number] | null>(
    (best, next) => (best && best.total >= next.total ? best : next),
    null,
  );

  const names = [...new Set(scored.flatMap(({ game }) => game.sides.map((side) => side.name)))];
  const shirts =
    names.length === 2
      ? names
          .map((name) => ({ name, wins: scored.filter((s) => s.winner === name).length }))
          .sort((x, y) => y.wins - x.wins || x.name.localeCompare(y.name))
      : null;

  return {
    year,
    games: games.length,
    players: table.length,
    goals: scored.reduce((sum, s) => sum + s.total, 0),
    claimed: rows.reduce((sum, row) => sum + row.goals, 0),
    table,
    championVotes: rows.find((row) => row.playerId === champion?.playerId)?.motmVotes ?? 0,
    mentions: rows
      .filter((row) => row.motmVotes > 0 && row.playerId !== champion?.playerId)
      .sort((x, y) => y.motmVotes - x.motmVotes || x.displayName.localeCompare(y.displayName))
      .slice(0, MENTIONS)
      .map((row) => ({ displayName: row.displayName, votes: row.motmVotes })),
    awards: awardsFor(rows, games.length),
    night: wildest
      ? {
          kickoffAt: wildest.game.kickoffAt,
          high: wildest.high,
          low: wildest.low,
          claimed: wildest.game.claimed,
          alsoBiggestWin:
            wildest.margin > 0 && wildest.margin === Math.max(...scored.map((s) => s.margin)),
        }
      : null,
    shirts,
    unscored: games.length - scored.length,
    weekday: busiestWeekday(games),
  };
}

function busiestWeekday(games: YearGame[]): YearReview["weekday"] {
  const counts = new Map<string, number>();
  for (const { kickoffAt } of games) {
    const name = kickoffAt.toLocaleDateString("en-ZA", {
      weekday: "long",
      timeZone: LEAGUE_TIMEZONE,
    });
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const [top] = [...counts].sort((a, b) => b[1] - a[1]);
  return top ? { name: top[0], games: top[1] } : null;
}

function awardsFor(rows: SeasonStatRow[], games: number): YearAward[] {
  const awards: YearAward[] = [];

  for (const definition of LEADERBOARDS) {
    const { entries, unit, unitPlural } = buildLeaderboard(definition.key, rows, rows.length);
    const top = entries[0];
    if (!top) continue;

    const winners = entries.filter((entry) => entry.rank === 1);
    const [second, third] = entries.filter((entry) => entry.rank > 1);
    const amount = `${top.value} ${top.value === 1 ? unit : unitPlural}`;

    awards.push({
      key: definition.key,
      emoji: definition.emoji,
      title: definition.title,
      winnerIds: winners.map((winner) => winner.playerId),
      who:
        winners.length > 2
          ? `${winners.length}-way tie`
          : winners
              .map((winner) => winner.displayName)
              .sort((a, b) => a.localeCompare(b))
              .join(" & "),
      line: awardLine(definition.key, {
        amount,
        value: top.value,
        games,
        shared: winners.length > 1,
        runnerUp: !second
          ? null
          : third?.value === second.value
            ? String(second.value)
            : `${second.displayName}, ${second.value}`,
      }),
    });
  }

  return awards;
}

function awardLine(
  key: LeaderboardKey,
  won: {
    amount: string;
    value: number;
    games: number;
    shared: boolean;
    runnerUp: string | null;
  },
): string {
  switch (key) {
    case "ironman": {
      const missed = won.games - won.value;
      const line = `${won.value} of ${won.games} games.`;
      if (missed === 0) return `${line} Every single one.`;
      return missed === 1 ? `${line} We noticed the one.` : line;
    }
    case "peoplesChampion":
      return `${won.amount} from everyone else`;
    case "goldenBoot":
      return won.shared ? `${won.amount} each, they say` : `${won.amount}, by their own count`;
    case "playmaker":
      return `${won.amount}, also by their own count`;
    case "nutmegKing":
      return `${won.amount}, no apologies`;
    case "aerialKing":
      return won.runnerUp || won.shared
        ? `${won.amount}. They count double.`
        : `${won.amount}. Nobody else claimed any.`;
    default:
      return won.runnerUp && !won.shared ? `${won.amount}. Next best: ${won.runnerUp}` : won.amount;
  }
}

/** "1st", "2nd", "11th". */
export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${{ 1: "st", 2: "nd", 3: "rd" }[n % 10] ?? "th"}`;
}

/** Said under the goal count, and it depends on who has owned up to what. */
export function claimedLine(goals: number, claimed: number): string {
  if (claimed < goals) {
    const missing = goals - claimed;
    return `Players have owned up to ${claimed} of those goals. The other ${missing} ${missing === 1 ? "is" : "are"} still at large.`;
  }
  return claimed === goals
    ? "Players have claimed every one of those goals. Suspicious."
    : `Players have claimed ${claimed} of them. We'd like to see the working.`;
}

/* --- The votes ------------------------------------------------------------------ */

export type YearQuestion = "goal" | "improved" | "firstPick" | "next";

export interface YearQuestionDefinition {
  key: YearQuestion;
  emoji: string;
  title: (year: number) => string;
  ask: (year: number) => string;
}

/** Asked one after another, in this order. */
export const YEAR_VOTES: readonly YearQuestionDefinition[] = [
  {
    key: "goal",
    emoji: "🎯",
    title: () => "Goal of the year",
    ask: () => "Who scored it? You know the one.",
  },
  {
    key: "improved",
    emoji: "📈",
    title: () => "Most improved",
    ask: (year) => `Who got better the most in ${year}?`,
  },
  {
    key: "firstPick",
    emoji: "🤝",
    title: () => "First pick",
    ask: () => "You're choosing a side and you go first. Who do you take?",
  },
];

/** Not a vote about this year, so it is asked on its own and checked a year later. */
export const YEAR_PREDICTION: YearQuestionDefinition = {
  key: "next",
  emoji: "🔮",
  title: (year) => `Champion of ${year + 1}`,
  ask: (year) =>
    `Who finishes ${year + 1} top of the table? You can pick yourself. Call it right and I'll say so next December.`,
};

export function yearQuestion(key: YearQuestion): YearQuestionDefinition {
  return YEAR_VOTES.find((question) => question.key === key) ?? YEAR_PREDICTION;
}

export interface YearVote {
  question: string;
  voterId: string;
  choiceId: string;
}

/** Who came top for one question. Ties are shared, as they are everywhere else. */
export function yearWinners(
  votes: YearVote[],
  question: YearQuestion,
): { choiceIds: string[]; votes: number } | null {
  const tally = new Map<string, number>();
  for (const vote of votes) {
    if (vote.question !== question) continue;
    tally.set(vote.choiceId, (tally.get(vote.choiceId) ?? 0) + 1);
  }
  if (tally.size === 0) return null;

  const most = Math.max(...tally.values());
  return {
    choiceIds: [...tally].filter(([, count]) => count === most).map(([id]) => id),
    votes: most,
  };
}

/**
 * Names for the ballot, with the games played added where two people share a name.
 * A vote for "Liam" is no use to anybody when there are two of them.
 */
export function ballotNames(
  table: Pick<TableRow, "playerId" | "displayName" | "appearances">[],
): Map<string, string> {
  const seen = new Map<string, number>();
  for (const row of table) seen.set(row.displayName, (seen.get(row.displayName) ?? 0) + 1);

  return new Map(
    table.map((row) => [
      row.playerId,
      seen.get(row.displayName)! > 1
        ? `${row.displayName} (${row.appearances} ${row.appearances === 1 ? "game" : "games"})`
        : row.displayName,
    ]),
  );
}
