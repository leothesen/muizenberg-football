import {
  ballotNames,
  ordinal,
  YEAR_PREDICTION,
  YEAR_VOTES,
  yearQuestion,
  yearWinners,
  type YearQuestion,
  type YearReview,
  type YearVote,
} from "@/domain/year-review";
import type { SeasonStatRow, TableRow } from "@/domain/leaderboards";
import { encodeCallback, type YearBallot } from "@/lib/telegram/callbacks";
import type { InlineKeyboardMarkup } from "@/lib/telegram/types";
import { bold, escapeHtml, italic, playerLabel, plural, sentenceList } from "./format";

/** The words around the end-of-year album. The pictures' own words are in lib/og. */

/** Under the album. Short: the pictures say the rest. */
export function yearCaption(review: YearReview): string {
  const lines = [`🏁 ${bold(`That was ${review.year}`)}`, ""];
  const champion = review.table[0];

  lines.push(
    `${plural(review.games, "game")}, ${plural(review.players, "player")} and ${plural(review.goals, "goal")}.` +
      (champion
        ? ` ${escapeHtml(champion.displayName)} finishes top and is your player of the season.`
        : ""),
  );

  const missing = review.goals - review.claimed;
  if (missing > 0) {
    lines.push("", `${plural(missing, "goal")} still looking for an owner.`);
  }

  lines.push(
    "",
    italic("Every number was typed in by the player it belongs to. Take it up with them."),
  );
  return lines.join("\n");
}

/** The message with the buttons, straight after the album. */
export function yearInviteMessage(
  year: number,
  lastPrediction: { correct: string[]; asked: number; champion: string } | null,
): string {
  const lines = [
    `🗳 ${bold("Your turn")}`,
    "",
    `Three quick votes on ${year}, and a prediction for ${year + 1}. Only you see your answers. Results on 2 January.`,
  ];

  if (lastPrediction) {
    const { correct, asked, champion } = lastPrediction;
    lines.push(
      "",
      correct.length > 0
        ? `🔮 A year ago, ${plural(asked, "person", "people")} called who'd win ${year}. ${sentenceList(correct.map(escapeHtml))} got it right.`
        : `🔮 A year ago, ${plural(asked, "person", "people")} called who'd win ${year}. Nobody said ${escapeHtml(champion)}.`,
    );
  }

  return lines.join("\n");
}

export function yearInviteKeyboard(year: number): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        {
          text: "🗳 Vote",
          callback_data: encodeCallback({ kind: "yearVote", year, ballot: "votes" }),
        },
        { text: `🃏 My ${year}`, callback_data: encodeCallback({ kind: "yearCard", year }) },
      ],
      [
        {
          text: `🔮 Who wins ${year + 1}?`,
          callback_data: encodeCallback({ kind: "yearVote", year, ballot: "prediction" }),
        },
      ],
    ],
  };
}

/**
 * One question, with a button for everybody who played.
 *
 * You cannot vote for yourself, so you are not on the list. The prediction is the
 * exception: backing yourself is the best answer anybody can give to it.
 */
export function yearBallot(params: {
  year: number;
  question: YearQuestion;
  table: TableRow[];
  voterId: string;
  current: string | null;
}): { text: string; keyboard: InlineKeyboardMarkup } {
  const { year, question } = params;
  const definition = yearQuestion(question);
  const position = YEAR_VOTES.findIndex((vote) => vote.key === question);
  const names = ballotNames(params.table);

  const buttons = params.table
    .filter((row) => question === "next" || row.playerId !== params.voterId)
    .sort((a, b) => a.displayName.localeCompare(b.displayName))
    .map((row) => ({
      text: `${row.playerId === params.current ? "✅" : row.emoji} ${names.get(row.playerId)}`,
      callback_data: encodeCallback({ kind: "yearPick", year, question, playerId: row.playerId }),
    }));

  // Two to a row: Telegram cuts a label short to fit, and these are people's names.
  const rows: InlineKeyboardMarkup["inline_keyboard"] = [];
  for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2));
  rows.push([
    {
      text: params.current ? "Keep my answer" : "Skip",
      callback_data: encodeCallback({ kind: "yearPick", year, question, playerId: null }),
    },
  ]);

  const count = position >= 0 ? ` (${position + 1} of ${YEAR_VOTES.length})` : "";
  return {
    text: `${definition.emoji} ${bold(definition.title(year) + count)}\n${escapeHtml(definition.ask(year))}`,
    keyboard: { inline_keyboard: rows },
  };
}

