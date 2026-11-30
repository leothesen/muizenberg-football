import { describe, expect, it } from "vitest";
import { replayRatings, type ReplayNight } from "./rerate";
import type { SubmittedReport } from "./settle";

function report(playerId: string, over: Partial<SubmittedReport> = {}): SubmittedReport {
  return {
    playerId,
    goals: 0,
    headedGoals: 0,
    assists: 0,
    nutmegs: 0,
    tackles: 0,
    saves: 0,
    ownGoals: 0,
    selfRating: null,
    motmVoteFor: null,
    goalsFor: null,
    goalsAgainst: null,
    ...over,
  };
}

function night(fixtureId: string, a: string[], b: string[], over: Partial<ReplayNight> = {}) {
  return {
    fixtureId,
    players: [
      ...a.map((id) => ({
        playerId: id,
        displayName: id,
        emoji: "⚽",
        side: "a" as const,
        isSub: false,
      })),
      ...b.map((id) => ({
        playerId: id,
        displayName: id,
        emoji: "⚽",
        side: "b" as const,
        isSub: false,
      })),
    ],
    reports: [],
    score: { a: 3, b: 1 },
    ...over,
  } satisfies ReplayNight;
}

describe("replayRatings", () => {
  it("ignores goals and assists: a hat-trick in a loss stays below a quiet win", () => {
    const { ratings } = replayRatings([
      night("f1", ["winner"], ["scorer"], {
        reports: [report("scorer", { goals: 3, assists: 4, nutmegs: 2 })],
      }),
    ]);

    expect(ratings.get("winner")!).toBeGreaterThan(ratings.get("scorer")!);
  });

  it("gives the same rating whether or not anyone logged their stats", () => {
    const quiet = replayRatings([night("f1", ["x"], ["y"])]);
    const logged = replayRatings([
      night("f1", ["x"], ["y"], {
        reports: [report("x", { goals: 5, tackles: 9 }), report("y", { saves: 12 })],
      }),
    ]);

    expect(logged.ratings).toEqual(quiet.ratings);
  });

  it("takes the result from the recorded score, not from what people reported", () => {
    const { ratings } = replayRatings([
      night("f1", ["x"], ["y"], {
        score: { a: 0, b: 2 },
        reports: [report("x", { goalsFor: 9, goalsAgainst: 0 })],
      }),
    ]);

    expect(ratings.get("y")!).toBeGreaterThan(ratings.get("x")!);
  });

  it("still rewards man-of-the-match votes", () => {
    const { ratings } = replayRatings([
      night("f1", ["x", "voted"], ["y", "z"], {
        reports: [report("x", { motmVoteFor: "voted" }), report("y", { motmVoteFor: "voted" })],
      }),
    ]);

    expect(ratings.get("voted")!).toBeGreaterThan(ratings.get("x")!);
  });

  it("carries each night's rating into the next", () => {
    const { events } = replayRatings([night("f1", ["x"], ["y"]), night("f2", ["x"], ["y"])]);

    const x = events.filter((e) => e.playerId === "x");
    expect(x[0]!.change.before).toBe(65);
    expect(x[1]!.change.before).toBe(x[0]!.change.after);
  });
});
