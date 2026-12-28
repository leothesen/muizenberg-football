import type { RsvpStatus } from "@/domain/types";
import type { YearQuestion } from "@/domain/year-review";

/**
 * Callback data codec.
 *
 * Telegram allows a hard maximum of 64 **bytes** in `callback_data`, and silently
 * rejects the whole keyboard if any button exceeds it. A UUID alone is 36 characters,
 * so the action codes are single letters and the encoder refuses to build anything
 * too long rather than letting it fail at send time.
 */

export const CALLBACK_DATA_MAX_BYTES = 64;

export type CallbackAction =
  | { kind: "rsvp"; status: RsvpStatus; fixtureId: string }
  | { kind: "squad"; fixtureId: string }
  | { kind: "myCard" }
  | { kind: "table" }
  | { kind: "help" }
  | { kind: "report"; fixtureId: string; field: ReportField; value: number }
  // No fixtureId: two UUIDs plus separators is 75 bytes, over the 64-byte limit.
  // The fixture is derived from the voter's one outstanding report instead.
  | { kind: "reportMotm"; playerId: string }
  /** "Skip the rest". Only asks whether they are sure; nothing is filed yet. */
  | { kind: "reportSkip"; fixtureId: string }
  /** "Yes, file it", under that question. This is what actually files the report. */
  | { kind: "reportSkipConfirm"; fixtureId: string }
  /** "Back to the question", under that question: shows the one they were on again. */
  | { kind: "reportResume"; fixtureId: string }
  /** "Nobody stood out": a man-of-the-match answer of no vote, not a way out. */
  | { kind: "reportNoMotm"; fixtureId: string }
  /**
   * "Add my goals / assists / flair": opens the optional +1 counter drawer after
   * the score and man-of-the-match vote have already been filed.
   */
  | { kind: "reportFlair"; fixtureId: string }
  /**
   * "+1" on one of the optional flair stats in the post-submission drawer.
   */
  | { kind: "reportBump"; fixtureId: string; field: FlairField }
  /** "Undo last" in the drawer: takes back the +1 on `field` that was just tapped. */
  | { kind: "reportUndo"; fixtureId: string; field: FlairField }
  /**
   * "Score & man of the match", under the one message the group gets after a game. Each person
   * who taps it is handed their own questionnaire, visible only to them.
   */
  | { kind: "reportStart"; fixtureId: string }
  // The week is derived from when the tap arrives rather than carried here. A vote
  // cast the week after the poll went up is a vote in the new week's poll, which is
  // both what somebody tapping an old message means and the only reading that cannot
  // retroactively change a week that has already been played.
  | { kind: "night"; night: string }
  /** A kickoff time on the same poll, keyed "1830". The week comes from the clock, like a night. */
  | { kind: "time"; time: string }
  /** "I'll bring a ball", under the squad list and the team sheet. */
  | { kind: "ball"; fixtureId: string }
  /** "Weather looking bad?" — the discoverable half of /off. */
  | { kind: "doubt"; fixtureId: string }
  /** "Your name and emoji" — the discoverable half of /name and /emoji. */
  | { kind: "identity" }
  // The three buttons under the end-of-year album. The year is carried because the
  // buttons outlive it: "My 2026" still means 2026 in March.
  | { kind: "yearCard"; year: number }
  | { kind: "yearVote"; year: number; ballot: YearBallot }
  /** One answer on the ballot. No player means "skip this one". */
  | { kind: "yearPick"; year: number; question: YearQuestion; playerId: string | null }
  | { kind: "noop" };

/** The three votes about this year, or the prediction about the next one. */
export type YearBallot = "votes" | "prediction";

const YEAR_QUESTION_CODES: Record<YearQuestion, string> = {
  goal: "g",
  improved: "i",
  firstPick: "f",
  next: "n",
};
const YEAR_QUESTION_BY_CODE: Record<string, YearQuestion> = Object.fromEntries(
  Object.entries(YEAR_QUESTION_CODES).map(([k, v]) => [v, k as YearQuestion]),
);

export type FlairField = "goals" | "headedGoals" | "assists" | "nutmegs" | "tackles" | "saves";

const FLAIR_FIELDS: readonly string[] = [
  "goals",
  "headedGoals",
  "assists",
  "nutmegs",
  "tackles",
  "saves",
] satisfies FlairField[];

function isFlairField(field: string): field is FlairField {
  return FLAIR_FIELDS.includes(field);
}

export type ReportField =
  | "goals"
  /** The yes-or-no gate: 0 for "no", 1 for "yes, at least one". */
  | "headers"
  | "headedGoals"
  | "assists"
  | "nutmegs"
  | "tackles"
  | "saves"
  | "scoreFor"
  | "scoreAgainst"
  | "rating";

const RSVP_CODES: Record<RsvpStatus, string> = { in: "i", out: "o", maybe: "m" };
const RSVP_BY_CODE: Record<string, RsvpStatus> = { i: "in", o: "out", m: "maybe" };

const FIELD_CODES: Record<ReportField, string> = {
  goals: "g",
  headers: "h",
  headedGoals: "d",
  assists: "a",
  nutmegs: "n",
  tackles: "t",
  saves: "s",
  scoreFor: "f",
  scoreAgainst: "c",
  rating: "r",
};
const FIELD_BY_CODE: Record<string, ReportField> = Object.fromEntries(
  Object.entries(FIELD_CODES).map(([k, v]) => [v, k as ReportField]),
);

