import { promotionsAfterDropout, splitSquad, squadHealth } from "@/domain/squad";
import { placeLateJoiner, type PickedTeams, type TeamSheet } from "@/domain/teams";
import type { Commitment, PlayerLike, Side, SquadShape } from "@/domain/types";
import { lateJoinMessage, teamSheetMessage } from "./team-sheet";
import type { StoredTeam } from "@/lib/repo/teams";
import { escapeHtml } from "./format";
import type { TelegramClient } from "@/lib/telegram/client";
import { decodeCallback } from "@/lib/telegram/callbacks";
import {
  PRESENT_STATUSES,
  type InlineKeyboardMarkup,
  type TelegramChatMemberUpdated,
  type TelegramMessage,
  type TelegramUpdate,
  type TelegramUser,
} from "@/lib/telegram/types";
import { allLeaderboards, ratingTable } from "@/domain/leaderboards";
import { hallOfFame, longestStreak } from "@/domain/records";
import { buildInlineAnswer } from "./inline";
import {
  abandonedMessage,
  ballAcknowledgement,
  ballButton,
  calendarButton,
  lastBallGoneMessage,
  doubtMessage,
  bringMessage,
  gameCalledMessage,
  gameHelpMessage,
  rsvpAcknowledgement,
  rsvpKeyboard,
  shareButton,
  squadMessage,
  teamSheetKeyboard,
  venueButton,
  venueChangedMessage,
  venueMessage,
  type FixtureLike,
} from "./messages";
import { identityChangedMessage, identityMessage } from "./identity";
import { parseDisplayName, parseEmoji } from "@/domain/identity";
import { formatFor, hasCollapsed } from "@/domain/formats";
import { parseWhen } from "@/domain/when";
import { describeKickoff, hasKickedOff } from "@/domain/schedule";
import { parseVenue, resolveShortMapsLink, venueOfFixture } from "@/domain/venues";
import { nightByKey, resolveNights, weekStart } from "@/domain/nights";
import { kickoffTimeByKey, readTimeVote } from "@/domain/kickoff-times";
import {
  nightPollKeyboard,
  nightPollMessage,
  nightVoteAcknowledgement,
  nightVoteRefusal,
  timeVoteAcknowledgement,
  timeVoteTooDark,
} from "./night-poll";
import type { FantasyDeps } from "./fantasy-services";
import { handleYearAction, rehearseYear, type YearDeps } from "./year-review-handler";
import { captionFor, sendIllustrated, type Illustration } from "./illustrate";
import type { PictureDeps } from "./pictures";
import {
  leaderboardMessage,
  playerCardCaption,
  playerCardMessage,
  recordsMessage,
  tableCaption,
  tableMessage,
  teamSheetCaption,
} from "./results";
import {
  handleReportAction,
  startQuestionnaire,
  TOO_LATE_TO_REPORT,
  type ReportDeps,
} from "./report-handler";
import { welcomeBackMessage, welcomeCaption, welcomeKeyboard, welcomeMessage } from "./onboarding";
import type { BotServices } from "./services";
import { shapeOf } from "@/lib/repo/rsvps";
import type { FixtureRow, FixtureRsvpView } from "@/lib/repo/mappers";
import { toCommitments } from "@/lib/repo/mappers";

export interface BotContext {
  client: TelegramClient;
  services: BotServices;
  now: Date;
  botUsername?: string;
  miniAppUrl?: string;
  /** Absent in tests that do not exercise the post-match questionnaire. */
  reports?: ReportDeps;
  /** Absent in tests that do not exercise the league commands. */
  fantasy?: FantasyDeps;
  /** Absent when the bot should answer in text only. */
  pictures?: PictureDeps;
  /** Absent in tests that do not exercise Monday's which-night poll. */
  nights?: NightDeps;
  /** The group the league is organised in, for commands sent privately. */
  leagueChatId?: number;
  /** Absent in tests that do not exercise the invite link. */
  invites?: InviteDeps;
  /** Absent in tests that do not exercise the end-of-year review. */
  years?: YearDeps;
  /** Absent in tests that do not exercise somebody calling an ad hoc game. */
  fixtures?: FixtureDeps;
}

/**
 * Reading and writing votes on which night to play.
 *
 * Its own seam rather than more BotServices, because the night poll is the one part
 * of the bot that has nothing to do with a fixture: it runs before any fixture for
 * that week exists, and it is what decides when one will.
 */
export interface NightDeps {
  toggleNightVote(params: {
    weekStart: string;
    playerId: string;
    night: string;
  }): Promise<{ voted: boolean }>;
  votesForWeek(weekStart: string): Promise<{ night: string }[]>;
  /** The kickoff-time half of the same poll. Same toggle, same week. */
  toggleTimeVote(params: {
    weekStart: string;
    playerId: string;
    time: string;
  }): Promise<{ voted: boolean }>;
  timeVotesForWeek(weekStart: string): Promise<{ time: string }[]>;
  /**
   * This week's poll: the group message it lives in, and whether the booking has run.
   * Null until Monday's poll goes up.
   */
  nightPoll(weekStart: string): Promise<{
    chat_id: number | null;
    message_id: number | null;
    resolved_at: string | null;
  } | null>;
}

/**
 * Putting a fixture on the books from a chat message.
 *
 * Separate from BotServices because it is the only place the bot creates a fixture
 * rather than reading one a cron made, and creating one needs a season — a concern
 * nothing else in the router has.
 */
export interface FixtureDeps {
  bookFixture(kickoffAt: Date, now: Date): Promise<{ fixture: FixtureRow; created: boolean }>;
  attachRsvpMessage(fixtureId: string, chatId: number, messageId: number): Promise<void>;
}

/** Remembering the group's invite link, so a new one is not minted per request. */
export interface InviteDeps {
  cachedInviteLink(chatId: number): Promise<string | null>;
  rememberInviteLink(chatId: number, link: string): Promise<void>;
}

/** Names the update type, for the de-duplication log and for routing. */
export function updateKind(update: TelegramUpdate): string {
  if (update.callback_query) return "callback_query";
  if (update.inline_query) return "inline_query";
  if (update.chat_member) return "chat_member";
  if (update.my_chat_member) return "my_chat_member";
  if (update.edited_message) return "edited_message";
  if (update.message) return "message";
  return "unknown";
}

/**
 * The single entry point for everything Telegram sends.
 *
 * Two rules hold throughout: an update is processed at most once, and a handler that
 * throws must not take the webhook down with it. Telegram retries any non-2xx
 * response, so an unhandled error would become an infinite redelivery loop.
 */
export async function handleUpdate(ctx: BotContext, update: TelegramUpdate): Promise<void> {
  const kind = updateKind(update);

  const claimed = await ctx.services.claimUpdate(update.update_id, kind);
  if (!claimed) return;

  if (update.callback_query) {
    await handleCallbackQuery(ctx, update.callback_query);
    return;
  }

  if (update.inline_query) {
    await handleInlineQuery(ctx, update.inline_query);
    return;
  }

  if (update.chat_member) {
    await handleMembershipChange(ctx, update.chat_member);
    return;
  }

  if (update.message) {
    await handleMessage(ctx, update.message);
  }
}

