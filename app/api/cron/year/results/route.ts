import { NextResponse } from "next/server";
import { ballotNames, leagueYear } from "@/domain/year-review";
import { yearResultsMessage } from "@/lib/bot/year-review";
import { cronRequestIsAuthorised } from "@/lib/cron-auth";
import { closeYearVote, reopenYearVote, yearData, yearVotesFor } from "@/lib/repo/year-review";
import { telegramClient } from "@/lib/telegram/factory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 2 January: shut the vote under the end-of-year album and say who won. */
export async function GET(request: Request): Promise<Response> {
  if (!cronRequestIsAuthorised(request)) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }

  // Closed before counting, so nobody can vote between the count and the announcement.
  const review = await closeYearVote(leagueYear(new Date()));
  if (!review) return NextResponse.json({ ok: true, skipped: "no vote to close" });

  const votes = await yearVotesFor(review.year);
  if (votes.length === 0) {
    return NextResponse.json({ ok: true, skipped: "nobody voted", year: review.year });
  }

  try {
    const { review: year } = await yearData(review.season_id, review.year);
    const sent = await telegramClient().sendMessage({
      chat_id: review.chat_id,
      text: yearResultsMessage(review.year, votes, ballotNames(year.table)),
      parse_mode: "HTML",
    });
    return NextResponse.json({ ok: true, year: review.year, messageId: sent.message_id });
  } catch (error) {
    await reopenYearVote(review.year);
    throw error;
  }
}
