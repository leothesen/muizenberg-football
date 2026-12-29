import type { ReactElement, ReactNode } from "react";
import type { SeasonStatRow } from "@/domain/leaderboards";
import { LEAGUE_TIMEZONE } from "@/domain/schedule";
import { claimedLine, ordinal, type YearAward, type YearReview } from "@/domain/year-review";
import { HutMark, HutStripe } from "./huts";
import { fit, type ImageSize } from "./layout";
import { HUT_ORDER, MUTED, PALETTE, hutFor, ratingColour } from "./theme";

/**
 * The end-of-year album: five pictures to swipe through, and one each for "My 2026".
 *
 * All one size, because Telegram crops an album of mixed shapes. Written like the
 * other images: inline styles and explicit flex, because Satori knows nothing else.
 */

export const YEAR_IMAGE_SIZE: ImageSize = { width: 1080, height: 1350 };

const PAD = 72;
const INNER = YEAR_IMAGE_SIZE.width - PAD * 2;

const col = { display: "flex", flexDirection: "column" } as const;

/** One big word that has to fit on one line, whoever's name it is. */
export function headlineSize(text: string, max: number): number {
  return Math.min(max, Math.floor(INNER / (Math.max(1, text.length) * 0.66)));
}

function Page(props: { background: string; striped?: boolean; children: ReactNode }) {
  return (
    <div
      style={{
        ...col,
        position: "relative",
        width: "100%",
        height: "100%",
        background: props.background,
        color: PALETTE.ink900,
        fontFamily: "Archivo",
      }}
    >
      {props.striped ? <HutStripe height={16} /> : null}
      <div style={{ ...col, flexGrow: 1, padding: `${props.striped ? 56 : PAD}px ${PAD}px` }}>
        {props.children}
      </div>
    </div>
  );
}

function Headline(props: { size: number; children: string | number; marginTop?: number }) {
  return (
    <div
      style={{
        display: "flex",
        fontSize: props.size,
        fontWeight: 800,
        letterSpacing: -props.size / 28,
        lineHeight: 0.98,
        marginTop: props.marginTop ?? 0,
        whiteSpace: "nowrap",
      }}
    >
      {props.children}
    </div>
  );
}

function Rule({ marginTop }: { marginTop: number }) {
  return <div style={{ display: "flex", height: 3, background: PALETTE.ink900, marginTop }} />;
}

/** A drawn bathing box: roof, wall, door, two steps and the legs it stands on. */
function Hut({ colour }: { colour: string }) {
  return (
    <svg viewBox="0 0 100 150" width={132} height={198}>
      <rect x="16" y="128" width="8" height="22" fill={PALETTE.ink800} />
      <rect x="76" y="128" width="8" height="22" fill={PALETTE.ink800} />
      <path d="M50 22 92 60V130H8V60Z" fill={colour} />
      <path d="M50 8 100 54H86L50 22 14 54H0Z" fill={PALETTE.ink900} />
      <rect x="34" y="74" width="32" height="56" fill={PALETTE.ink900} opacity="0.82" />
    </svg>
  );
}

/** The row of huts along the bottom. In their own colours, or all in one. */
function Beach({ colour }: { colour?: string }) {
  return (
    <div style={{ ...col, position: "absolute", left: 0, bottom: 0, width: "100%" }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          padding: "0 34px",
          marginBottom: -16,
        }}
      >
        {HUT_ORDER.map((own) => (
          <Hut key={own} colour={colour ?? own} />
        ))}
      </div>
      <div style={{ display: "flex", height: 74, background: PALETTE.sand300 }} />
    </div>
  );
}

function Stat({ value, label, width }: { value: number; label: string; width: number }) {
  return (
    <div style={{ ...col, width }}>
      <Headline size={width > 300 ? 132 : 96}>{value}</Headline>
      <div style={{ display: "flex", fontSize: 36, marginTop: 8 }}>
        {value === 1 ? label : `${label}s`}
      </div>
    </div>
  );
}

function Cover({ review }: { review: YearReview }) {
  return (
    <Page background={PALETTE.sand50}>
      <Headline size={196}>That was</Headline>
      <Headline size={196}>{review.year}</Headline>
      <div style={{ display: "flex", marginTop: 72 }}>
        <Stat value={review.games} label="game" width={312} />
        <Stat value={review.players} label="player" width={312} />
        <Stat value={review.goals} label="goal" width={312} />
      </div>
      <Rule marginTop={52} />
      <div style={{ display: "flex", fontSize: 42, lineHeight: 1.3, marginTop: 40, width: 900 }}>
        {claimedLine(review.goals, review.claimed)}
      </div>
      <Beach />
    </Page>
  );
}