async function handleMessage(ctx: BotContext, message: TelegramMessage): Promise<void> {
  // Somebody was added to the group, or joined by link.
  if (message.new_chat_members?.length) {
    for (const member of message.new_chat_members) {
      if (member.is_bot) continue;
      await greetNewMember(ctx, message.chat.id, member);
    }
    return;
  }

  if (message.left_chat_member && !message.left_chat_member.is_bot) {
    await ctx.services.deactivatePlayer(message.left_chat_member.id);
    return;
  }

  // Any private message is also the moment we learn their private chat id, which is
  // what makes post-match questions possible later.
  if (message.chat.type === "private" && message.from) {
    await ctx.services.ensurePlayer(message.from, { privateChatId: message.chat.id });
  }

  const text = message.text?.trim();
  if (!text?.startsWith("/")) return;

  await handleCommand(ctx, message, text);
}

/**
 * `chat_member` only arrives if it was named in setWebhook(allowed_updates); it is
 * not sent by default. It is the more reliable signal than the service message,
 * because it also fires when somebody joins via an invite link.
 */
async function handleMembershipChange(
  ctx: BotContext,
  change: TelegramChatMemberUpdated,
): Promise<void> {
  const wasPresent = PRESENT_STATUSES.has(change.old_chat_member.status);
  const isPresent = PRESENT_STATUSES.has(change.new_chat_member.status);
  const user = change.new_chat_member.user;

  if (user.is_bot) return;

  if (!wasPresent && isPresent) {
    await greetNewMember(ctx, change.chat.id, user);
    return;
  }

  if (wasPresent && !isPresent) {
    await ctx.services.deactivatePlayer(user.id);
  }
}

async function greetNewMember(ctx: BotContext, chatId: number, user: TelegramUser): Promise<void> {
  const { isNew } = await ctx.services.ensurePlayer(user);

  if (!isNew) {
    await ctx.client.sendEphemeral(chatId, user.id, welcomeBackMessage(user.first_name));
    return;
  }

  // upcomingFixture, not openFixture: somebody joining on match-day afternoon should
  // be told there is a game tonight, even though its teams are already picked.
  // openFixture stops at `open` and would have greeted them with nothing to answer.
  const fixture = await ctx.services.upcomingFixture(ctx.now);
  const nightPollRows = await openNightPollRows(ctx);

  // Illustrated, because "you are in the league" raises the obvious question of what
  // that involves, and three panels answer it faster than the paragraph underneath
  // them. Ephemeral still: the picture appears in the group but only to the newcomer,
  // so nobody who joined last year sees the explainer again.
  await sendPicture(
    ctx,
    {
      chatId,
      text: welcomeMessage({
        firstName: user.first_name,
        nextKickoffAt: fixture ? new Date(fixture.kickoff_at) : null,
        now: ctx.now,
        nightPollOpen: Boolean(nightPollRows),
      }),
      caption: welcomeCaption(user.first_name, { nightPollOpen: Boolean(nightPollRows) }),
      receiverUserId: user.id,
      replyMarkup: welcomeKeyboard({
        miniAppUrl: ctx.miniAppUrl,
        // Carried here because a newcomer cannot rely on seeing the pinned poll.
        openFixtureId: fixture?.id,
        nightPollRows,
      }),
    },
    ctx.pictures ? ctx.pictures.welcome() : null,
  );
}

/**
 * This week's night-poll buttons, while the vote is still open — for a welcome.
 *
 * Somebody joining between Sunday's poll and Monday's booking arrives with no game on
 * the books, so the RSVP row the welcome carries had nothing in it, and the poll that
 * was deciding their week sat somewhere above them in a chat they may not be able to
 * scroll back through. Undefined whenever there is nothing to vote on.
 */
async function openNightPollRows(
  ctx: BotContext,
): Promise<InlineKeyboardMarkup["inline_keyboard"] | undefined> {
  if (!ctx.nights) return undefined;

  const week = weekStart(ctx.now);
  const poll = await ctx.nights.nightPoll(week);
  if (!poll?.message_id || poll.resolved_at) return undefined;

  return (await weekPoll(ctx, ctx.nights, week)).keyboard.inline_keyboard;
}

/**
 * This week's poll as it should currently read: nights, then times.
 *
 * One place, because three things draw it — a night tap, a time tap, and a newcomer's
 * welcome — and a night tap can change which times are on offer, since that depends
 * on sunset on the winning night.
 */
async function weekPoll(ctx: BotContext, nights: NightDeps, week: string) {
  const outcome = resolveNights(await nights.votesForWeek(week));
  const time = readTimeVote(outcome.weeknight, await nights.timeVotesForWeek(week), ctx.now);

  return {
    outcome,
    time,
    text: nightPollMessage(outcome, time),
    keyboard: nightPollKeyboard(outcome.tally, time.outcome.tally),
  };
}

async function handleCommand(
  ctx: BotContext,
  message: TelegramMessage,
  text: string,
): Promise<void> {
  // "/next@LeagueBot extra" -> "next"
  const command = text.split(/\s+/)[0]!.slice(1).split("@")[0]!.toLowerCase();

  if (message.from) {
    await ctx.services.ensurePlayer(
      message.from,
      message.chat.type === "private" ? { privateChatId: message.chat.id } : {},
    );
  }

  switch (command) {
    case "start":
    case "help":
      await ctx.client.sendMessage({
        chat_id: message.chat.id,
        text: helpText(),
        parse_mode: "HTML",
      });
      return;

    case "next":
      await sendNextFixture(ctx, message.chat.id);
      return;

    case "table":
      await sendTable(ctx, {
        chatId: message.chat.id,
        userId: senderOf(message).id,
        privately: message.chat.type === "private",
      });
      return;

    case "leaders":
    case "boards":
      await sendLeaderboards(ctx, message.chat.id);
      return;

    case "records":
      await sendRecords(ctx, message.chat.id);
      return;

    case "me":
    case "card":
      await sendPlayerCard(ctx, {
        chatId: message.chat.id,
        user: senderOf(message),
        privately: message.chat.type === "private",
      });
      return;

    case "where":
      await handleWhere(ctx, message, text);
      return;

    case "off":
    case "rain":
      await handleOff(ctx, message, text);
      return;

    case "game":
    case "kickabout":
      await handleGame(ctx, message, text);
      return;

    case "bring":
    case "invite":
      await handleBring(ctx, message);
      return;

    case "name":
    case "emoji":
      await handleIdentity(ctx, message, command, text);
      return;

    // Left out of /help on purpose: it gives the end-of-year album away. In the group it
    // falls through to silence, like any other command that is not ours.
    case "rehearse":
      if (message.chat.type === "private" && ctx.years && ctx.pictures) {
        await rehearseYear(
          { client: ctx.client, years: ctx.years, pictures: ctx.pictures },
          message.chat.id,
          ctx.now,
        );
      }
      return;

    default:
      // In a group, an unknown command is almost always meant for a different bot,
      // so saying anything would be noise. In a private chat it is meant for us, and
      // silence looks broken.
      if (message.chat.type === "private") {
        await ctx.client.sendMessage({
          chat_id: message.chat.id,
          text: `I don't know <b>/${escapeHtml(command)}</b>. Here's what I do know:\n\n${helpText()}`,
          parse_mode: "HTML",
        });
      }
      return;
  }
}

/**
 * Inline mode, which works in chats the bot has never been added to.
 *
 * Telegram expects an answer to every inline query and shows a spinner until it gets
 * one, so a query that cannot be answered is still answered — with nothing — rather
 * than dropped.
 */
