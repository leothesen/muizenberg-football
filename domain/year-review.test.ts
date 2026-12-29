import { describe, expect, it } from "vitest";
import type { SeasonStatRow } from "./leaderboards";
import {
  ballotNames,
  buildYearReview,
  claimedLine,
  leagueYear,
  ordinal,
  yearWinners,
  type YearGame,
} from "./year-review";

function row(playerId: string, over: Partial<SeasonStatRow> = {}): SeasonStatRow {
  return {
    playerId,
    displayName: playerId,
    emoji: "⚽",
    rating: 65,
    appearances: 1,
    goals: 0,
    headedGoals: 0,
    assists: 0,
    nutmegs: 0,
    tackles: 0,
    saves: 0,
    ownGoals: 0,
    motmVotes: 0,
    wins: 0,
    draws: 0,
    losses: 0,
    avgSelfRating: null,
    ...over,
  };
}

function game(date: string, black: number | null, white: number | null, claimed = 0): YearGame {
  return {
    kickoffAt: new Date(`${date}T15:30:00Z`),
    sides: [
      { name: "Black", goals: black },
      { name: "White", goals: white },
    ],
    claimed,
  };
}

describe("leagueYear", () => {
  it("turns at midnight in Cape Town, not in London", () => {
    expect(leagueYear(new Date("2026-12-31T21:59:00Z"))).toBe(2026);
    expect(leagueYear(new Date("2026-12-31T22:00:00Z"))).toBe(2027);
  });
});

describe("buildYearReview", () => {
  const rows = [
    row("Ben", { rating: 77.5, motmVotes: 8, appearances: 2 }),
    row("Tom", { rating: 76.5, goals: 7, motmVotes: 1, appearances: 3 }),
    row("Liam", { rating: 71, goals: 2, motmVotes: 4 }),
  ];
  const games = [
    game("2026-09-16", null, null),
    game("2026-09-23", 8, 6, 5),
    game("2026-11-25", 8, 15, 4),
  ];
  const review = buildYearReview(2026, rows, games);

  it("counts goals from agreed scores only, and says how many games had none", () => {
    expect(review).toMatchObject({ games: 3, players: 3, goals: 37, claimed: 9, unscored: 1 });
  });

  it("leaves the champion out of the honourable mentions", () => {
    expect(review.table[0]!.displayName).toBe("Ben");
    expect(review.mentions.map((m) => m.displayName)).toEqual(["Liam", "Tom"]);
  });

  it("finds the night of the year and knows it was also the biggest win", () => {
    expect(review.night).toMatchObject({ high: 15, low: 8, claimed: 4, alsoBiggestWin: true });
  });

  it("does not call the highest-scoring night the biggest win when it was not", () => {
    const close = buildYearReview(2026, rows, [
      game("2026-09-23", 12, 11),
      game("2026-09-30", 9, 1),
    ]);
    expect(close.night).toMatchObject({ high: 12, low: 11, alsoBiggestWin: false });
  });

  it("counts wins by shirt and spots the weekday", () => {
    expect(review.shirts).toEqual([
      { name: "Black", wins: 1 },
      { name: "White", wins: 1 },
    ]);
    expect(review.weekday).toEqual({ name: "Wednesday", games: 3 });
  });

  it("notices a single missed game, and shared awards", () => {
    const awards = buildYearReview(
      2026,
      [row("A", { appearances: 2, goals: 3 }), row("B", { goals: 3 })],
      games,
    ).awards;
    expect(awards.find((a) => a.key === "ironman")!.line).toBe("2 of 3 games. We noticed the one.");
    expect(awards.find((a) => a.key === "goldenBoot")!.who).toBe("A & B");
  });

  it("names the runner-up only when there is just one", () => {
    const line = (...wins: number[]) =>
      buildYearReview(
        2026,
        wins.map((w, i) => row(`P${i}`, { wins: w })),
        games,
      ).awards.find((a) => a.key === "winnersCircle")!.line;
    expect(line(5, 4, 3)).toBe("5 wins. Next best: P1, 4");
    expect(line(5, 4, 4)).toBe("5 wins. Next best: 4");
    expect(line(5)).toBe("5 wins");
  });

  it("survives a year with nothing in it", () => {
    expect(buildYearReview(2026, [], [])).toMatchObject({ night: null, awards: [], shirts: null });
  });
});

describe("the wording that depends on the numbers", () => {
  it("claimed goals", () => {
    expect(claimedLine(143, 58)).toContain("The other 85 are still at large");
    expect(claimedLine(10, 9)).toContain("The other 1 is still at large");
    expect(claimedLine(10, 10)).toContain("Suspicious");
    expect(claimedLine(10, 12)).toContain("see the working");
  });

  it("ordinals", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 111].map(ordinal)).toEqual(
      "1st 2nd 3rd 4th 11th 12th 13th 21st 22nd 111th".split(" "),
    );
  });
});

describe("the votes", () => {
  const vote = (question: string, voterId: string, choiceId: string) => ({
    question,
    voterId,
    choiceId,
  });

  it("shares a tie and keeps the questions apart", () => {
    const votes = [vote("goal", "a", "x"), vote("goal", "b", "y"), vote("next", "a", "z")];
    expect(yearWinners(votes, "goal")).toEqual({ choiceIds: ["x", "y"], votes: 1 });
    expect(yearWinners(votes, "next")).toEqual({ choiceIds: ["z"], votes: 1 });
    expect(yearWinners(votes, "improved")).toBeNull();
  });

  it("tells two Liams apart, and leaves everybody else alone", () => {
    const names = ballotNames([
      { playerId: "1", displayName: "Liam", appearances: 4 },
      { playerId: "2", displayName: "Liam", appearances: 1 },
      { playerId: "3", displayName: "Tom", appearances: 12 },
    ]);
    expect([...names.values()]).toEqual(["Liam (4 games)", "Liam (1 game)", "Tom"]);
  });
});