function Champion({ review }: { review: YearReview }) {
  const champion = review.table[0]!;
  const name = fit(champion.displayName, 16);
  const votes = review.championVotes;

  const record = [
    `${champion.appearances} ${champion.appearances === 1 ? "game" : "games"}`,
    `${champion.wins} ${champion.wins === 1 ? "win" : "wins"}`,
    ...(votes > 0 ? [`${votes} man-of-the-match ${votes === 1 ? "vote" : "votes"}`] : []),
  ].join(", ");

  return (
    <Page background={PALETTE.hutGreen}>
      <div style={{ display: "flex", fontSize: 42, fontWeight: 700 }}>Player of the season</div>
      <Headline size={headlineSize(name, 330)} marginTop={20}>
        {name}
      </Headline>
      <div style={{ display: "flex", alignItems: "center", marginTop: 40 }}>
        <div
          style={{
            display: "flex",
            background: PALETTE.ink900,
            color: PALETTE.sand50,
            padding: "18px 30px",
            fontSize: 76,
            fontWeight: 800,
          }}
        >
          {champion.rating.toFixed(1)}
        </div>
        <div style={{ display: "flex", fontSize: 42, lineHeight: 1.3, marginLeft: 32, width: 620 }}>
          {record}
        </div>
      </div>
      <div
        style={{ display: "flex", fontSize: 50, fontWeight: 700, lineHeight: 1.2, marginTop: 48 }}
      >
        {champion.goals === 0
          ? "Goals claimed: none. Finished first anyway."
          : `Top of the table, with ${champion.goals} ${champion.goals === 1 ? "goal" : "goals"} to show for it.`}
      </div>
      {review.mentions.length > 0 ? (
        <div style={{ ...col, marginTop: 44 }}>
          <div style={{ display: "flex", fontSize: 34, fontWeight: 700 }}>
            Also got man-of-the-match votes
          </div>
          <div style={{ display: "flex", fontSize: 34, lineHeight: 1.3, marginTop: 6 }}>
            {review.mentions.map((m) => `${fit(m.displayName, 12)} ${m.votes}`).join(" · ")}
          </div>
        </div>
      ) : null}
      <Beach colour={PALETTE.sand50} />
    </Page>
  );
}

function AwardRow({
  award,
  who,
  height = 116,
}: {
  award: YearAward;
  who?: string;
  height?: number;
}) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        height,
        borderBottom: `2px solid ${PALETTE.sand200}`,
      }}
    >
      <div style={{ display: "flex", fontSize: 54, width: 88 }}>{award.emoji}</div>
      <div style={{ ...col, flexGrow: 1 }}>
        <div style={{ display: "flex", fontSize: 38, fontWeight: 700 }}>{award.title}</div>
        <div style={{ display: "flex", fontSize: 27, color: MUTED, marginTop: 2 }}>
          {award.line}
        </div>
      </div>
      {who ? (
        <div style={{ display: "flex", fontSize: who.length > 12 ? 34 : 46, fontWeight: 800 }}>
          {who}
        </div>
      ) : null}
    </div>
  );
}

function Honours({ review }: { review: YearReview }) {
  return (
    <Page background={PALETTE.sand50} striped>
      <Headline size={104}>The honours</Headline>
      <Rule marginTop={34} />
      <div style={col}>
        {review.awards.map((award) => (
          <AwardRow key={award.key} award={award} who={fit(award.who, 20)} />
        ))}
      </div>
    </Page>
  );
}

function Nights({ review }: { review: YearReview }) {
  const night = review.night!;
  const total = night.high + night.low;
  const date = night.kickoffAt.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    timeZone: LEAGUE_TIMEZONE,
  });

  const facts: { figure: string; text: string }[] = [];
  const [first, second] = review.shirts ?? [];
  if (first && second) {
    facts.push({
      figure: `${first.wins}–${second.wins}`,
      text:
        first.wins === second.wins
          ? `${first.name} against ${second.name} over the year. Dead level.`
          : `${first.name} beat ${second.name} over the year. Choose your shirt accordingly.`,
    });
  }
  if (review.unscored > 0) {
    facts.push({
      figure: String(review.unscored),
      text: `${review.unscored === 1 ? "night" : "nights"} with no agreed score. Funny how everyone remembers winning.`,
    });
  }
  if (review.weekday) {
    facts.push({
      figure: String(review.weekday.games),
      text:
        review.weekday.games === review.games
          ? `games, every one on a ${review.weekday.name}. We do hold a vote.`
          : `of ${review.games} games fell on a ${review.weekday.name}. We do hold a vote.`,
    });
  }

  // "29–15" needs more room than "6–3", and every row lines up with the widest.
  const figureWidth = Math.max(...facts.map((fact) => fact.figure.length), 0) > 3 ? 300 : 216;

  return (
    <Page background={PALETTE.hutYellow}>
      <div style={{ display: "flex", fontSize: 42, fontWeight: 700 }}>
        {`Night of the year: ${date}`}
      </div>
      <Headline size={headlineSize(`${night.high}–${night.low}`, 300)} marginTop={28}>
        {`${night.high}–${night.low}`}
      </Headline>
      <div
        style={{ display: "flex", fontSize: 46, fontWeight: 700, lineHeight: 1.22, marginTop: 34 }}
      >
        {`${night.alsoBiggestWin ? "The biggest win and the most goals, all in one night." : "The most goals in one night."}${
          night.claimed < total ? ` Of the ${total} scored, ${night.claimed} were claimed.` : ""
        }`}
      </div>
      <Rule marginTop={48} />
      {facts.map((fact) => (
        <div key={fact.text} style={{ display: "flex", alignItems: "center", marginTop: 34 }}>
          <div style={{ display: "flex", width: figureWidth }}>
            <Headline size={92}>{fact.figure}</Headline>
          </div>
          <div
            style={{ display: "flex", fontSize: 38, lineHeight: 1.3, width: INNER - figureWidth }}
          >
            {fact.text}
          </div>
        </div>
      ))}
    </Page>
  );
}