/** After the last question: what they said, and that it can still change. */
export function yearBallotDone(
  year: number,
  ballot: YearBallot,
  mine: YearVote[],
  table: TableRow[],
): string {
  const names = ballotNames(table);
  const questions = ballot === "votes" ? YEAR_VOTES : [YEAR_PREDICTION];
  const lines = [`🗳 ${bold("That's you done")}`, ""];

  for (const question of questions) {
    const choice = mine.find((vote) => vote.question === question.key)?.choiceId;
    const name = choice ? names.get(choice) : undefined;
    lines.push(
      `${question.emoji} ${question.title(year)}: ${name ? bold(name) : italic("no answer")}`,
    );
  }

  lines.push("", italic("Changed your mind? Tap the button again before 2 January."));
  return lines.join("\n");
}

/** What a person did all year, for when the picture cannot be drawn. */
export function myYearMessage(review: YearReview, mine: SeasonStatRow | undefined): string {
  const rank = review.table.find((row) => row.playerId === mine?.playerId)?.rank;
  if (!mine || !rank) return notPlayedMessage(review.year);

  const awards = review.awards.filter((award) => award.winnerIds.includes(mine.playerId));
  const lines = [
    `🃏 ${bold(`Your ${review.year}`)}`,
    "",
    `${playerLabel(mine)} finished ${bold(`${ordinal(rank)} of ${review.players}`)} on ${mine.rating.toFixed(1)}.`,
    `${plural(mine.appearances, "game")}, ${plural(mine.wins, "win")}, ${plural(mine.goals, "goal")}, ${plural(mine.assists, "assist")}, ${plural(mine.nutmegs, "nutmeg")}, ${plural(mine.tackles, "tackle")}, ${plural(mine.saves, "save")}.`,
  ];
  if (awards.length > 0) {
    lines.push("", awards.map((award) => `${award.emoji} ${award.title}`).join("\n"));
  }
  return lines.join("\n");
}

export function notPlayedMessage(year: number): string {
  return `You didn't play in ${year}, so there's nothing to hold against you. ${year + 1} is wide open.`;
}

/** A tie wider than this is a tie, not a list of winners. */
const TIE_NAMES_SHOWN = 3;

/** The last message of a rehearsal. A failure is spelled out: finding it is the point. */
export function rehearsalNote(failure: unknown): string {
  if (failure) {
    const reason = failure instanceof Error ? failure.message : String(failure);
    return `⚠️ ${bold("The pictures failed")}, so the words went out on their own.\n\n${escapeHtml(reason.slice(0, 500))}`;
  }
  return `🎬 ${bold("That was a rehearsal.")} Only you got it, and no votes are saved from it. Try the buttons.`;
}

/** 2 January. Counts only: who voted for whom stays private. */
export function yearResultsMessage(
  year: number,
  votes: YearVote[],
  names: ReadonlyMap<string, string>,
): string {
  const lines = [`🗳 ${bold(`You voted. The last word on ${year}`)}`, ""];

  for (const question of [...YEAR_VOTES, YEAR_PREDICTION]) {
    const won = yearWinners(votes, question.key);
    if (!won) continue;

    const winners = won.choiceIds
      .map((id) => names.get(id) ?? "Someone")
      .sort((a, b) => a.localeCompare(b));
    const count = plural(won.votes, "vote") + (winners.length > 1 ? " each" : "");
    const title = question.key === "next" ? `Tipped to win ${year + 1}` : question.title(year);
    const who =
      winners.length > TIE_NAMES_SHOWN
        ? bold(`a ${winners.length}-way tie`)
        : sentenceList(winners.map((name) => bold(name)));
    lines.push(`${question.emoji} ${title}: ${who} (${count})`);
  }

  lines.push(
    "",
    italic(
      `The table starts again for ${year + 1}. Your rating comes with you, for better or worse.`,
    ),
  );
  return lines.join("\n");
}