async function handleInlineQuery(
  ctx: BotContext,
  query: NonNullable<TelegramUpdate["inline_query"]>,
): Promise<void> {
  if (!ctx.fantasy) {
    await ctx.client.answerInlineQuery({ inline_query_id: query.id, results: [] });
    return;
  }

  const season = await ctx.fantasy.currentSeason();
  const [seasonRows, careerRows, fixtureRows, streaks] = await Promise.all([
    season ? ctx.fantasy.seasonTable(season.id) : Promise.resolve([]),
    ctx.fantasy.careerTable(),
    ctx.fantasy.fixtureStatRows(),
    ctx.fantasy.streakInputs(),
  ]);

  await ctx.client.answerInlineQuery(
    buildInlineAnswer(query, {
      seasonName: season?.name ?? "The table",
      seasonRows,
      careerRows,
      fixtureRows,
      streaks,
      miniAppUrl: ctx.miniAppUrl,
    }),
  );
}

/** Shared bail-out: the league commands are all useless without the fantasy reads. */
async function requireFantasy(ctx: BotContext, chatId: number): Promise<FantasyDeps | null> {
  if (ctx.fantasy) return ctx.fantasy;
  await ctx.client.sendMessage({ chat_id: chatId, text: "Not wired up yet." });
  return null;
}

/**
 * Sends a picture when the bot can draw one and the message when it cannot, so a
 * failed render is a plainer answer rather than no answer.
 */
async function sendPicture(
  ctx: BotContext,
  message: {
    chatId: number;
    text: string;
    caption: string;
    receiverUserId?: number;
    replyMarkup?: InlineKeyboardMarkup;
  },
  illustration: Illustration | null,
): Promise<void> {
  if (ctx.pictures && illustration) {
    await sendIllustrated(
      { client: ctx.client, render: ctx.pictures.render },
      message,
      illustration,
    );
    return;
  }

  if (message.receiverUserId !== undefined) {
    await ctx.client.sendEphemeral(message.chatId, message.receiverUserId, message.text, {
      replyMarkup: message.replyMarkup,
    });
    return;
  }

  await ctx.client.sendMessage({
    chat_id: message.chatId,
    text: message.text,
    parse_mode: "HTML",
    reply_markup: message.replyMarkup,
  });
}

/**
 * The table, to whoever asked for it.
 *
 * Asked for, so answered privately in a group — the same rule `/me` already follows.
 * This used to post to everybody, on the reasoning that the table is the one answer
 * that belongs to the whole league. It does; it just does not belong to it eighteen
 * times a week at whatever moment somebody is curious. The button sits under the
 * squad list and under the welcome, so in practice it fired most often on the day a
 * newcomer joined, which is the day the table has least to say. The group gets it
 * once, on Sunday morning, from its own cron — and anybody who wants it in between
 * still gets it instantly, without making that everyone's business.
 *
 * `Share the table` is still on it, which is the honest way to put it in front of
 * everybody: somebody decided it was worth showing.
 */
async function sendTable(
  ctx: BotContext,
  where: { chatId: number; userId: number; privately: boolean },
): Promise<void> {
  const fantasy = await requireFantasy(ctx, where.chatId);
  if (!fantasy) return;

  const season = await fantasy.currentSeason();
  const rows = season ? await fantasy.seasonTable(season.id) : [];
  const table = ratingTable(rows);
  const seasonName = season?.name ?? "The table";

  await sendPicture(
    ctx,
    {
      chatId: where.chatId,
      text: tableMessage(table, seasonName),
      caption: tableCaption(table, seasonName),
      // In a private chat there is nobody to hide it from, and ephemeral parameters
      // are only meaningful in a group.
      receiverUserId: where.privately ? undefined : where.userId,
      // The one message people want to show somebody who is not in the group.
      replyMarkup: { inline_keyboard: [[shareButton()]] },
    },
    (await ctx.pictures?.leaderboard()) ?? null,
  );
}

async function sendLeaderboards(ctx: BotContext, chatId: number): Promise<void> {
  const fantasy = await requireFantasy(ctx, chatId);
  if (!fantasy) return;

  const season = await fantasy.currentSeason();
  const rows = season ? await fantasy.seasonTable(season.id) : [];

  await ctx.client.sendMessage({
    chat_id: chatId,
    text: leaderboardMessage(allLeaderboards(rows, 3)),
    parse_mode: "HTML",
  });
}

async function sendRecords(ctx: BotContext, chatId: number): Promise<void> {
  const fantasy = await requireFantasy(ctx, chatId);
  if (!fantasy) return;

  const [fixtureRows, careerRows, streaks] = await Promise.all([
    fantasy.fixtureStatRows(),
    fantasy.careerTable(),
    fantasy.streakInputs(),
  ]);

  await ctx.client.sendMessage({
    chat_id: chatId,
    text: recordsMessage(
      hallOfFame(fixtureRows, careerRows),
      longestStreak(streaks.fixtureIdsOldestFirst, streaks.byPlayer),
    ),
    parse_mode: "HTML",
  });
}

/**
 * A card is about one person, so in the group it goes out ephemerally: everybody can
 * ask for their own without turning the chat into a wall of stat blocks.
 */
async function sendPlayerCard(
  ctx: BotContext,
  where: { chatId: number; user: TelegramUser; privately: boolean },
): Promise<void> {
  const fantasy = await requireFantasy(ctx, where.chatId);
  if (!fantasy) return;

  const { player } = await ctx.services.ensurePlayer(where.user);
  const identity = {
    id: player.id,
    displayName: player.display_name,
    emoji: player.emoji,
    rating: Number(player.rating),
  };

  const card = await fantasy.playerCard(identity);

  await sendPicture(
    ctx,
    {
      chatId: where.chatId,
      text: playerCardMessage(card),
      caption: playerCardCaption(card),
      // In a private chat there is nobody to hide it from, and ephemeral parameters
      // are only meaningful in a group.
      receiverUserId: where.privately ? undefined : where.user.id,
    },
    (await ctx.pictures?.playerCard(identity)) ?? null,
  );
}

async function sendNextFixture(ctx: BotContext, chatId: number): Promise<void> {
  const fixture = await ctx.services.openFixture(ctx.now);

  if (!fixture) {
    await ctx.client.sendMessage({
      chat_id: chatId,
      text: "No game on the books yet. I'll shout when there is one.",
    });
    return;
  }

  const rsvps = await ctx.services.listRsvps(fixture.id);
  await ctx.client.sendMessage({
    chat_id: chatId,
    text: squadMessage(toFixtureLike(fixture), breakdownFrom(rsvps), ctx.now),
    parse_mode: "HTML",
    reply_markup: keyboardFor(fixture, rsvps),
  });
}

/**
 * "/where" reads the venue back; "/where <anything>" moves the game.
 *
 * Anybody can move it. That is the point rather than an oversight: the person who
 * knows the pitch is double-booked is a player with a phone, and making them find an
 * administrator first is how a game ends up at the wrong ground. The last word wins,
 * and the change is announced to the group so a mistake is visible immediately —
 * which is a better safeguard than a permission check nobody can exercise at 17:00.
 */
async function handleWhere(ctx: BotContext, message: TelegramMessage, text: string): Promise<void> {
  const fixture = await ctx.services.openFixture(ctx.now);

  if (!fixture) {
    await ctx.client.sendMessage({
      chat_id: message.chat.id,
      text: "No game on the books to move. I'll shout when there is one.",
    });
    return;
  }

  const argument = text.split(/\s+/).slice(1).join(" ").trim();

  if (!argument) {
    await ctx.client.sendMessage({
      chat_id: message.chat.id,
      text: venueMessage(venueOfFixture(fixture), new Date(fixture.kickoff_at)),
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [[venueButton(venueOfFixture(fixture))]] },
    });
    return;
  }

  const parsed = parseVenue(argument);

  if (!parsed) {
    await ctx.client.sendMessage({
      chat_id: message.chat.id,
      text: "Tell me where — a name, a pin, or a Google Maps link.",
    });
    return;
  }

  // A phone's share button produces a short link that carries no coordinates at all,
  // so this is the common case rather than the exotic one. It fails soft: a link we
  // cannot follow is still a link somebody can tap.
  const venue = await resolveShortMapsLink(parsed);
  await ctx.services.setVenue(fixture.id, venue);

  // Announced where the game is organised, not where the command was typed. Somebody
  // moving the venue from a private chat would otherwise change it for everyone while
  // being the only person who knows — the silent version of the exact mistake this
  // command exists to let anybody correct.
  await ctx.client.sendMessage({
    chat_id: fixture.rsvp_chat_id ?? message.chat.id,
    text: venueChangedMessage({
      venue,
      kickoffAt: new Date(fixture.kickoff_at),
      movedBy: message.from?.first_name ?? "Somebody",
    }),
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: [[venueButton(venue)]] },
  });
}

