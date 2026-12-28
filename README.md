# Muizenberg Football

A Telegram bot that gets sixteen people to a pitch in Muizenberg, and a fantasy league
that makes them want to come back.

There is no signup, no password and no account. Being in the group chat _is_ being in
the league — the bot notices you join and does the rest. Every statistic is
self-reported and unverified, on purpose: there is no referee on a Wednesday night,
and a system that tries to police honesty stops being fun.

**Nobody is in charge.** There is no admin, no organiser and no permission anywhere in
it: the group decides which night to play, anyone can move the venue, anyone can call
a game, and a washed-out evening ends because the people who were going to play it
left rather than because somebody cancelled it. The original failure this replaces was
a human being busy on a Monday.

## The week

| When                     | What happens                                                                                                                                                                                                                                                                                                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Sun 17:00**            | The bot asks which night this coming week, and pins the question. Tap every night you can play, not one. Nobody answering is fine — the game goes ahead on whatever night the group last played.                                                                                                                               |
| **Mon 17:00**            | The votes are read and the week is booked. Six votes for a Saturday or Sunday books a second game that week as well.                                                                                                                                                                                                           |
| **17:00 the day before** | The bot posts in the group asking who's keen. In / Out / Maybe buttons; the message edits itself into a live squad sheet as people answer, and takes the pin. The same time whatever night it is — for a Tuesday game that is the booking itself.                                                                              |
| **Match morning**        | Anyone who hasn't answered gets a nudge — but only if the game is actually short.                                                                                                                                                                                                                                              |
| **Match midday**         | Teams are picked, posted and pinned. Balanced on _average_ rating per player; subs are whoever replied last, never whoever is worst. A thin turnout is never called off — five people is a 3 v 2, three is a rondo, and the bot says which.                                                                                    |
| **After the whistle**    | One message in the group asks "What was the score?", names everyone who played, and takes the pin. Tap it and three questions appear right there, visible only to you: your side's score, theirs, and man of the match. That files it. Goals, assists, nutmegs, tackles and saves are optional afterwards, one +1 button each. |
| **That evening, 21:00**  | Anyone who still hasn't filed gets a private reminder (only people who have opened a chat with the bot — Telegram allows nothing else).                                                                                                                                                                                        |
| **Next day, 08:30**      | A last call, the same way, to anyone still missing.                                                                                                                                                                                                                                                                            |
| **Next day, 11:00**      | The score is agreed from what people reported, ratings move, badges are handed out, and the match report goes to the group — and holds the pin until the next poll on Sunday, because it is what everybody argues about for the next two days.                                                                                 |
| **Sun 09:00**            | The season table goes up, once a week and unpinned. Nothing is posted until a game has actually produced a result — a table where everyone is still on the 65 they started with is a list of names, not a standing.                                                                                                            |

Once a year, on 30 December at 10:00, the group gets the year as an album of five pictures:
the numbers, the player of the season (whoever tops the table), the honours, the night of
the year and the final standings. A message under it has three buttons: vote (goal of the
year, most improved, first pick), see your own year, and call next year's winner. Answers
are private. The results go up on 2 January.

A season is a calendar year. The new one opens by itself on 1 January: the table starts
empty and ratings carry over.

Only the first two rows and the last are fixed to a weekday. Everything else works out for itself
whether today is the day, by reading the fixture — which is what lets the night move
without a redeploy.

There is one pin and it moves with the week: the night poll, the squad list, the team
sheet, the questionnaire, the result. Whatever is at the top of the chat is the thing
to do next, and the bot clears the board before every handover — a pin that is usually
about a game five days gone is one people stop reading, and then they miss the week it
mattered.

## The commands

| Command                                 | What it does                                                                                                                             |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `/next`                                 | Who's playing the next game                                                                                                              |
| `/where`                                | Where it is — or `/where Sea Point <maps link>` to move it                                                                               |
| `/game sat 4pm`                         | Put a game on any day. No vote, no permission                                                                                            |
| `/bring Dave`                           | Bring a mate who isn't on Telegram. They count and go on the team sheet                                                                  |
| `/off it's pouring`                     | You're out and the group is asked. Not a cancel button — nobody has one                                                                  |
| `/name Daniel G.`                       | Be called what you want. `/emoji 🦖` changes the picture beside it                                                                       |
| `/me`, `/table`, `/leaders`, `/records` | Your card, the season table, the leaderboards, the hall of fame. Asked for, so answered only to you — the group gets the table on Sunday |

## What it does

- **Ephemeral messages.** Most "just for you" moments happen in the group but are
  visible only to one person — the welcome, your RSVP confirmation, your player card,
  the season table when you ask for it, the post-match questionnaire. No DM clutter, no chat clutter, and nothing that
  depends on somebody having messaged the bot first, which a bot cannot ask them to do.
- **Rendered images.** FIFA-style player cards, the season table, the team sheet and
  the match report are drawn server-side with `next/og` and posted as pictures.
