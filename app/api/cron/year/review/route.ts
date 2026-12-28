import { NextResponse } from "next/server";
import { leagueYear } from "@/domain/year-review";
import { yearCaption, yearInviteKeyboard, yearInviteMessage } from "@/lib/bot/year-review";
import { cronRequestIsAuthorised } from "@/lib/cron-auth";
import { leagueChatId } from "@/lib/env";
import { renderPng } from "@/lib/og/render";
import { YEAR_IMAGE_SIZE, yearReviewImages } from "@/lib/og/year-review-image";
import { currentSeason } from "@/lib/repo/fixtures";
import { playerNames } from "@/lib/repo/stats";
import {
  claimYearReview,
  releaseYearReview,
  rememberYearMessage,
  yearData,
  yearReviewRow,
  yearVotesFor,
} from "@/lib/repo/year-review";
import { telegramClient } from "@/lib/telegram/factory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Longer than a run can take, so a second one cannot mistake the first for a failure. */
const UNFINISHED_AFTER_MS = 10 * 60 * 1000;

/**
 * 30 December: the year as an album, and a message under it with things to tap.
 *
 * Two messages because Telegram does not allow buttons on an album. A game played the
 * night before is settled at 11:00, an hour after this, so it misses the album.
 */
export async function GET(request: Request): Promise<Response> {
  if (!cronRequestIsAuthorised(request)) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }

  const chatId = leagueChatId();
  if (!chatId) {
    return NextResponse.json(
      { ok: false, error: "TELEGRAM_LEAGUE_CHAT_ID is not set" },
      { status: 500 },
    );
  }

  const now = new Date();
  const year = leagueYear(now);
  const season = await currentSeason();
  const data = season ? await yearData(season.id, year) : null;

  // Same rule as the Sunday table: no agreed score all year is nothing to stand on.
  if (!season || !data || data.review.games === data.review.unscored) {
    return NextResponse.json({ ok: true, skipped: "no results this year" });
  }
  const { review } = data;

  const client = telegramClient();
  const claimed = await claimYearReview({ year, seasonId: season.id, chatId });

  if (claimed) {
    const caption = yearCaption(review);
    try {
      await postAlbum();
    } catch (error) {
      await releaseYearReview(year);
      throw error;
    }

    async function postAlbum() {
      try {
        const photos: Uint8Array[] = [];
        for (const element of yearReviewImages(review)) {
          photos.push(await renderPng(element, YEAR_IMAGE_SIZE));
        }
        await client.sendMediaGroup({ chat_id: chatId!, photos, caption });
      } catch (error) {
        // The words still go out if the pictures cannot.
        console.error("[year review] album failed, sending text", error);
        await client.sendMessage({ chat_id: chatId!, text: caption, parse_mode: "HTML" });
      }
    }
  } else {
    // Already posted. The only thing worth coming back for is a run that got the
    // album out and then failed before the buttons.
    const row = await yearReviewRow(year);
    const age = row ? now.getTime() - new Date(row.created_at).getTime() : 0;
    if (!row || row.message_id !== null || age < UNFINISHED_AFTER_MS) {
      return NextResponse.json({ ok: true, skipped: "already posted", year });
    }
  }

  const sent = await client.sendMessage({
    chat_id: chatId,
    text: yearInviteMessage(year, await lastPrediction()),
    parse_mode: "HTML",
    reply_markup: yearInviteKeyboard(year),
  });
  await rememberYearMessage(year, sent.message_id);

  return NextResponse.json({ ok: true, year, messageId: sent.message_id });

  /** Who called this year's winner, back when it was next year. */
  async function lastPrediction() {
    const champion = review.table[0];
    const calls = (await yearVotesFor(year - 1)).filter((vote) => vote.question === "next");
    if (!champion || calls.length === 0) return null;

    const names = await playerNames();
    return {
      asked: calls.length,
      champion: champion.displayName,
      correct: calls
        .filter((vote) => vote.choiceId === champion.playerId)
        .map((vote) => names.get(vote.voterId)?.displayName ?? "Someone"),
    };
  }
}
