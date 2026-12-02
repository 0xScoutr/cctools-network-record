-- The history of featured_asset_rewards_cc, the series schema 1.1.0 of the open record adds (sql/schema-1.1.0.sql,
-- src/open-record/contract.ts ADDED_SERIES), for a database that already holds days whose issuance_cc went final under
-- schema 1.0.0. A database that starts on 1.1.0 never needs it.
--
-- On such a day finalize never writes the added series (src/scan-record/finalize.ts reports it as unexplained) and
-- publishRecord renders nothing while one is left (src/open-record/publish.ts daysAwaitingAddedSeries): this script is
-- the one writer of those days, once, and every one of them shows the series as a measured 0 written as a revision of
-- that day. It is the CCTools deployment's own history script, the same code; "migration 00557" in its messages is
-- sql/schema-1.1.0.sql here.
--
-- Run it after sql/schema-1.1.0.sql is applied and the 1.1.0 code is in place, outside the jobs' minutes (finalize at
-- :35, render at :40, the snapshot backfill in the early hours, as the README schedules them). One DO block, a DRY RUN
-- by default: it ends by raising an error, so Postgres rolls back everything it did whatever the client does, and the
-- report travels in the notices and the error message. For the run that writes, change v_apply to true; a guard that
-- fails raises and the whole block rolls back. Running it again finds no day to write and changes nothing.
--
-- Per target day (on or after 2026-03-26, the record's first date; issuance_cc final; no featured_asset_rewards_cc row):
--   issuance_cc with a value  every round from first_round to last_round is stored with its split and a
--                             featured_asset_rewards_cc of 0, and issuance_cc equals the sum of the other seven
--                             categories; then a final null row, filled by revise_network_record() as a backfill of 0
--                             with issuance_cc's method, source host and as_of (the same rounds, read once).
--   issuance_cc null          the day's rounds were not all captured (round_missed): a final null row with issuance_cc's
--                             open gaps copied as they are (detected_at included; never a withdrawal), so whatever
--                             fills the other categories later fills this one too.
-- A day whose issuance is not final yet is finalize's: it writes the series with the rest of the split.
--
-- Point of no return: once this has written, 1.0.0 code cannot render the record (its seriesDef throws on these
-- revisions), so a rollback goes forward, never back to 1.0.0.
--
-- Pinned by src/open-record/__tests__/migration-contract.test.ts.


do $history$
declare
  -- Set to true only for the run that writes.
  v_apply      constant boolean := false;
  v_series     constant text := 'featured_asset_rewards_cc';
  v_reason     constant text :=
    'Schema 1.1.0 added featured_asset_rewards_cc (CIP-0104 featured-asset rewards, Splice 0.10.x). No round of this day carries them: a measured 0.';
  v_categories constant text[] := array[
    'app_rewards_cc', 'validator_rewards_cc', 'sv_rewards_cc', 'dev_fund_cc',
    'faucet_rewards_cc', 'unfeatured_app_rewards_cc', 'unclaimed_rewards_cc'];
  v_minute     integer := extract(minute from now() at time zone 'utc');
  v_hhmm       integer := extract(hour from now() at time zone 'utc') * 100 + v_minute;
  v_filled     integer;
  v_day        date;
  v_issuance   public.network_record_values%rowtype;
  v_first      numeric;
  v_last       numeric;
  v_rounds     numeric;
  v_stored     integer;
  v_nonzero    integer;
  v_cats       integer;
  v_sum        numeric;
  v_gaps       integer;
  v_zeros      integer := 0;
  v_gap_days   integer := 0;
  v_gap_list   text[] := '{}';
  v_rev        integer;
begin
  -- finalize runs at :35 and render at :40; the backfill holds the finalize lock in the early hours.
  if v_minute between 30 and 44 or v_hhmm between 150 and 610 then
    raise exception 'not now (% UTC): run outside minutes :30 to :44 and outside 01:50 to 06:10 UTC', to_char(now() at time zone 'utc', 'HH24:MI');
  end if;
  if not exists (
       select 1 from information_schema.columns
        where table_schema = 'public' and table_name = 'network_record_rounds' and column_name = v_series
     ) then
    raise exception 'migration 00557 is not applied: network_record_rounds has no % column', v_series;
  end if;

  -- 1. The rounds a pre-1.1.0 collector stored after sql/schema-1.1.0.sql, with the column null: the same idempotent fill.
  update public.network_record_rounds
     set featured_asset_rewards_cc = round(
           coalesce((split #>> '{summary,featuredAssetCoupons}')::numeric, 0)
         * coalesce((split #>> '{rates,featuredAsset}')::numeric, 0), 20)
   where featured_asset_rewards_cc is null
     and split is not null;
  get diagnostics v_filled = row_count;

  -- 2. Every day whose issuance was published final without the series.
  for v_day in
    select v.date
      from public.network_record_values v
     where v.date >= date '2026-03-26'
       and v.series = 'issuance_cc'
       and v.status = 'final'
       and not exists (
             select 1 from public.network_record_values n
              where n.date = v.date and n.series = v_series)
     order by v.date
  loop
    select * into v_issuance from public.network_record_values where date = v_day and series = 'issuance_cc';

    if v_issuance.value is not null then
      select value into v_first from public.network_record_values where date = v_day and series = 'first_round';
      select value into v_last from public.network_record_values where date = v_day and series = 'last_round';
      select value into v_rounds from public.network_record_values where date = v_day and series = 'rounds';
      if v_first is null or v_last is null or v_rounds is null or v_last - v_first + 1 <> v_rounds then
        raise exception '% has issuance_cc % but no consistent round range (first %, last %, rounds %)',
          v_day, v_issuance.value, v_first, v_last, v_rounds;
      end if;
      select count(*) filter (where split is not null and featured_asset_rewards_cc is not null),
             count(*) filter (where featured_asset_rewards_cc is distinct from 0)
        into v_stored, v_nonzero
        from public.network_record_rounds
       where round between v_first and v_last;
      if v_stored <> v_rounds then
        raise exception '% has % rounds but % are stored with a split and the column', v_day, v_rounds, v_stored;
      end if;
      if v_nonzero <> 0 then
        raise exception '% has % rounds whose featured_asset_rewards_cc is not 0: not a measured 0', v_day, v_nonzero;
      end if;
      select count(*) filter (where value is not null and status = 'final'), sum(value)
        into v_cats, v_sum
        from public.network_record_values
       where date = v_day and series = any (v_categories);
      if v_cats <> 7 or v_sum <> v_issuance.value then
        raise exception '% issuance_cc % is not the sum of its seven final categories (% of them, sum %)',
          v_day, v_issuance.value, v_cats, v_sum;
      end if;
      if v_issuance.source_host is null or v_issuance.as_of is null then
        raise exception '% issuance_cc names no source host or as_of', v_day;
      end if;

      insert into public.network_record_values (date, series, value, status, source_host, method, as_of, finalized_at)
      values (v_day, v_series, null, 'final', null, v_issuance.method, null, now());
      v_rev := public.revise_network_record(
        v_day, v_series, 0, 'backfill', v_reason, v_issuance.method, v_issuance.source_host, v_issuance.as_of);
      if v_rev <> 1 then
        raise exception '% revision is %, expected 1', v_day, v_rev;
      end if;
      v_zeros := v_zeros + 1;
    else
      insert into public.network_record_values (date, series, value, status, source_host, method, as_of, finalized_at)
      values (v_day, v_series, null, 'final', null, v_issuance.method, null, now());
      insert into public.network_record_gaps (date, series, reason_code, reason, status, detected_at, evidence_url)
      select date, v_series, reason_code, reason, status, detected_at, evidence_url
        from public.network_record_gaps
       where date = v_day and series = 'issuance_cc' and resolved_at is null and reason_code <> 'withdrawn';
      get diagnostics v_gaps = row_count;
      if v_gaps = 0 then
        raise exception '% issuance_cc is a final null with no open gap to copy', v_day;
      end if;
      v_gap_days := v_gap_days + 1;
      v_gap_list := v_gap_list || v_day::text;
    end if;
  end loop;

  raise notice 'rounds filled: %', v_filled;
  raise notice 'days written as a measured 0 (revision 1): %', v_zeros;
  raise notice 'days with issuance_cc''s gap copied: % (%)', v_gap_days, array_to_string(v_gap_list, ', ');

  if not v_apply then
    raise exception 'DRY RUN (rolled back): % zeros, % gap days, % rounds filled', v_zeros, v_gap_days, v_filled;
  end if;
end
$history$;