function Standings({ review }: { review: YearReview }) {
  const half = Math.ceil(review.table.length / 2);
  // Everybody is on it, so the rows shrink rather than the list being cut short.
  const height = Math.min(72, Math.floor(960 / Math.max(1, half)));
  const text = Math.min(34, Math.floor(height * 0.5));

  const column = (rows: YearReview["table"]) => (
    <div style={{ ...col, width: 450 }}>
      {rows.map((row) => (
        <div
          key={row.playerId}
          style={{
            display: "flex",
            alignItems: "center",
            height,
            borderBottom: `2px solid ${PALETTE.sand200}`,
          }}
        >
          <div style={{ display: "flex", width: 50, fontSize: text * 0.82, color: MUTED }}>
            {row.rank}
          </div>
          <div style={{ display: "flex", marginRight: 14 }}>
            <HutMark colour={hutFor(row.displayName)} size={Math.round(text * 0.82)} />
          </div>
          <div style={{ display: "flex", flexGrow: 1, fontSize: text, fontWeight: 700 }}>
            {fit(row.displayName, 13)}
          </div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              width: 92,
              height: Math.round(height * 0.67),
              background: ratingColour(row.rating),
              fontSize: text * 0.85,
              fontWeight: 800,
            }}
          >
            {row.rating.toFixed(1)}
          </div>
        </div>
      ))}
    </div>
  );

  return (
    <Page background={PALETTE.sand50} striped>
      <Headline size={104}>Final standings</Headline>
      <Rule marginTop={34} />
      <div style={{ display: "flex", justifyContent: "space-between" }}>
        {column(review.table.slice(0, half))}
        {column(review.table.slice(half))}
      </div>
      <div style={{ display: "flex", fontSize: 30, color: MUTED, marginTop: 34 }}>
        Everyone who played. All of it self-reported, none of it checked.
      </div>
    </Page>
  );
}

/** The album, in the order it is swiped. Only for a year with at least one result. */
export function yearReviewImages(review: YearReview): ReactElement[] {
  return [Cover, Champion, Honours, Nights, Standings].map((Slide, index) => (
    <Slide key={index} review={review} />
  ));
}

export interface MyYearProps {
  year: number;
  games: number;
  players: number;
  rank: number;
  stats: SeasonStatRow;
  awards: YearAward[];
}

/** More than this and the last one runs off the bottom. */
const MY_AWARDS = 4;

export function MyYearImage(props: MyYearProps): ReactElement {
  const { stats } = props;
  const name = fit(stats.displayName, 16);
  const figures: [number, string][] = [
    [stats.wins, "win"],
    [stats.goals, "goal"],
    [stats.assists, "assist"],
    [stats.nutmegs, "nutmeg"],
    [stats.tackles, "tackle"],
    [stats.saves, "save"],
    [stats.motmVotes, "MOTM vote"],
    [stats.headedGoals, "header"],
  ];

  return (
    <Page background={PALETTE.sand50} striped>
      <div style={{ display: "flex", fontSize: 42, fontWeight: 700 }}>{`Your ${props.year}`}</div>
      <Headline size={headlineSize(name, 150)} marginTop={12}>
        {name}
      </Headline>
      <div style={{ display: "flex", alignItems: "center", marginTop: 32 }}>
        <div
          style={{
            display: "flex",
            background: ratingColour(stats.rating),
            padding: "14px 26px",
            fontSize: 64,
            fontWeight: 800,
          }}
        >
          {stats.rating.toFixed(1)}
        </div>
        <div style={{ display: "flex", fontSize: 40, lineHeight: 1.3, marginLeft: 30, width: 640 }}>
          {`${ordinal(props.rank)} of ${props.players}, from ${stats.appearances} of ${props.games} games`}
        </div>
      </div>
      <Rule marginTop={44} />
      <div style={{ display: "flex", flexWrap: "wrap" }}>
        {figures.map(([value, label]) => (
          <div key={label} style={{ display: "flex", marginTop: 34 }}>
            <Stat value={value} label={label} width={INNER / 4} />
          </div>
        ))}
      </div>
      <Rule marginTop={44} />
      {props.awards.length > 0 ? (
        <div style={col}>
          {props.awards.slice(0, MY_AWARDS).map((award) => (
            <AwardRow key={award.key} award={award} height={102} />
          ))}
        </div>
      ) : (
        <div style={{ display: "flex", fontSize: 40, lineHeight: 1.3, marginTop: 40 }}>
          {`No awards this time. The ${props.year + 1} table is empty and yours for the taking.`}
        </div>
      )}
    </Page>
  );
}