- **A Mini App.** Tap the menu button in Telegram and the league opens in-chat. No
  login screen — the signed `initData` Telegram hands the page _is_ the login.
- **Inline mode.** Type `@yourbot table` in any chat at all, including ones the bot
  has never been added to, and drop the league table into the conversation.
- **A website.** League table, player profiles with every game they've played,
  fixtures, match reports and an all-time hall of fame.

## Running it locally

You need Docker (for Postgres), Node 20+ and pnpm.

```bash
pnpm install
cp .env.example .env.local     # the local connection string is already correct
pnpm pg:setup                  # starts Postgres, applies migrations, seeds a season
pnpm dev
```

Then open <http://localhost:3000>. The seed gives you sixteen players and four played
Wednesdays, so the table and the cards have something real in them.

There is **no bot token needed**. With `TELEGRAM_BOT_TOKEN` unset every outbound
Telegram call is written to the database instead of being sent, and
<http://localhost:3000/dev/telegram> renders those calls as a working fake Telegram
chat — including ephemeral messages, which you can only otherwise see by being the one
person allowed to. Switch viewer with the picker at the top to prove it.

To watch a whole week go by in thirty seconds, with `pnpm dev` running in another
terminal:

```bash
pnpm mock:week
```

Tuesday's poll, the squad answering it, the nudge, the teams going up, the
questionnaire and Thursday's settlement — the same cron routes Vercel calls and the
same handler the Telegram webhook feeds, in the order the real week runs them. The
RSVPs go in as genuine `callback_query` updates, so what you read afterwards is the
behaviour rather than a description of it. It finishes by printing the score, the
team sizes and the rating gap.

Then open <http://localhost:3000/dev/telegram> and read the chat, and
<http://localhost:3000/table> to see the week land in the table. Start over with
`pnpm pg:setup && pnpm mock:week`.

One thing in there is theatre, and it has to be: the poll opens the _next_ fixture,
which is days away, while the questionnaire and the settlement are both gated on
kickoff having passed — settlement deliberately refuses a fixture less than twelve
hours old so everyone has had a night to answer. So the script moves kickoff back to
last night before the whistle-to-Thursday half of the week. Drive the routes by hand
without doing that and the questionnaire creates nothing and the fixture stays
`locked`, with nothing anywhere explaining why.

## Checking it

```bash
pnpm verify      # lint + typecheck + unit tests + build. The gate for every commit.
pnpm e2e         # Playwright, against a production build
```

Two scripts check things a unit test structurally cannot, against a running dev server:

```bash
node scripts/check-site.mjs           # every page renders; no Telegram id is ever in the HTML
node scripts/check-miniapp-login.mjs  # signed initData is accepted, tampered initData is not
```

**`pnpm e2e` and `pnpm dev` cannot run at the same time** — Next 16 refuses a second
dev server in the same directory whatever port you give it. Stop the dev server first.

## Deploying

See [`docs/DEPLOY.md`](docs/DEPLOY.md). Short version: push to Vercel, set the
environment variables, point BotFather at it, and `POST /api/admin/register`.

Migrations are not a deployment step — the Vercel build command runs them, so every
deployment migrates the database it was handed: production on a merge to `main`, and
its own Neon branch on a pull request. [`docs/CICD.md`](docs/CICD.md) explains the
pipeline, the one toggle it depends on, and what CI refuses to let through.

## How it is put together

```
domain/      Pure logic, no database and no network. Squad and waitlist, team
             balancing, the rating engine, score consensus, badges, leaderboards,
             records, and the settlement that ties them together.
lib/bot/     What the group actually reads: message wording, the questionnaire state
             machine, the update router, inline mode.
lib/og/      The rendered images.
lib/auth/    Telegram as the only identity. initData verification, OIDC web login,
             and a signed session cookie.
lib/db/      The schema, and the two handles: db() writes as the owner, readPublic()
             reads as web_reader inside a transaction.
lib/repo/    The database boundary. Everything above this line is testable without one.
lib/public/  What the website reads — as web_reader, so it *cannot* see a Telegram
             identifier even by mistake.
app/         Routes: the site, the Mini App, the webhook, the crons, the images.
drizzle/     Migrations, hand-written SQL, applied with pnpm drizzle:migrate.
db/          The development seed.
```

Two rules worth knowing before changing anything:

1. **There are no positions.** Everyone plays everywhere and the keeper rotates. Saves
   are a statistic because anybody might end up in goal, not because anybody is a
   goalkeeper.
2. **The public surface is a set of curated views, enforced by Postgres.** The server
   connects as the owning role and does every write; every page read runs inside a
   transaction that has dropped into `web_reader`, which holds `SELECT` on those views
   and nothing else. A page that reached for a base table would be refused, so "the
   site cannot show a Telegram id" is a property of the database rather than a habit.
   `web_reader` is NOLOGIN and has no password — there is one connection string for
   the whole app.