/**
 * "It's chucking it down."
 *
 * Not a cancel button. Nobody in this league has the authority to call a game off for
 * everybody else, and handing one person that power would recreate the organiser the
 * whole design removed. What this does is put the question to the group: the sender
 * goes out, everybody sees why, and everybody else decides for themselves.
 *
 * The game then ends the only way it honestly can — because the people who were going
 * to play it left. If enough stay in, it is still on, and the person who raised it has
 * lost nothing but a Wednesday.
 */
async function handleOff(ctx: BotContext, message: TelegramMessage, text: string): Promise<void> {
  const fixture = await ctx.services.upcomingFixture(ctx.now);

  if (!fixture) {
    await ctx.client.sendMessage({
      chat_id: message.chat.id,
      text: "No game on the books to call off.",
    });
    return;
  }

  const reason = text.split(/\s+/).slice(1).join(" ").trim();
  await raiseDoubt(ctx, {
    fixture,
    user: senderOf(message),
    reason,
    fallbackChatId: message.chat.id,
  });
}

/**
 * Somebody is out, and the group is asked whether it is still on.
 *
 * Shared by /off and by the weather button on the pinned poll, because they are the
 * same act — the command is what somebody who has read the help types, and the button
 * is what somebody looking out of a window at five o'clock actually taps.
 */
async function raiseDoubt(
  ctx: BotContext,
  params: {
    fixture: FixtureRow;
    user: TelegramUser;
    reason: string;
    fallbackChatId: number;
  },
): Promise<void> {
  const { player } = await ctx.services.ensurePlayer(params.user);
  await ctx.services.setRsvp(params.fixture.id, player.id, "out");

  const rsvps = await ctx.services.listRsvps(params.fixture.id);
  const health = squadHealth(toCommitments(rsvps), shapeOf(params.fixture));
  const chatId = params.fixture.rsvp_chat_id ?? params.fallbackChatId;

  // Said out loud where the game is organised, so the person who knows the pitch is
  // playable can answer. A DM would let one person quietly empty the squad.
  await ctx.client.sendMessage({
    chat_id: chatId,
    text: doubtMessage({
      raisedBy: params.user.first_name,
      reason: params.reason,
      confirmed: health.confirmed,
      kickoffAt: new Date(params.fixture.kickoff_at),
    }),
    parse_mode: "HTML",
    reply_markup: keyboardFor(params.fixture, rsvps),
  });

  await abandonIfCollapsed(ctx, params.fixture, health.confirmed, chatId, params.reason);
}

/**
 * Anybody can put a game on the books.
 *
 * The group's own description says "Sunday evenings ad hoc", and the app had no
 * concept of a game outside the weekly rhythm at all — the only fixtures that could
 * exist were ones a cron created. This is the purest form of the whole design: no
 * vote, no threshold, no permission. Somebody says there is a game on Saturday, and
 * now there is one, and everybody else answers it the same way they answer any other.
 *
 * The poll goes up immediately rather than waiting for the day-before cron, because a
 * game called on Thursday for Saturday has to start collecting answers on Thursday.
 */
async function handleGame(ctx: BotContext, message: TelegramMessage, text: string): Promise<void> {
  const argument = text.split(/\s+/).slice(1).join(" ").trim();
  const parsed = argument ? parseWhen(argument, ctx.now) : null;

  if (!parsed) {
    await ctx.client.sendMessage({
      chat_id: message.chat.id,
      text: gameHelpMessage(argument),
      parse_mode: "HTML",
    });
    return;
  }

  if (!ctx.fixtures) return;

  const { fixture, created } = await ctx.fixtures.bookFixture(parsed.kickoffAt, ctx.now);
  const chatId =
    message.chat.type === "private" ? (fixture.rsvp_chat_id ?? message.chat.id) : message.chat.id;

  if (!created) {
    await ctx.client.sendMessage({
      chat_id: message.chat.id,
      text: `There's already a game then. ${escapeHtml(describeKickoff(parsed.kickoffAt))}.`,
      parse_mode: "HTML",
    });
    return;
  }

  const sent = await ctx.client.sendMessage({
    chat_id: chatId,
    text: gameCalledMessage({
      calledBy: message.from?.first_name ?? "Somebody",
      kickoffAt: parsed.kickoffAt,
      venue: venueOfFixture(fixture),
      assumedTime: parsed.assumedTime,
    }),
    parse_mode: "HTML",
    reply_markup: rsvpKeyboard(fixture.id),
  });

  // Attached so the squad message is edited in place as people answer, exactly like
  // the weekly poll — without this the count would only ever be visible by asking.
  await ctx.fixtures.attachRsvpMessage(fixture.id, chatId, sent.message_id);
}

/**
 * "I want to bring someone."
 *
 * The answer is a link, not a record. An earlier version of this created a guest
 * player so somebody's mate could be counted without installing anything — which
 * counted them correctly and quietly removed the only reason they would ever join.
 * The league is migrating off WhatsApp; a permanent second roster of people the bot
 * cannot talk to is the failure, not the workaround.
 *
 * Ephemeral, so a link nobody else needed does not sit in the group, and so the
 * person who asked can copy it straight into whatever chat their mate is actually in.
 */
async function handleBring(ctx: BotContext, message: TelegramMessage): Promise<void> {
  const chatId = message.chat.type === "private" ? ctx.leagueChatId : message.chat.id;

  if (!chatId || !ctx.invites) {
    await ctx.client.sendMessage({
      chat_id: message.chat.id,
      text: "I can't hand out an invite link from here.",
    });
    return;
  }

  let link = await ctx.invites.cachedInviteLink(chatId);

  if (!link) {
    try {
      // Created once and remembered. Telegram mints a new link every time it is
      // asked, and a group whose settings hold forty of them is somebody's afternoon.
      const created = await ctx.client.createChatInviteLink({
        chat_id: chatId,
        name: "Bring a mate",
      });
      link = created.invite_link;
      await ctx.invites.rememberInviteLink(chatId, link);
    } catch {
      // The bot needs admin rights with invite permission. It has them today because
      // it pins the poll, but an admin change elsewhere must not produce a stack
      // trace in a group chat.
      await ctx.client.sendEphemeral(
        message.chat.id,
        message.from?.id ?? 0,
        "I can't make an invite link — I need to be a group admin with permission to invite.",
      );
      return;
    }
  }

  await ctx.client.sendEphemeral(message.chat.id, message.from?.id ?? 0, bringMessage(link));
}

/**
 * "/name Daniel G." and "/emoji 🦖".
 *
 * Both work in the group, because that is where people are when they notice there are
 * two Liams on the sheet, and the answer is ephemeral so nobody else has to read it.
 * Sent bare, either one shows what you are currently called and how to change it —
 * the commonest thing somebody types first is the command with nothing after it.
 *
 * Nothing here is anybody else's to do. A player owns their own name and their own
 * emoji, which is the same rule as everything else in this bot: there is no admin to
 * ask and nobody to approve it.
 */