export function encodeCallback(action: CallbackAction): string {
  const encoded = build(action);
  const bytes = new TextEncoder().encode(encoded).length;

  if (bytes > CALLBACK_DATA_MAX_BYTES) {
    throw new Error(
      `callback_data is ${bytes} bytes, over Telegram's ${CALLBACK_DATA_MAX_BYTES}-byte limit: ${encoded}`,
    );
  }
  return encoded;
}

function build(action: CallbackAction): string {
  switch (action.kind) {
    case "rsvp":
      return `r:${RSVP_CODES[action.status]}:${action.fixtureId}`;
    case "squad":
      return `q:${action.fixtureId}`;
    case "myCard":
      return "c";
    case "table":
      return "t";
    case "help":
      return "h";
    case "report":
      return `p:${FIELD_CODES[action.field]}:${action.value}:${action.fixtureId}`;
    case "reportMotm":
      return `v:${action.playerId}`;
    case "reportSkip":
      return `x:${action.fixtureId}`;
    case "reportSkipConfirm":
      return `y:${action.fixtureId}`;
    case "reportResume":
      return `u:${action.fixtureId}`;
    case "reportNoMotm":
      return `m:${action.fixtureId}`;
    case "reportFlair":
      return `f:${action.fixtureId}`;
    case "reportBump":
      return `a:${FIELD_CODES[action.field]}:${action.fixtureId}`;
    case "reportUndo":
      return `z:${FIELD_CODES[action.field]}:${action.fixtureId}`;
    case "reportStart":
      return `l:${action.fixtureId}`;
    case "night":
      return `n:${action.night}`;
    case "time":
      return `k:${action.time}`;
    case "ball":
      return `b:${action.fixtureId}`;
    case "doubt":
      return `w:${action.fixtureId}`;
    case "identity":
      return "e";
    case "yearCard":
      return `o:${action.year}:c`;
    case "yearVote":
      return `o:${action.year}:${action.ballot === "votes" ? "v" : "p"}`;
    case "yearPick":
      return `g:${action.year}:${YEAR_QUESTION_CODES[action.question]}:${action.playerId ?? "-"}`;
    case "noop":
      return "-";
  }
}

export function decodeCallback(data: string): CallbackAction | null {
  const parts = data.split(":");
  const head = parts[0];

  switch (head) {
    case "r": {
      const status = RSVP_BY_CODE[parts[1] ?? ""];
      const fixtureId = parts[2];
      return status && fixtureId ? { kind: "rsvp", status, fixtureId } : null;
    }
    case "q": {
      const fixtureId = parts[1];
      return fixtureId ? { kind: "squad", fixtureId } : null;
    }
    case "c":
      return { kind: "myCard" };
    case "t":
      return { kind: "table" };
    case "h":
      return { kind: "help" };
    case "p": {
      const field = FIELD_BY_CODE[parts[1] ?? ""];
      const value = Number(parts[2]);
      const fixtureId = parts[3];
      if (!field || !fixtureId || !Number.isFinite(value)) return null;
      return { kind: "report", field, value, fixtureId };
    }
    case "v": {
      const playerId = parts[1];
      return playerId ? { kind: "reportMotm", playerId } : null;
    }
    case "x": {
      const fixtureId = parts[1];
      return fixtureId ? { kind: "reportSkip", fixtureId } : null;
    }
    case "y": {
      const fixtureId = parts[1];
      return fixtureId ? { kind: "reportSkipConfirm", fixtureId } : null;
    }
    case "u": {
      const fixtureId = parts[1];
      return fixtureId ? { kind: "reportResume", fixtureId } : null;
    }
    case "m": {
      const fixtureId = parts[1];
      return fixtureId ? { kind: "reportNoMotm", fixtureId } : null;
    }
    case "f": {
      const fixtureId = parts[1];
      return fixtureId ? { kind: "reportFlair", fixtureId } : null;
    }
    case "a":
    case "z": {
      const field = FIELD_BY_CODE[parts[1] ?? ""];
      const fixtureId = parts[2];
      if (!field || !fixtureId || !isFlairField(field)) return null;
      return { kind: head === "a" ? "reportBump" : "reportUndo", field, fixtureId };
    }
    case "l": {
      const fixtureId = parts[1];
      return fixtureId ? { kind: "reportStart", fixtureId } : null;
    }
    case "n": {
      const night = parts[1];
      return night ? { kind: "night", night } : null;
    }
    case "w": {
      const fixtureId = parts[1];
      return fixtureId ? { kind: "doubt", fixtureId } : null;
    }
    case "k": {
      const time = parts[1];
      return time ? { kind: "time", time } : null;
    }
    case "b": {
      const fixtureId = parts[1];
      return fixtureId ? { kind: "ball", fixtureId } : null;
    }
    case "o": {
      const year = Number(parts[1]);
      if (!Number.isInteger(year)) return null;
      if (parts[2] === "c") return { kind: "yearCard", year };
      if (parts[2] === "v") return { kind: "yearVote", year, ballot: "votes" };
      if (parts[2] === "p") return { kind: "yearVote", year, ballot: "prediction" };
      return null;
    }
    case "g": {
      const year = Number(parts[1]);
      const question = YEAR_QUESTION_BY_CODE[parts[2] ?? ""];
      const choice = parts[3];
      if (!Number.isInteger(year) || !question || !choice) return null;
      return { kind: "yearPick", year, question, playerId: choice === "-" ? null : choice };
    }
    case "e":
      return { kind: "identity" };
    case "-":
      return { kind: "noop" };
    default:
      return null;
  }
}
