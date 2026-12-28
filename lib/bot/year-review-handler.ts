import {
  YEAR_PREDICTION,
  YEAR_VOTES,
  type YearQuestion,
  type YearVote,
} from "@/domain/year-review";
import type { TelegramClient } from "@/lib/telegram/client";
import type { CallbackAction, YearBallot } from "@/lib/telegram/callbacks";
import type { InlineKeyboardMarkup, TelegramUpdate } from "@/lib/telegram/types";
import * as repo from "@/lib/repo/year-review";
import type { YearData } from "@/lib/repo/year-review";
import { sendIllustrated } from "./illustrate";
import type { PictureDeps } from "./pictures";
import { myYearMessage, notPlayedMessage, yearBallot, yearBallotDone } from "./year-review";

/** The buttons under the end-of-year album. Every answer is seen only by its owner. */

export interface YearDeps {
  yearReviewRow(year: number): Promise<{ season_id: string; closed_at: string | null } | null>;
  yearData(seasonId: string, year: number): Promise<YearData>;
  yearVotesFor(year: number): Promise<YearVote[]>;
  castYearVote(params: {
    year: number;
    question: YearQuestion;
    voterId: string;
    choiceId: string;
  }): Promise<void>;
}

export function liveYearDeps(): YearDeps {
  return {
    yearReviewRow: repo.yearReviewRow,
    yearData: repo.yearData,
    yearVotesFor: repo.yearVotesFor,
    castYearVote: repo.castYearVote,
  };
}

export type YearAction = Extract<
  CallbackAction,
  { kind: "yearCard" } | { kind: "yearVote" } | { kind: "yearPick" }
>;

type Query = NonNullable<TelegramUpdate["callback_query"]>;

interface YearContext {
  client: TelegramClient;
  years: YearDeps;
  pictures?: PictureDeps;
}

export async function handleYearAction(
  ctx: YearContext,
  query: Query,
  action: YearAction,
  playerId: string,
): Promise<void> {
  const chat = query.message?.chat;
  const row = chat ? await ctx.years.yearReviewRow(action.year) : null;
  if (!chat || !row) {
    await ctx.client.answerCallbackQuery({ callback_query_id: query.id });
    return;
  }

  if (action.kind !== "yearCard" && row.closed_at) {
    await ctx.client.answerCallbackQuery({
      callback_query_id: query.id,
      text: "Voting has closed. The results are in the group.",
      show_alert: true,
    });
    return;
  }

  const data = await ctx.years.yearData(row.season_id, action.year);

  if (action.kind === "yearCard") {
    await sendMyYear(ctx, query, chat.id, data, playerId);
    return;
  }

  const { table } = data.review;
  const show = async (question: YearQuestion) => {
    const votes = await ctx.years.yearVotesFor(action.year);
    const current = votes.find((v) => v.voterId === playerId && v.question === question);
    return yearBallot({
      year: action.year,
      question,
      table,
      voterId: playerId,
      current: current?.choiceId ?? null,
    });
  };

  if (action.kind === "yearVote") {
    const first = action.ballot === "votes" ? YEAR_VOTES[0]!.key : YEAR_PREDICTION.key;
    const question = await show(first);
    await ctx.client.sendEphemeral(chat.id, query.from.id, question.text, {
      replyMarkup: question.keyboard,
      callbackQueryId: query.id,
    });
    return;
  }

  // The buttons are drawn without the voter's own name, but callback data can be
  // replayed, so the rule is checked where the vote is counted too.
  const { question, playerId: choiceId } = action;
  const allowed =
    choiceId !== null &&
    table.some((row) => row.playerId === choiceId) &&
    (question === "next" || choiceId !== playerId);
  if (allowed) {
    await ctx.years.castYearVote({ year: action.year, question, voterId: playerId, choiceId });
  }
  await ctx.client.answerCallbackQuery({ callback_query_id: query.id });

  const next = YEAR_VOTES[YEAR_VOTES.findIndex((vote) => vote.key === question) + 1];
  if (question !== "next" && next) {
    const following = await show(next.key);
    await rewrite(ctx, query, chat.id, following.text, following.keyboard);
    return;
  }

  const ballot: YearBallot = question === "next" ? "prediction" : "votes";
  const mine = (await ctx.years.yearVotesFor(action.year)).filter((v) => v.voterId === playerId);
  await rewrite(ctx, query, chat.id, yearBallotDone(action.year, ballot, mine, table));
}

/** The same private message moves on to the next question, rather than a new one each. */
async function rewrite(
  ctx: YearContext,
  query: Query,
  chatId: number,
  text: string,
  keyboard?: InlineKeyboardMarkup,
): Promise<void> {
  await ctx.client.editEphemeralMessageText({
    chat_id: chatId,
    receiver_user_id: query.from.id,
    // message_id is 0 on a real private message; only the emulator needs the fallback.
    ephemeral_message_id: query.message!.ephemeral_message_id || query.message!.message_id,
    text,
    parse_mode: "HTML",
    reply_markup: keyboard,
  });
}

async function sendMyYear(
  ctx: YearContext,
  query: Query,
  chatId: number,
  { review, rows }: YearData,
  playerId: string,
): Promise<void> {
  const mine = rows.find((row) => row.playerId === playerId);
  const rank = review.table.find((row) => row.playerId === playerId)?.rank;

  if (!mine || !rank) {
    await ctx.client.sendEphemeral(chatId, query.from.id, notPlayedMessage(review.year), {
      callbackQueryId: query.id,
    });
    return;
  }

  const text = myYearMessage(review, mine);
  if (!ctx.pictures) {
    await ctx.client.sendEphemeral(chatId, query.from.id, text, { callbackQueryId: query.id });
    return;
  }

  // Before the drawing, which takes long enough for the button to look stuck.
  await ctx.client.answerCallbackQuery({ callback_query_id: query.id });
  await sendIllustrated(
    { client: ctx.client, render: ctx.pictures.render },
    { chatId, text, caption: "", receiverUserId: query.from.id },
    ctx.pictures.myYear({
      year: review.year,
      games: review.games,
      players: review.players,
      rank,
      stats: mine,
      awards: review.awards.filter((award) => award.winnerIds.includes(playerId)),
    }),
  );
}