async function handleIdentity(
  ctx: BotContext,
  message: TelegramMessage,
  command: string,
  text: string,
): Promise<void> {
  const { player } = await ctx.services.ensurePlayer(senderOf(message));
  const current = { displayName: player.display_name, emoji: player.emoji };
  const argument = text.split(/\s+/).slice(1).join(" ");

  if (!argument.trim()) {
    await replyToSender(ctx, message, identityMessage(current));
    return;
  }

  if (command === "emoji") {
    const parsed = parseEmoji(argument);
    if (!parsed.ok) {
      await replyToSender(ctx, message, parsed.reason);
      return;
    }

    await ctx.services.setEmoji(player.id, parsed.value);
    await replyToSender(ctx, message, identityChangedMessage({ ...current, emoji: parsed.value }));
    return;
  }

  const parsed = parseDisplayName(argument);
  if (!parsed.ok) {
    await replyToSender(ctx, message, parsed.reason);
    return;
  }

  await ctx.services.setDisplayName(player.id, parsed.value);
  await replyToSender(
    ctx,
    message,
    identityChangedMessage({ ...current, displayName: parsed.value }),
  );
}

/**
 * An answer meant for one person, wherever they asked.
 *
 * Ephemeral in a group and an ordinary message in a private chat: ephemeral
 * parameters only mean anything where there is somebody to hide the message from.
 */
async function replyToSender(
  ctx: BotContext,
  message: TelegramMessage,
  text: string,
): Promise<void> {
  if (message.chat.type === "private" || !message.from) {
    await ctx.client.sendMessage({
      chat_id: message.chat.id,
      text,
      parse_mode: "HTML",
    });
    return;
  }

  await ctx.client.sendEphemeral(message.chat.id, message.from.id, text);
}

/**
 * The same, for somebody who pressed a button rather than typed.
 *
 * A message instead of a callback answer, because a toast is 200 plain characters and
 * cannot hold a button. The callback id rides along on the send, which is what stops
 * the button spinning — answering twice would be an error from Telegram.
 *
 * Falls back to the toast when the tap did not come from a message we can reply
 * beside, which is the inline-mode case: sending into a private chat the bot may
 * never have had would fail outright, and losing a button beats losing the answer.
 */
async function sendPrivately(
  ctx: BotContext,
  query: NonNullable<TelegramUpdate["callback_query"]>,
  text: string,
  replyMarkup?: InlineKeyboardMarkup,
): Promise<void> {
  const chat = query.message?.chat;

  if (!chat) {
    await ctx.client.answerCallbackQuery({
      callback_query_id: query.id,
      text: plainText(text).slice(0, 200),
    });
    return;
  }

  if (chat.type === "private") {
    await ctx.client.answerCallbackQuery({ callback_query_id: query.id });
    await ctx.client.sendMessage({
      chat_id: chat.id,
      text,
      parse_mode: "HTML",
      reply_markup: replyMarkup,
    });
    return;
  }

  await ctx.client.sendEphemeral(chat.id, query.from.id, text, {
    replyMarkup,
    callbackQueryId: query.id,
  });
}

/** The message.from of a command, or a stand-in that ensurePlayer can still key on. */
function senderOf(message: TelegramMessage): TelegramUser {
  return message.from ?? { id: 0, is_bot: false, first_name: "Somebody" };
}

/**
 * End an evening that has stopped being a game.
 *
 * Only ever reached when teams were already picked and then the people on them left,
 * which in practice means weather. A thin turnout never lands here — that is what the
 * formats ladder is for, and telling five people the game is off is the one outcome
 * that makes next week worse.
 */
async function abandonIfCollapsed(
  ctx: BotContext,
  fixture: FixtureRow,
  confirmed: number,
  chatId: number,
  reason: string,
): Promise<void> {
  if (!hasCollapsed({ status: fixture.status, confirmed })) return;

  await ctx.services.setFixtureStatus(fixture.id, "cancelled", reason || "Everybody dropped out");

  await ctx.client.sendMessage({
    chat_id: chatId,
    text: abandonedMessage({
      kickoffAt: new Date(fixture.kickoff_at),
      reason,
    }),
    parse_mode: "HTML",
  });
}

async function handleCallbackQuery(
  ctx: BotContext,
  query: NonNullable<TelegramUpdate["callback_query"]>,
): Promise<void> {
  const action = query.data ? decodeCallback(query.data) : null;

  if (!action) {
    await ctx.client.answerCallbackQuery({ callback_query_id: query.id });
    return;
  }

  if (action.kind === "rsvp") {
    await applyRsvp(ctx, query, action.fixtureId, action.status);
    return;
  }

  if (action.kind === "night") {
    await applyNightVote(ctx, query, action.night);
    return;
  }

  if (action.kind === "time") {
    await applyTimeVote(ctx, query, action.time);
    return;
  }

  if (action.kind === "ball") {
    await applyBall(ctx, query, action.fixtureId);
    return;
  }

  if (action.kind === "doubt") {
    const found = await ctx.services.fixtureById(action.fixtureId);
    // The button sits on every week's poll for ever. Tapped on last week's it used to
    // take somebody out of a game already played, ask the group whether it was still
    // on, and — with nobody left "in" on the old poll — cancel it before it settled.
    const fixture = stillTakingAnswers(found, ctx.now) ? found : null;

    await ctx.client.answerCallbackQuery({
      callback_query_id: query.id,
      text: fixture
        ? "You're out. Asked the group whether it's still on."
        : "That game has been and gone.",
    });

    if (fixture) {
      await raiseDoubt(ctx, {
        fixture,
        user: query.from,
        reason: "weather looks bad",
        fallbackChatId: query.message?.chat.id ?? 0,
      });
    }
    return;
  }

  // The buttons that ride along under the poll and the welcome. Two of these have
  // answered "Coming soon." since they were drawn — on a message the group reads every
  // week, which is worse than not being there at all — and the third is new. They do
  // exactly what the commands of the same name do, because that is what somebody
  // pressing a button called "My card" is entitled to assume.
  if (action.kind === "identity" || action.kind === "myCard" || action.kind === "table") {
    const chat = query.message?.chat;

    // No message means inline mode, where none of these buttons is ever drawn. Sending
    // into a private chat the bot may never have had would fail outright.
    if (!chat) {
      await ctx.client.answerCallbackQuery({ callback_query_id: query.id });
      return;
    }

    if (action.kind === "identity") {
      const { player } = await ctx.services.ensurePlayer(query.from);
      await sendPrivately(
        ctx,
        query,
        identityMessage({ displayName: player.display_name, emoji: player.emoji }),
      );
      return;
    }

    await ctx.client.answerCallbackQuery({ callback_query_id: query.id });

    if (action.kind === "myCard") {
      await sendPlayerCard(ctx, {
        chatId: chat.id,
        user: query.from,
        privately: chat.type === "private",
      });
      return;
    }

    await sendTable(ctx, {
      chatId: chat.id,
      userId: query.from.id,
      privately: chat.type === "private",
    });
    return;
  }

  if (
    action.kind === "report" ||
    action.kind === "reportMotm" ||
    action.kind === "reportNoMotm" ||
    action.kind === "reportSkip" ||
    action.kind === "reportSkipConfirm" ||
    action.kind === "reportResume" ||
    action.kind === "reportFlair" ||
    action.kind === "reportBump" ||
    action.kind === "reportUndo" ||
    action.kind === "reportStart"
  ) {
    if (!ctx.reports) {
      await ctx.client.answerCallbackQuery({ callback_query_id: query.id });
      return;
    }
    const { player } = await ctx.services.ensurePlayer(query.from);
    // Settlement only reads reports once. Answers given after it has run would be
    // stored and never counted — the same silent loss this flow exists to end — so
    // every step of the questionnaire, not just the first, says so instead.
    const settled = async (fixtureId: string) =>
      (await ctx.services.fixtureById(fixtureId))?.status !== "locked";
    const reportCtx = {
      client: ctx.client,
      reports: ctx.reports,
      leagueChatId: ctx.leagueChatId,
      settled,
    };

    if (action.kind === "reportStart") {
      if (await settled(action.fixtureId)) {
        await ctx.client.answerCallbackQuery({
          callback_query_id: query.id,
          text: TOO_LATE_TO_REPORT,
          show_alert: true,
        });
        return;
      }

      await startQuestionnaire(reportCtx, query, action.fixtureId, player.id);
    } else {
      await handleReportAction(reportCtx, query, action, player.id);
    }
    return;
  }

  if (
    (action.kind === "yearCard" || action.kind === "yearVote" || action.kind === "yearPick") &&
    ctx.years
  ) {
    const { player } = await ctx.services.ensurePlayer(query.from);
    await handleYearAction(
      { client: ctx.client, years: ctx.years, pictures: ctx.pictures },
      query,
      action,
      player.id,
    );
    return;
  }

  // Everything else lands in later milestones; acknowledge so the client stops
  // spinning rather than leaving the button in a loading state.
  await ctx.client.answerCallbackQuery({
    callback_query_id: query.id,
    text: "Coming soon.",
  });
}

