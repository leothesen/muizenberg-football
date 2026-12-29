import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as postReview } from "./review/route";
import { GET as postResults } from "./results/route";
import { GET as keepalive } from "../keepalive/route";
import { POST as webhook } from "@/app/api/telegram/webhook/route";
import { bookFixture, currentSeason, ensureSeason } from "@/lib/repo/fixtures";
import { TelegramApiError } from "@/lib/telegram/client";
import { EmulatorTransport } from "@/lib/telegram/emulator-transport";
import { rawQuery } from "@/test/db/anchors";
import { resetToSeed } from "@/test/db/reset";

/**
 * The turn of the year, run for real: the album, somebody working through the ballot,
 * the results, and the new season. Only the clock is faked.
 */

const CHAT = -1001234567890;
const DECEMBER = new Date("2026-12-30T08:00:00Z");
const JANUARY = new Date("2027-01-02T08:00:00Z");

beforeEach(async () => {
  await resetToSeed();
  vi.useFakeTimers({ toFake: ["Date"], now: DECEMBER });
  vi.stubEnv("TELEGRAM_EMULATOR_ENABLED", "true");
  vi.stubEnv("TELEGRAM_LEAGUE_CHAT_ID", String(CHAT));
  vi.stubEnv("TELEGRAM_WEBHOOK_SECRET", "");
  // The renderer fetches each emoji from a CDN, and falls back to text without it. A
  // blank one keeps these about the album rather than about the network.
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith("https://cdn.jsdelivr.net/")) return real(input, init);
    const blank = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>';
    return new Response(blank, { headers: { "content-type": "image/svg+xml" } });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

type Call = { id: number; method: string; params: Record<string, unknown> };
type Button = { text: string; callback_data: string };

const run = async (route: (r: Request) => Promise<Response>) =>
  (await (await route(new Request("http://localhost/cron"))).json()) as Record<string, unknown>;

const calls = () =>
  rawQuery<Call>("select id, method, params from telegram_emulator_messages order by id");

const buttonsOf = (call: Call) =>
  (call.params.reply_markup as { inline_keyboard: Button[][] }).inline_keyboard.flat();

const last = async (method: string) => (await calls()).filter((c) => c.method === method).at(-1)!;

interface Person extends Record<string, unknown> {
  id: string;
  telegram_user_id: string;
  first_name: string;
}

const people = () =>
  rawQuery<Person>(
    "select id, telegram_user_id, first_name from players order by telegram_user_id limit 4",
  );

let update = 1000;
async function tap(
  who: Person,
  data: string,
  messageId = 1,
  chat = { id: CHAT, type: "supergroup" },
) {
  update += 1;
  await webhook(
    new Request("http://localhost/webhook", {
      method: "POST",
      body: JSON.stringify({
        update_id: update,
        callback_query: {
          id: String(update),
          from: { id: Number(who.telegram_user_id), is_bot: false, first_name: who.first_name },
          message: { message_id: messageId, date: 0, chat },
          chat_instance: "1",
          data,
        },
      }),
    }),
  );
}

describe("30 December", () => {
  it("posts five pictures as one album, then the buttons", async () => {
    expect(await run(postReview)).toMatchObject({ ok: true, year: 2026 });

    const [album, invite, ...rest] = await calls();
    expect(rest).toHaveLength(0);
    expect(album!.method).toBe("sendMediaGroup");
    const media = album!.params.media as { media: string; caption?: string }[];
    expect(media).toHaveLength(5);
    expect(media[0]!.caption).toContain("That was 2026");
    for (const item of media) {
      expect(album!.params[item.media.replace("attach://", "")]).toMatch(/^data:image\/png/);
    }
    expect(buttonsOf(invite!).map((b) => b.text)).toEqual([
      "🗳 Vote",
      "🃏 My 2026",
      "🔮 Who wins 2027?",
    ]);
  });

  it("does nothing the second time", async () => {
    await run(postReview);
    expect(await run(postReview)).toMatchObject({ skipped: "already posted" });
    expect(await calls()).toHaveLength(2);
  });

  it("says nothing about a year with no results", async () => {
    await rawQuery("update fixture_teams set goals = null");
    expect(await run(postReview)).toMatchObject({ skipped: "no results this year" });
    expect(await calls()).toHaveLength(0);
  });

  it("sends the words when the album is refused, and can be run again when both are", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const real = EmulatorTransport.prototype.call;
    let down = ["sendMediaGroup", "sendMessage"];
    vi.spyOn(EmulatorTransport.prototype, "call").mockImplementation(async function (
      this: EmulatorTransport,
      method: string,
      params: Record<string, unknown>,
    ) {
      if (down.includes(method)) throw new TelegramApiError(method, 502, "Bad Gateway");
      return real.call(this, method, params) as never;
    } as never);

    await expect(run(postReview)).rejects.toThrow("Bad Gateway");

    down = ["sendMediaGroup"];
    expect(await run(postReview)).toMatchObject({ ok: true, year: 2026 });
    expect((await calls()).map((c) => c.method)).toEqual(["sendMessage", "sendMessage"]);
  });
});

