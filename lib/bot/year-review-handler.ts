import {
  leagueYear,
  YEAR_PREDICTION,
  YEAR_VOTES,
  type YearQuestion,
  type YearVote,
} from "@/domain/year-review";
import type { TelegramClient } from "@/lib/telegram/client";
import type { CallbackAction, YearBallot } from "@/lib/telegram/callbacks";
import type { InlineKeyboardMarkup, TelegramUpdate } from "@/lib/telegram/types";
import { currentSeason } from "@/lib/repo/fixtures";
import * as repo from "@/lib/repo/year-review";
import type { YearData } from "@/lib/repo/year-review";
import { sendIllustrated } from "./illustrate";
import type { PictureDeps } from "./pictures";
import {
  myYearMessage,
  notPlayedMessage,
  rehearsalNote,
  yearBallot,
  yearBallotDone,
  yearInviteKeyboard,
  yearInviteMessage,
} from "./year-review";
import { sendYearAlbum } from "./year-review-post";

/**
 * The buttons under the end-of-year album. Every answer is seen only by its owner.
 *
 * Also /rehearse, which sends the album to one private chat ahead of the day. Its
 * buttons work too, but nothing is filed: there is no review yet for a vote to be in.
 */

export interface YearDeps {
  yearReviewRow(year: number): Promise<{ season_id: string; closed_at: string | null } | null>;
  currentSeason(): Promise<{ id: string } | null>;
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
    currentSeason,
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
type Chat = NonNullable<Query["message"]>["chat"];

interface YearContext {
  client: TelegramClient;
  years: YearDeps;
  pictures?: PictureDeps;
}

/** Everything 30 December will send, to one private chat, saying so if a picture fails. */
export async function rehearseYear(
  ctx: YearContext & { pictures: PictureDeps },
  chatId: number,
  now: Date,
): Promise<void> {
  const year = leagueYear(now);
  const season = await ctx.years.currentSeason();
  const data = season ? await ctx.years.yearData(season.id, year) : null;
  const say = (text: string) =>
    ctx.client.sendMessage({ chat_id: chatId, text, parse_mode: "HTML" });

  if (!data || data.review.games === data.review.unscored) {
    await say(`No game in ${year} has an agreed score yet, so there's nothing to rehearse.`);
    return;
  }

  const failure = await sendYearAlbum(
    { client: ctx.client, render: ctx.pictures.render },
    chatId,
    data.review,
  );
  await ctx.client.sendMessage({
    chat_id: chatId,
    text: yearInviteMessage(year, null),
    parse_mode: "HTML",
    reply_markup: yearInviteKeyboard(year),
  });
  await say(rehearsalNote(failure));
}

export async function handleYearAction(
  ctx: YearContext,
  query: Query,
  action: YearAction,
  playerId: string,
): Promise<void> {
  const chat = query.message?.chat;
  const row = chat ? await ctx.years.yearReviewRow(action.year) : null;
  // Before the day, only a rehearsal can have buttons, and only in a private chat.
  const rehearsing = !row && chat?.type === "private";
  const seasonId = row?.season_id ?? (rehearsing ? (await ctx.years.currentSeason())?.id : null);
  if (!chat || !seasonId) {
    await ctx.client.answerCallbackQuery({ callback_query_id: query.id });
    return;
  }

  if (action.kind !== "yearCard" && row?.closed_at) {
    await ctx.client.answerCallbackQuery({
      callback_query_id: query.id,
      text: "Voting has closed. The results are in the group.",
      show_alert: true,
    });
    return;
  }

  const data = await ctx.years.yearData(seasonId, action.year);

  if (action.kind === "yearCard") {
    await sendMyYear(ctx, query, chat, data, playerId);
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
    await reply(ctx, query, chat, question.text, question.keyboard);
    return;
  }

  // The buttons are drawn without the voter's own name, but callback data can be
  // replayed, so the rule is checked where the vote is counted too.
  const { question, playerId: choiceId } = action;
  const allowed =
    choiceId !== null &&
    table.some((row) => row.playerId === choiceId) &&
    (question === "next" || choiceId !== playerId);
  if (allowed && !rehearsing) {
    await ctx.years.castYearVote({ year: action.year, question, voterId: playerId, choiceId });
  }
  await ctx.client.answerCallbackQuery({ callback_query_id: query.id });

  const next = YEAR_VOTES[YEAR_VOTES.findIndex((vote) => vote.key === question) + 1];
  if (question !== "next" && next) {
    const following = await show(next.key);
    await rewrite(ctx, query, chat, following.text, following.keyboard);
    return;
  }

  const ballot: YearBallot = question === "next" ? "prediction" : "votes";
  const mine = (await ctx.years.yearVotesFor(action.year)).filter((v) => v.voterId === playerId);
  const done = rehearsing
    ? "That's the last question. This was a rehearsal, so your answers weren't saved."
    : yearBallotDone(action.year, ballot, mine, table);
  await rewrite(ctx, query, chat, done);
}

/** Only the person who tapped sees this. A private chat already guarantees that. */
async function reply(
  ctx: YearContext,
  query: Query,
  chat: Chat,
  text: string,
  keyboard?: InlineKeyboardMarkup,
): Promise<void> {
  if (chat.type === "private") {
    await ctx.client.answerCallbackQuery({ callback_query_id: query.id });
    await ctx.client.sendMessage({
      chat_id: chat.id,
      text,
      parse_mode: "HTML",
      reply_markup: keyboard,
    });
    return;
  }

  await ctx.client.sendEphemeral(chat.id, query.from.id, text, {
    replyMarkup: keyboard,
    callbackQueryId: query.id,
  });
}

/** The same private message moves on to the next question, rather than a new one each. */
async function rewrite(
  ctx: YearContext,
  query: Query,
  chat: Chat,
  text: string,
  keyboard?: InlineKeyboardMarkup,
): Promise<void> {
  if (chat.type === "private") {
    await ctx.client.editMessageText({
      chat_id: chat.id,
      message_id: query.message!.message_id,
      text,
      parse_mode: "HTML",
      reply_markup: keyboard,
    });
    return;
  }

  await ctx.client.editEphemeralMessageText({
    chat_id: chat.id,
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
  chat: Chat,
  { review, rows }: YearData,
  playerId: string,
): Promise<void> {
  const mine = rows.find((row) => row.playerId === playerId);
  const rank = review.table.find((row) => row.playerId === playerId)?.rank;

  if (!mine || !rank) {
    await reply(ctx, query, chat, notPlayedMessage(review.year));
    return;
  }

  const text = myYearMessage(review, mine);
  if (!ctx.pictures) {
    await reply(ctx, query, chat, text);
    return;
  }

  // Before the drawing, which takes long enough for the button to look stuck.
  await ctx.client.answerCallbackQuery({ callback_query_id: query.id });
  await sendIllustrated(
    { client: ctx.client, render: ctx.pictures.render },
    {
      chatId: chat.id,
      text,
      caption: "",
      receiverUserId: chat.type === "private" ? undefined : query.from.id,
    },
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