/**
 * Somebody tapped a night on Monday's poll.
 *
 * The week comes from the clock, not from the button, so a tap on last week's message
 * counts towards this week — which is what the person meant, and the only reading that
 * cannot retroactively change a week already played.
 *
 * The message is rewritten in place with the new counts. Editing rather than replying
 * is the whole reason this is an inline keyboard: a group of 38 tapping five nights
 * would otherwise produce a wall of confirmations, which is precisely the "annoying
 * enough to mute" failure this has to avoid.
 */
async function applyNightVote(
  ctx: BotContext,
  query: NonNullable<TelegramUpdate["callback_query"]>,
  night: string,
): Promise<void> {
  const option = nightByKey(night);

  if (!option || !ctx.nights) {
    await ctx.client.answerCallbackQuery({ callback_query_id: query.id });
    return;
  }

  const week = weekStart(ctx.now);
  const poll = await ctx.nights.nightPoll(week);

  // Only this week's poll, and only until it is booked. Telegram leaves old buttons
  // tappable, so without this a tap after Tuesday's booking was stored and moved the
  // count on a week that was already decided — and a tap on last week's poll landed
  // in whatever week it happened to be.
  if (!poll || poll.resolved_at) {
    await ctx.client.answerCallbackQuery({
      callback_query_id: query.id,
      text: nightVoteRefusal(),
    });
    return;
  }

  const { player } = await ctx.services.ensurePlayer(query.from);
  const { voted } = await ctx.nights.toggleNightVote({
    weekStart: week,
    playerId: player.id,
    night: option.key,
  });

  const votes = await ctx.nights.votesForWeek(week);

  await ctx.client.answerCallbackQuery({
    callback_query_id: query.id,
    text: nightVoteAcknowledgement({ night: option.label, voted, votes }).slice(0, 200),
  });

  await redrawNightPoll(ctx, ctx.nights, poll, week);
}

/**
 * Somebody tapped a kickoff time on the same poll.
 *
 * Everything a night tap does, with one extra refusal: a time that the winning night's
 * sunset has ruled out. The button can only be on screen for that reason if the
 * winning night changed since the poll was last drawn, and storing the vote would
 * count towards a game nobody could see the end of.
 */
async function applyTimeVote(
  ctx: BotContext,
  query: NonNullable<TelegramUpdate["callback_query"]>,
  key: string,
): Promise<void> {
  const option = kickoffTimeByKey(key);

  if (!option || !ctx.nights) {
    await ctx.client.answerCallbackQuery({ callback_query_id: query.id });
    return;
  }

  const week = weekStart(ctx.now);
  const poll = await ctx.nights.nightPoll(week);

  if (!poll || poll.resolved_at) {
    await ctx.client.answerCallbackQuery({
      callback_query_id: query.id,
      text: nightVoteRefusal(),
    });
    return;
  }

  const before = await weekPoll(ctx, ctx.nights, week);
  if (!before.time.outcome.tally.some((entry) => entry.option.key === option.key)) {
    await ctx.client.answerCallbackQuery({
      callback_query_id: query.id,
      text: timeVoteTooDark(before.time.sunset),
    });
    return;
  }

  const { player } = await ctx.services.ensurePlayer(query.from);
  const { voted } = await ctx.nights.toggleTimeVote({
    weekStart: week,
    playerId: player.id,
    time: option.key,
  });

  const after = await redrawNightPoll(ctx, ctx.nights, poll, week);

  await ctx.client.answerCallbackQuery({
    callback_query_id: query.id,
    text: timeVoteAcknowledgement({
      time: option.label,
      voted,
      outcome: after.time.outcome,
    }).slice(0, 200),
  });
}

/**
 * Rewrites the stored poll message with the current counts.
 *
 * The stored poll message, not the one that was tapped. A newcomer's welcome carries
 * these same buttons, and editing the tapped message would rewrite their welcome into
 * a copy of the poll while the real poll's count stayed where it was.
 */
async function redrawNightPoll(
  ctx: BotContext,
  nights: NightDeps,
  poll: { chat_id: number | null; message_id: number | null },
  week: string,
): Promise<Awaited<ReturnType<typeof weekPoll>>> {
  const current = await weekPoll(ctx, nights, week);
  if (poll.chat_id === null || poll.message_id === null) return current;

  try {
    await ctx.client.editMessageText({
      chat_id: poll.chat_id,
      message_id: poll.message_id,
      text: current.text,
      parse_mode: "HTML",
      reply_markup: current.keyboard,
    });
  } catch {
    // Telegram rejects an edit that changes nothing, and two people voting for the
    // same night a second apart can produce exactly that. The vote is already stored;
    // failing here would undo nothing and say something alarming in the chat.
  }
  return current;
}

/**
 * Whether a tap can still change who is playing.
 *
 * Kickoff is the line as well as the status, because a game stays `locked` until
 * settlement runs hours later. Somebody who joined the group that evening pressed ✅
 * on their welcome, was put on a side of a game already played, and the group was
 * told "Dom joins Black — 6 v 5 now". A tap after kickoff also drove the waiting-list
 * and "is it still on?" paths for an evening that was over.
 */
function stillTakingAnswers(fixture: FixtureRow | null, now: Date): fixture is FixtureRow {
  return (
    fixture !== null &&
    fixture.status !== "cancelled" &&
    fixture.status !== "played" &&
    !hasKickedOff(new Date(fixture.kickoff_at), now)
  );
}

