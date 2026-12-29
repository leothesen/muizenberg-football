-- The end-of-year review, and the votes under it.
--
-- One row per year. It is what stops the album going out twice, it remembers which
-- season the "My 2026" button is about once a new one has started, and `closed_at`
-- is what shuts the vote.
create table public.year_reviews (
  year smallint primary key,
  season_id uuid not null references public.seasons (id) on delete cascade,
  chat_id bigint not null,

  -- The message with the buttons. Null until it has been sent.
  message_id bigint,

  closed_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.year_votes (
  year smallint not null references public.year_reviews (year) on delete cascade,

  -- Not an enum, like night_votes.night: the list lives in domain/year-review.ts.
  question text not null,

  voter_id uuid not null references public.players (id) on delete cascade,
  choice_id uuid not null references public.players (id) on delete cascade,
  created_at timestamptz not null default now(),

  -- One answer each. Answering again changes it.
  primary key (year, question, voter_id)
);

-- How somebody voted is nobody else's business, least of all the website's.
alter table public.year_reviews enable row level security;
alter table public.year_votes enable row level security;
revoke all on public.year_reviews from web_reader;
revoke all on public.year_votes from web_reader;