describe("the buttons", () => {
  it("walks through the votes privately, one message, and never offers yourself", async () => {
    await run(postReview);
    const [me, , , other] = await people();

    await tap(me!, "o:2026:v");
    const ballot = await last("sendMessage");
    expect(ballot.params.ephemeral_message_parameters).toMatchObject({
      receiver_user_id: Number(me!.telegram_user_id),
    });
    expect(String(ballot.params.text)).toContain("1 of 3");
    expect(buttonsOf(ballot).some((b) => b.callback_data.includes(me!.id))).toBe(false);

    await tap(me!, `g:2026:g:${other!.id}`, ballot.id);
    expect(String((await last("editEphemeralMessageText")).params.text)).toContain("2 of 3");
    await tap(me!, "g:2026:i:-", ballot.id);
    await tap(me!, `g:2026:f:${other!.id}`, ballot.id);
    expect(String((await last("editEphemeralMessageText")).params.text)).toContain(
      "That's you done",
    );

    // Skipping filed nothing.
    const votes = await rawQuery("select question from year_votes order by question");
    expect(votes).toEqual([{ question: "firstPick" }, { question: "goal" }]);
  });

  it("changes an answer rather than adding one, and refuses a vote for yourself", async () => {
    await run(postReview);
    const [me, a, b] = await people();
    await tap(me!, `g:2026:g:${a!.id}`);
    await tap(me!, `g:2026:g:${b!.id}`);
    await tap(me!, `g:2026:g:${me!.id}`);

    expect(await rawQuery("select choice_id from year_votes")).toEqual([{ choice_id: b!.id }]);
  });

  it("lets you back yourself for next year", async () => {
    await run(postReview);
    const [me] = await people();
    await tap(me!, `g:2026:n:${me!.id}`);
    expect(await rawQuery("select choice_id from year_votes")).toEqual([{ choice_id: me!.id }]);
  });

  it("sends My 2026 as a picture only its owner sees", async () => {
    await run(postReview);
    const [me] = await people();
    await tap(me!, "o:2026:c");
    const card = await last("sendPhoto");
    expect(card.params.photo).toMatch(/^data:image\/png/);
    expect(card.params.ephemeral_message_parameters).toMatchObject({
      receiver_user_id: Number(me!.telegram_user_id),
    });
  });
});

describe("/rehearse", () => {
  const dm = (who: Person) => ({ id: Number(who.telegram_user_id), type: "private" });

  async function rehearse(who: Person, chat = dm(who)) {
    update += 1;
    await webhook(
      new Request("http://localhost/webhook", {
        method: "POST",
        body: JSON.stringify({
          update_id: update,
          message: {
            message_id: 5,
            date: 0,
            chat,
            from: { id: Number(who.telegram_user_id), is_bot: false, first_name: who.first_name },
            text: "/rehearse",
          },
        }),
      }),
    );
  }

  it("sends the real thing to one private chat, and leaves the real post to come", async () => {
    const [me] = await people();
    await rehearse(me!);

    const sent = await calls();
    expect(sent.map((c) => c.method)).toEqual(["sendMediaGroup", "sendMessage", "sendMessage"]);
    expect(sent.every((c) => c.params.chat_id === dm(me!).id)).toBe(true);
    expect(sent[2]!.params.text).toContain("That was a rehearsal");
    expect(await rawQuery("select 1 from year_reviews")).toHaveLength(0);

    expect(await run(postReview)).toMatchObject({ ok: true, year: 2026 });
    expect((await last("sendMediaGroup")).params.chat_id).toBe(CHAT);
  });

  it("has buttons that work but file nothing, in ordinary messages", async () => {
    const [me, other] = await people();
    await rehearse(me!);
    await tap(me!, "o:2026:v", 1, dm(me!));
    const ballot = await last("sendMessage");
    expect(ballot.params.text).toContain("1 of 3");
    expect(ballot.params.ephemeral_message_parameters).toBeUndefined();

    for (const q of ["g", "i", "f"]) {
      await tap(me!, `g:2026:${q}:${other!.id}`, ballot.id, dm(me!));
    }
    expect((await last("editMessageText")).params.text).toContain("weren't saved");
    expect(await rawQuery("select 1 from year_votes")).toHaveLength(0);

    await tap(me!, "o:2026:c", 1, dm(me!));
    const card = await last("sendPhoto");
    expect(card.params.photo).toMatch(/^data:image\/png/);
    expect(card.params.ephemeral_message_parameters).toBeUndefined();
  });

  it("says nothing in the group", async () => {
    const [me] = await people();
    await rehearse(me!, { id: CHAT, type: "supergroup" });
    expect(await calls()).toHaveLength(0);
  });

  it("says so when the pictures fail", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const real = EmulatorTransport.prototype.call;
    vi.spyOn(EmulatorTransport.prototype, "call").mockImplementation(async function (
      this: EmulatorTransport,
      method: string,
      params: Record<string, unknown>,
    ) {
      if (method === "sendMediaGroup") throw new TelegramApiError(method, 400, "Bad album");
      return real.call(this, method, params) as never;
    } as never);

    const [me] = await people();
    await rehearse(me!);
    const text = String((await last("sendMessage")).params.text);
    expect(text).toContain("The pictures failed");
    expect(text).toContain("Bad album");
  });
});