async function applyRsvp(
  ctx: BotContext,
  query: NonNullable<TelegramUpdate["callback_query"]>,
  fixtureId: string,
  status: "in" | "out" | "maybe",
): Promise<void> {
  const fixture = await ctx.services.fixtureById(fixtureId);

  if (!stillTakingAnswers(fixture, ctx.now)) {
    await ctx.client.answerCallbackQuery({
      callback_query_id: query.id,
      text: "That game has been and gone.",
      show_alert: true,
    });
    return;
  }

  const { player } = await ctx.services.ensurePlayer(query.from);

  const rsvpsBefore = await ctx.services.listRsvps(fixtureId);
  const before = toCommitments(rsvpsBefore);
  await ctx.services.setRsvp(fixtureId, player.id, status);
  const rsvps = await ctx.services.listRsvps(fixtureId);
  const after = toCommitments(rsvps);
  const balls = ballsFrom(rsvps);
  // Match day, and whoever was bringing the only ball has just said they can't come.
  // The sheet is redrawn with the warning, and the group is told, because a silent
  // edit to a picture everybody has already looked at would reach nobody.
  const lostLastBall =
    fixture.status === "locked" && ballsFrom(rsvpsBefore).length > 0 && balls.length === 0;

  const shape = shapeOf(fixture);
  const mine = rsvps.find((r) => r.player_id === player.id);
  const health = squadHealth(after, shape);

  const { joins, sheet } =
    fixture.status === "locked"
      ? await addLateJoiners(ctx, fixture.id, after, shape)
      : { joins: [], sheet: null };
  const myJoin = joins.find((j) => j.player.id === player.id);

  const acknowledgement = rsvpAcknowledgement({
    displayName: player.display_name,
    status,
    position: mine?.squad_position ?? null,
    waitlisted: mine?.is_waitlisted ?? false,
    spotsLeft: health.spotsLeft,
    team: myJoin ? { name: myJoin.team.name, isSub: myJoin.isSub } : undefined,
  });

  // Somebody who is actually on the sheet gets a message rather than a toast, because
  // it is the only answer that carries something to press: the calendar link used to
  // sit on the poll, three-up, truncated to "📅 Ad…". Here it arrives at the moment
  // the decision was made, and only to the person who made it.
  //
  // Everyone else keeps the toast. A waiting-list place still uses the modal, which
  // is the one answer people have to read before they plan their evening around it.
  if (status === "in" && !mine?.is_waitlisted && query.message) {
    await sendPrivately(ctx, query, acknowledgement, {
      inline_keyboard: [[calendarButton(fixtureId)]],
    });
  } else {
    await ctx.client.answerCallbackQuery({
      callback_query_id: query.id,
      text: plainText(acknowledgement).slice(0, 200),
      show_alert: mine?.is_waitlisted ?? false,
    });
  }

  // Somebody dropping out pulls the next person off the waiting list; tell exactly
  // those people, once.
  const promoted = promotionsAfterDropout(before, after, shape).map((c) => c.player.id);
  if (promoted.length > 0) {
    await ctx.services.markPromoted(fixtureId, promoted);
  }

  if (fixture.rsvp_chat_id && fixture.rsvp_message_id) {
    await ctx.client.editMessageText({
      chat_id: fixture.rsvp_chat_id,
      message_id: fixture.rsvp_message_id,
      text: squadMessage(toFixtureLike(fixture), breakdownFrom(rsvps), ctx.now),
      parse_mode: "HTML",
      reply_markup: keyboardFor(fixture, rsvps),
    });
  }

  if ((joins.length > 0 || lostLastBall) && sheet) {
    await redrawTeamSheet(ctx, fixture, sheet, balls);
  }

  // In the group, not just to the person who tapped. Redrawing the sheet is silent —
  // an edit notifies nobody — so without this line the side that just gained a player
  // would only find out by scrolling up to a picture they have already looked at.
  const announceTo = fixture.rsvp_chat_id ?? ctx.leagueChatId;
  if (announceTo) {
    for (const join of joins) {
      await ctx.client.sendMessage({
        chat_id: announceTo,
        text: lateJoinMessage(join),
        parse_mode: "HTML",
      });
    }

    if (lostLastBall) {
      await ctx.client.sendMessage({
        chat_id: announceTo,
        text: lastBallGoneMessage(player.display_name),
        parse_mode: "HTML",
        reply_markup: { inline_keyboard: [[ballButton(fixture.id)]] },
      });
    }
  }

  // The same check /off runs, because the group draining away one tap at a time is
  // the commoner shape of the same event: nobody announced anything, it just rained.
  if (fixture.rsvp_chat_id) {
    await abandonIfCollapsed(ctx, fixture, health.confirmed, fixture.rsvp_chat_id, "");
  }
}

/**
 * "I'll bring a ball", from the squad list or the team sheet.
 *
 * Answered with a toast, not a message: it is a small thing, and a group of twenty
 * each getting a reply for it would be the noise this bot keeps trying not to make.
 * The list itself is what everybody reads, so that is what changes.
 */
async function applyBall(
  ctx: BotContext,
  query: NonNullable<TelegramUpdate["callback_query"]>,
  fixtureId: string,
): Promise<void> {
  const fixture = await ctx.services.fixtureById(fixtureId);

  if (!fixture || fixture.status === "cancelled" || fixture.status === "played") {
    await ctx.client.answerCallbackQuery({
      callback_query_id: query.id,
      text: "That game has been and gone.",
    });
    return;
  }

  const { player } = await ctx.services.ensurePlayer(query.from);
  const toggled = await ctx.services.toggleBall(fixtureId, player.id);
  const rsvps = await ctx.services.listRsvps(fixtureId);
  const balls = ballsFrom(rsvps);
  const mine = rsvps.find((r) => r.player_id === player.id);

  await ctx.client.answerCallbackQuery({
    callback_query_id: query.id,
    text: ballAcknowledgement({
      bringing: toggled?.bringing ?? null,
      waitlisted: mine?.is_waitlisted ?? false,
      othersBringing: ballsFrom(rsvps.filter((r) => r.player_id !== player.id)).length,
    }),
  });

  if (!toggled) return;

  if (fixture.rsvp_chat_id && fixture.rsvp_message_id) {
    try {
      await ctx.client.editMessageText({
        chat_id: fixture.rsvp_chat_id,
        message_id: fixture.rsvp_message_id,
        text: squadMessage(toFixtureLike(fixture), breakdownFrom(rsvps), ctx.now),
        parse_mode: "HTML",
        reply_markup: keyboardFor(fixture, rsvps),
      });
    } catch {
      // Unchanged text — a waiting-list ball, which the list does not show. Stored anyway.
    }
  }

  if (fixture.status === "locked") {
    const { sheet } = await addLateJoiners(ctx, fixture.id, toCommitments(rsvps), shapeOf(fixture));
    if (sheet) await redrawTeamSheet(ctx, fixture, sheet, balls);
  }
}

interface LateJoin {
  player: PlayerLike;
  team: { name: string; colour: string };
  isSub: boolean;
  sizes: { theirs: number; other: number };
}

/**
 * Puts anybody who is playing but not on the sheet onto a side, once the sides are up.
 *
 * Usually that is the person who just tapped "I'm in". It is also whoever came off the
 * waiting list because somebody on the sheet dropped out — same position, a place in
 * the game and no shirt colour, and the same fix.
 */