describe("2 January", () => {
  it("announces the winners once, and shuts the vote", async () => {
    await run(postReview);
    const [me, a, b] = await people();
    await tap(me!, `g:2026:g:${b!.id}`);
    await tap(a!, `g:2026:g:${b!.id}`);
    await tap(a!, `g:2026:n:${a!.id}`);

    vi.setSystemTime(JANUARY);
    await run(postResults);
    const text = String((await last("sendMessage")).params.text);
    expect(text).toMatch(/Goal of the year: .*\(2 votes\)/);
    expect(text).toMatch(/Tipped to win 2027: .*\(1 vote\)/);
    expect(text).not.toContain("Most improved");

    expect(await run(postResults)).toMatchObject({ skipped: "no vote to close" });
    await tap(b!, `g:2026:g:${a!.id}`);
    expect((await last("answerCallbackQuery")).params.text).toContain("Voting has closed");
    expect(await rawQuery("select 1 from year_votes")).toHaveLength(3);
  });

  it("does not close the vote while it is still December", async () => {
    await run(postReview);
    expect(await run(postResults)).toMatchObject({ skipped: "no vote to close" });
  });
});

describe("the new season", () => {
  it("opens on New Year's Day, with ratings kept and January's games moved into it", async () => {
    const before = await currentSeason();
    const ratings = await rawQuery("select id, rating from players order by id");
    const { fixture } = await bookFixture(new Date("2027-01-06T15:30:00Z"), DECEMBER);
    expect(fixture.season_id).toBe(before!.id);

    vi.setSystemTime(new Date("2027-01-01T05:00:00Z"));
    expect(await run(keepalive)).toMatchObject({ season: "2027" });

    const after = await currentSeason();
    expect(after).toMatchObject({ name: "2027", started_on: "2027-01-01" });
    expect(
      await rawQuery("select ended_on::text from seasons where id = $1", [before!.id]),
    ).toEqual([{ ended_on: "2026-12-31" }]);
    const moved = await rawQuery("select id from fixtures where season_id = $1", [after!.id]);
    expect(moved).toEqual([{ id: fixture.id }]);
    expect(await rawQuery("select id, rating from players order by id")).toEqual(ratings);

    expect((await ensureSeason(JANUARY)).id).toBe(after!.id);
  });

  it("still shows last year when My 2026 is tapped in January", async () => {
    await run(postReview);
    vi.setSystemTime(JANUARY);
    await run(keepalive);
    const [me] = await people();
    await tap(me!, "o:2026:c");
    expect((await last("sendPhoto")).params.photo).toMatch(/^data:image\/png/);
  });

  it("remembers who called it, a year later", async () => {
    await run(postReview);
    const [me] = await people();
    const [top] = await rawQuery<{ player_id: string; season_id: string }>(
      "select player_id, season_id from v_season_table order by rating desc, appearances desc, display_name limit 1",
    );
    await tap(me!, `g:2026:n:${top!.player_id}`);

    // The same games again, a year on, is the shortest way to a 2027 with a winner.
    vi.setSystemTime(new Date("2027-12-30T08:00:00Z"));
    await rawQuery("update seasons set started_on = '2027-01-01'");
    await run(postReview);
    expect(String((await last("sendMessage")).params.text)).toContain("got it right");
  });
});