async function addLateJoiners(
  ctx: BotContext,
  fixtureId: string,
  commitments: Commitment[],
  shape: SquadShape,
): Promise<{ joins: LateJoin[]; sheet: PickedTeams | null }> {
  const stored = await ctx.services.teamsFor(fixtureId);
  const teamA = stored.find((t) => t.team.side === "a");
  const teamB = stored.find((t) => t.team.side === "b");
  if (!teamA || !teamB) return { joins: [], sheet: null };

  const toPlayer = (p: (typeof teamA.players)[number]): PlayerLike => ({
    id: p.playerId,
    displayName: p.displayName,
    emoji: p.emoji,
    rating: p.rating,
  });
  const sides = { a: teamA.players.map(toPlayer), b: teamB.players.map(toPlayer) };
  const subs = new Set(
    [...teamA.players, ...teamB.players].filter((p) => p.isSub).map((p) => p.playerId),
  );
  const onSheet = new Set([...sides.a, ...sides.b].map((p) => p.id));

  const joins: LateJoin[] = [];
  for (const { player } of splitSquad(commitments, shape).playing) {
    if (onSheet.has(player.id)) continue;

    const { side, isSub } = placeLateJoiner(sides, shape);
    // False when a second tap got there first; they are on a side either way.
    if (!(await ctx.services.addToTeam(fixtureId, side, player.id, isSub))) continue;

    sides[side].push(player);
    onSheet.add(player.id);
    if (isSub) subs.add(player.id);
    const other = side === "a" ? "b" : "a";
    const team = (side === "a" ? teamA : teamB).team;
    joins.push({
      player,
      team: { name: team.name, colour: team.colour },
      isSub,
      sizes: { theirs: sides[side].length, other: sides[other].length },
    });
  }

  // Commitment order within each side, as pickTeams has it, so a redrawn sheet lists
  // everybody where they were. The stored rows come back in no particular order, and
  // somebody who has since dropped out has no commitment and sorts to the end.
  const replied = new Map(commitments.map((c) => [c.player.id, c.inSince.getTime()]));
  const byReply = (x: PlayerLike, y: PlayerLike) =>
    (replied.get(x.id) ?? Infinity) - (replied.get(y.id) ?? Infinity);
  const toSheet = (side: Side, team: StoredTeam["team"]): TeamSheet => {
    const players = [...sides[side]].sort(byReply);
    return {
      side,
      name: team.name,
      colour: team.colour,
      starters: players.filter((p) => !subs.has(p.id)),
      subs: players.filter((p) => subs.has(p.id)),
    };
  };
  const average = (ps: PlayerLike[]) =>
    ps.length === 0 ? 0 : ps.reduce((sum, p) => sum + p.rating, 0) / ps.length;

  return {
    joins,
    sheet: {
      a: toSheet("a", teamA.team),
      b: toSheet("b", teamB.team),
      ratingGap: Math.abs(average(sides.a) - average(sides.b)),
    },
  };
}

/**
 * Redraws the team sheet in place, so the picture everybody is looking at is the one
 * that is true.
 *
 * Never allowed to fail the tap. The picture is swapped when it can be; when it
 * cannot — a render that fails, or a sheet that went out as text because the first
 * render failed — the text is rewritten instead; and when neither works the sheet is
 * merely out of date, which the "joins" line underneath covers.
 */
async function redrawTeamSheet(
  ctx: BotContext,
  fixture: FixtureRow,
  sheet: PickedTeams,
  balls: ReturnType<typeof ballsFrom>,
): Promise<void> {
  // The pick cron posts to the league chat, so that is where the sheet is.
  const chatId = ctx.leagueChatId ?? fixture.rsvp_chat_id;
  if (!chatId || !fixture.teams_message_id) return;

  const kickoffAt = new Date(fixture.kickoff_at);
  const size = [sheet.a, sheet.b].reduce((n, t) => n + t.starters.length + t.subs.length, 0);
  const format = formatFor(size, shapeOf(fixture));
  const text = teamSheetMessage({ teams: sheet, kickoffAt, venue: fixture.venue, format, balls });
  const replyMarkup = teamSheetKeyboard(fixture.id, venueOfFixture(fixture));
  const target = { chat_id: chatId, message_id: fixture.teams_message_id };

  if (ctx.pictures) {
    try {
      const picture = ctx.pictures.teamSheet({ teams: sheet, kickoffAt, venue: fixture.venue });
      const photo = await ctx.pictures.render(picture.element, picture.size);
      const caption = captionFor(
        text,
        teamSheetCaption({ kickoffAt, venue: fixture.venue, format, balls }),
      );
      await ctx.client.editMessageMedia({
        ...target,
        media: {
          type: "photo",
          media: "attach://photo",
          caption: caption.text,
          parse_mode: caption.html ? "HTML" : undefined,
        },
        photo,
        reply_markup: replyMarkup,
      });
      return;
    } catch {
      // Falls through to the text version.
    }
  }

  try {
    await ctx.client.editMessageText({
      ...target,
      text,
      parse_mode: "HTML",
      reply_markup: replyMarkup,
    });
  } catch {
    // A photo cannot be edited as text. Out of date is the worst case, and the
    // announcement below still says who joined.
  }
}

/**
 * The poll keyboard, told what state the game is in.
 *
 * Without this the "I'm in" button looked identical whether there were eight spaces
 * left, none at all, or the teams had already been picked — so tapping it was the only
 * way to find out, and two of those three answers were a disappointment.
 */
export function keyboardFor(fixture: FixtureRow, rsvps: FixtureRsvpView[]) {
  const health = squadHealth(toCommitments(rsvps), shapeOf(fixture));

  return rsvpKeyboard(fixture.id, {
    full: health.full,
    played: fixture.status === "played",
    // Match day only. A weather button on a Tuesday poll is a suggestion that the
    // game might not happen, three days before anybody can possibly know.
    weather: fixture.status === "locked",
  });
}

export function toFixtureLike(fixture: FixtureRow): FixtureLike {
  return {
    id: fixture.id,
    kickoffAt: new Date(fixture.kickoff_at),
    venue: fixture.venue,
    rsvpClosesAt: fixture.rsvp_closes_at ? new Date(fixture.rsvp_closes_at) : null,
    shape: shapeOf(fixture),
  };
}

export function breakdownFrom(rsvps: FixtureRsvpView[]) {
  return {
    commitments: toCommitments(rsvps),
    maybes: rsvps.filter((r) => r.status === "maybe").map(named),
    outs: rsvps.filter((r) => r.status === "out").map(named),
    balls: ballsFrom(rsvps),
  };
}

function named(r: FixtureRsvpView) {
  return { displayName: r.display_name ?? "Someone", emoji: r.emoji ?? "⚽" };
}

/**
 * Who is bringing a ball that will actually be there.
 *
 * Only people with a place in the game. Somebody on the waiting list may well stay at
 * home, and counting their ball is how the group ends up with none — their tap is
 * kept, and counts the moment they come off the list.
 */
export function ballsFrom(rsvps: FixtureRsvpView[]) {
  return rsvps.filter((r) => r.status === "in" && !r.is_waitlisted && r.bringing_ball).map(named);
}

/** Callback answers are plain text, so strip the HTML the message helpers add. */
function plainText(html: string): string {
  return html
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
}

function helpText(): string {
  return [
    "⚽ <b>The league</b>",
    "",
    "You're already a member — being in the group is all it takes.",
    "",
    "<b>/next</b> — who's playing next game",
    "<b>/where</b> — where it is, or move it: <i>/where Sea Point + a maps link</i>",
    "<b>/game</b> — put one on any day: <i>/game sat 4pm</i>",
    "<b>/bring</b> — a link to invite a mate into the group",
    "<b>/off</b> — raining? say so, and everyone decides for themselves",
    "<b>/table</b> — the season table",
    "<b>/leaders</b> — Golden Boot, Nutmeg King and the rest",
    "<b>/me</b> — your player card, just for you",
    "<b>/name</b> — be called what you want: <i>/name Daniel G.</i>",
    "<b>/emoji</b> — the picture beside your name: <i>/emoji 🦖</i>",
    "<b>/records</b> — the hall of fame",
    "<b>/help</b> — this",
    "",
    "I'll ask the group who's keen as soon as each game is booked, and ask you how it went afterwards.",
  ].join("\n");
}
