# cctools-network-record

The code that produces the **CCTools daily record of the Canton Network**, and a
`verify` command that lets anyone check a published day against public Scan.
CCTools runs its own copy of these modules in its deployment, kept in step
with this package by the checks in [docs/drift-check.md](docs/drift-check.md)
(one of them not applied yet), which also says what those checks do not
prove.

The record is one row per UTC day of network state: mining rounds, issuance by
category, supply, the Super Validators' reference price, Super Validators,
featured apps and validator licenses. It is published as keyless files under
CC BY 4.0:

| File | What it holds |
|---|---|
| [daily.csv](https://api.cctools.network/api/open/network-record/v1/daily.csv), [daily.json](https://api.cctools.network/api/open/network-record/v1/daily.json) | one row per day, every series |
| [values.csv](https://api.cctools.network/api/open/network-record/v1/values.csv) | one row per day and series, with its source host, method and as-of time |
| [gaps.csv](https://api.cctools.network/api/open/network-record/v1/gaps.csv) | why each empty value is empty |
| [revisions.csv](https://api.cctools.network/api/open/network-record/v1/revisions.csv) | every change to a value after it became final |
| `days/YYYY-MM-DD.json` | one day, with its citation ([example](https://api.cctools.network/api/open/network-record/v1/days/2026-10-25.json)) |
| [datapackage.json](https://api.cctools.network/api/open/network-record/v1/datapackage.json) | Frictionless Data Package: fields, units, license, sources |
| [methodology.json](https://api.cctools.network/api/open/network-record/v1/methodology.json) | the methodology, rendered from the same code |
| [status.json](https://api.cctools.network/api/open/network-record/v1/status.json) | freshness; the sha256 of every file above but the day files, for each of the last 24 generations; the day files' count and first and last dates (a day file is served with the sha256 of its uncompressed body as its ETag, which the edge may mark weak, `W/`) |

The human-readable record is at <https://cctools.network/network>.

## What this repository contains

```
src/scan-record/   reading Scan and turning it into a day's values
  scan-client.ts     Scan HTTP: the host list and its failover, /v2/updates, /v2/state/acs (v0 as fallback), shape checks
  scan-budget.ts     one call budget per Scan host, and one for every Super Validator Scan: spacing, the shared 429 gate
  scan-dial.ts       how a call leaves: a plain fetch, or the forward SCAN_FORWARD_PORTS names for its host
  rounds.ts          StartIssuing captures and each round's issuance split
  acs.ts, snapshot.ts the ACS snapshot series at D+1 00:00:00Z
  collector.ts       forward collection every five minutes, with targeted repair
  backfill.ts        snapshot reads for past days, and the license completion pass
  supply.ts          the registry supply readings supply_cc is read from, every 15 minutes
  day-values.ts      one day computed from raw inputs, with every sanity gate
  finalize.ts        the single writer of values and gaps: provisional, final, revisions
  health.ts          the alarm latches around those jobs
src/open-record/   the published files
  contract.ts        every published name, unit, column, reason code and file
  render.ts, day-file.ts, datapackage.ts, methodology.ts, publish.ts, serve.ts
src/adapters/      storage: Postgres reference, in-memory, Supabase, a file directory
src/runtime/       the seams a deployment plugs into: shared state, alerts, Scan settings
src/verify/        the verify command
sql/               the schema and its 1.1.0 addition, its live check, and the supply table of the reference adapter
fixtures/verify/   one published day and the Scan answers that re-derive it, for offline runs
scripts/supabase/  the one-time 1.1.0 history of a database with days final under 1.0.0
```

## How a day is collected

A day is a UTC day D: `[D 00:00:00Z, D+1 00:00:00Z)`.

* **Rounds.** A mining round belongs to day D when the record time of its
  `AmuletRules_MiningRound_StartIssuing` exercise falls in D. `last_round(D)` is
  the highest `IssuingMiningRound` in the ACS snapshot at D+1 00:00:00Z, and
  `first_round(D)` is the previous day's `last_round + 1`. Both are published so
  anyone can recompute a day.
* **Issuance by category** is read from each round's StartIssuing exercise:
  the coupon totals of its `summary` times the per-coupon rates of the
  `IssuingMiningRound` it creates, and the `UnclaimedReward` and
  `UnclaimedDevelopmentFundCoupon` it creates, each read from its own event,
  never as a remainder. Amounts are exact decimals (BigInt at 20 places,
  published at 10). Every round must add up to the issuance its own config
  schedules (`amuletToIssuePerYear x tickDuration / 365 days`) within the
  rounding of its rates.
* **Snapshot series** (Super Validators, voting threshold, featured apps,
  validator licenses, the reference price) come from the one ACS snapshot at
  D+1 00:00:00Z, read from a single Scan host.
* **Supply** is the Scan token registry's `totalSupply` whose
  `totalSupplyAsOf` is exactly D+1 00:00:00Z. The registry serves only its
  current reading, so `supply.ts` reads it every 15 minutes and stores every
  distinct reading (`network_record_supply`); a day whose end was not read
  while it was current keeps `supply_cc` empty, with its reason. Splice
  computes that `totalSupply` from the ACS snapshot itself: the
  `initialAmount` of every DSO-signed `Amulet` and `LockedAmulet`. For the
  days before 2026-09-02 the CCTools deployment can read the same sum from
  each end-of-day (D+1 00:00Z) ACS snapshot. Those days are published only
  once the sums for 2026-09-02 and 2026-09-03 equal the registry's own
  readings of those days; until a day is imported it stays empty, with its
  reason. The Supabase adapter reads those sums from the operator's
  `scan_state_supply_days` where no registry reading exists.

The collectors write raw inputs only (`network_record_rounds`,
`network_record_snapshots`, `network_record_supply`). `finalize.ts` is the
single writer of the published values: a value is provisional until D+1 02:00
UTC, then final, and the day is promised final by D+1 03:00 UTC. A value that fails a sanity gate
(a round count outside 120 to 160, rounds that do not follow the previous day,
a count that moves more than 20% in a day, a round whose split does not add up)
is held provisional and alarmed, never published as a confident number. An
empty value always has a reason in `gaps.csv`. A final value changes only
through `revise_network_record()`, which logs the change in `revisions.csv`;
the schema enforces it.

## Which Scan the record reads

The Scan hosts are a setting, `SCAN_RECORD_HOSTS`: ordered, comma-separated
https URLs, `https://api.cantonnodes.com` when unset. A Super Validator's
entry ends in `/api/scan`, where its Scan is served
(`https://scan.<node>.global.canton.network.<operator>/api/scan`), and
carries no port. A call asks one host at a time and goes on to the next when
that host refuses, fails, times out or, on a Super Validator, answers anything
but a 200 (one whose snapshots lag answers 404 for a day another holds).
The daily ACS snapshot waits for a Super Validator: until 00:30 UTC
(`snapshot.ts`: `SNAPSHOT_MIRROR_AFTER_MINUTES`) it is asked of the Super
Validators in the list alone, since a public host can hold it some minutes
before they do, and from 00:30 of the whole list, so the day still has its
row before finalize runs at :35. A list with no Super Validator is asked whole
at any time.
Every value names the host that served it, and every host it rests on when
there are more (`source_host` is then comma separated): the rounds of a day
read from two hosts, `first_round` and `rounds` with the previous day's
snapshot when the range came from the two snapshots, and
`net_supply_change_cc` with both supply readings. A day file
whose values name only api.cantonnodes.com keeps the words it was published
with; a file whose values name another host says the data is derived from
Canton Scan data instead of from Scan data served publicly by a Super
Validator, since a Super Validator's Scan is not public.

That Scan answers only the IPs on its allowlist, and the IP admitted can be a
validator node's rather than that of the machine that runs the record. A host
named in `SCAN_FORWARD_PORTS` (`host=port,...`) is dialled at that port on the
loopback, where a forward through the node listens. TLS stays end to end with
the Super Validator, and no error names the forward's port. Every Super
Validator Scan shares one budget (`scan-budget.ts`), whichever is asked and by
whichever job, because a ban earned there would cost the node:

* one request at a time, across every worker sharing the state;
* at least 2 s between starts (`SCAN_RECORD_SV_SPACING_MS` can raise it,
  never lower it);
* the first 429 from any of them closes all of them for an hour, a second
  within a week of the first for 6 hours, any later one for 24 hours (a longer
  `Retry-After` wins), and the call goes on to the next host in the list;
* a host that fails any other way is left out alone, for a minute.

With a Super Validator in the list, the supply collector reads the registry
along the same list, at the root of each host, and passes over a Super
Validator whose reading is more than four hours old; with none, it reads the
first host's `/registry/metadata/v1`. A Super Validator's registry is read in
the same budget, never retried, also when it is named on its own
(`registryBaseUrl`). A deployment that lists Super Validators can page when the record
has read another host for half an hour (`health.ts`: `SCAN_SOURCE_HEALTH`,
fed by `scanSourceOutcomes` with `lastScanSource` and `scanGateUntil`).

## Verify a published day

Requires Node 22, the version CI runs, and pnpm (`package.json` pins its
version; `corepack enable` installs it).

```sh
pnpm install
pnpm verify --date 2026-10-25
```

The command reads the published files and checks three things:

1. **Files.** Every file read has the sha256 that `status.json` lists for it
   (a day file: the ETag it was served with), so what was checked is what is
   served.
2. **Render.** Rendered again by this package's code from the published rows
   (`values.csv`, `gaps.csv`, `revisions.csv`), every file is byte for byte
   the published one. `methodology.json` and `datapackage.json` also carry
   prose rendered from the code, which a published copy can predate until the
   next render: when one of them differs, what it states about the data (the
   source hosts, each series' first date, method versions, fields and units,
   reason codes) must still be the same, or the check fails; a difference in
   the prose alone is a warning. A file published under another schema
   version than this package renders (`schema_version`; the recorded day
   below is 1.0.0, this code 1.1.0) cannot come back byte for byte: a
   difference in it is a warning that names both versions, so `--strict`
   fails it. `values.csv` and `revisions.csv` are compared under any version.
3. **Scan.** The day is re-derived from public Scan with the collector's own
   code: the ACS snapshots at D 00:00:00Z and D+1 00:00:00Z, then the
   StartIssuing exercise of every round from `first_round` to `last_round`,
   found on `/v2/updates`, then `computeDay`. Every published value must equal
   the re-derived one, and so must its as-of time. A series the day file's
   schema version does not have is a note, with its re-derived value.

Scan's registry serves only the current supply, so a past day's `supply_cc`
cannot be read again from it (summing the day's snapshot, as the deployment
does before 2026-09-02, is not part of this command): the command takes it
from the published file and says so, and `net_supply_change_cc` is recomputed from the published supply of D
and D-1. The report lists both in a section of their own after the Scan
section, so the Scan section counts only values re-derived from Scan.

The default Scan host is `https://api.cantonnodes.com`, the public host the
record read alone through 2026-11-06 (every value names its host). It rate
limits per client IP, so
the command spaces its requests (`--spacing-ms`, default 20000, 20 s) and
waits out a 429. Re-deriving one day takes about 215 requests (for
2026-10-25: the migration id, 8 ACS pages and 206 `/v2/updates` pages), so a
run takes at least 71 minutes at the default spacing (214 intervals of 20 s). The default comes from
the run that recorded 2026-10-25: at the earlier spacing of 6.5 s, its 215
requests needed 23 minutes of spacing but took 76 minutes (about 2.8 a
minute), so about 53 minutes went to waiting out 429s. That rate was measured
on that run; the host publishes no limit. Any other Scan that serves the
Splice Scan API can be named with `--scan-host`, with a shorter
`--spacing-ms` if it allows more.

`--scan-host` can name a Super Validator's Scan, which answers only the IPs on
its allowlist (through a forward named in `SCAN_FORWARD_PORTS`, when that is
how the IP is reached). The command then keeps the Super Validators' budget
above: one request at a time, at least 2 s between starts, and nothing
retried, so a 429, or any other failure, ends the run. That budget lives in
the command's own
process, so run it where nothing else reads those Scans from the same IP.

### Offline

```sh
pnpm verify:offline
# the same as
pnpm verify --offline fixtures/verify/2026-10-25
```

`--record DIR` keeps everything an online run read: the published files at
their paths with the headers they were served with, and a tape of the Scan
answers (`scan-tape.jsonl`). `--offline DIR` repeats the same checks over
them, with the same Scan client code and no network. The tape keeps what the
derivation reads and states what it left out:

* Scan's answer for the current migration id, and the ACS pages of
  `DsoRules`, `OpenMiningRound` and `IssuingMiningRound`, as served. These
  name the DSO, the Super Validators and the synchronizer, which Scan
  publishes for governance;
* ACS pages of `FeaturedAppRight` and `ValidatorLicense`, which the record only
  counts, with every event reduced to its contract id, template id, package
  name and creation time: its `create_arguments` are emptied, and its
  signatories, observers and every other field are left out. Those name
  validator and app operators and carry the contact e-mail each validator
  registered, which a repository should not republish. The entry keeps the
  event count and the sha256 of the page re-serialized as compact JSON
  (`json_sha256`), not of the bytes as served;
* `/v2/updates` pages with each transaction that holds a StartIssuing
  exercise, unmodified (they name the DSO and the Super Validators), and the
  page's last transaction reduced to its `update_id`, `migration_id` and
  `record_time` (where the page ends). The entry keeps how many transactions
  the page had and the sha256 of the body as served.

A tape recorded against a Super Validator replays through that host's budget
too, at least 2 s a request, so record fixtures against a public host.

A test reads the recorded tape and fails if it holds an e-mail address
anywhere, or if an event of a counted-only page keeps any field beyond those
four and its emptied arguments. It does not look for parties in the other
pages, which keep the ones Scan serves there.

Other options: `--skip-scan` (files and render only), `--migration-id N`
(the synchronizer migration the day's snapshots were taken under; default
the current one), `--strict` (warnings fail too), `--json`.

## Run the pipeline

The jobs take a `RecordStore` and a `ScanApi`. `examples/run-pipeline.ts` runs
each of them once against a local Postgres; run it from the repository root
with `pnpm exec tsx examples/run-pipeline.ts`:

```ts
// One pass of the record's jobs against a local Postgres: the schema, the
// round collector, the supply collector, finalize, and the render into out/.
// Run it from the repository root. On a schedule, never let two runs overlap:
// the module locks are the caller's and this example takes none, so wrap it
// in flock or a similar lock, since both runs would open .record-db/:
//
//   pnpm exec tsx examples/run-pipeline.ts
//
// It reads public Scan (SCAN_RECORD_HOSTS, default https://api.cantonnodes.com)
// and keeps the database in .record-db/, so each run continues the last one.
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite"; // or a node-postgres Pool
import { directoryFileCache } from "../src/adapters/directory-file-cache";
import { postgresRecordReader, postgresRecordStore, postgresSupplyWriter, type SqlClient } from "../src/adapters/postgres-store";
import { publishRecord } from "../src/open-record/publish";
import { COLLECTOR_LOCK, runForwardCollection } from "../src/scan-record/collector";
import { ROUND_TOTALS_SERIES_VERIFIED } from "../src/scan-record/config";
import { runFinalize } from "../src/scan-record/finalize";
import { liveScanApi } from "../src/scan-record/scan-client";
import { runSupplyCollection } from "../src/scan-record/supply";

const pg = await PGlite.create(".record-db");
// The schema files are idempotent, so every run applies them.
for (const file of ["plain-postgres-roles.sql", "schema.sql", "schema-1.1.0.sql", "supply.sql"]) {
  await pg.exec(readFileSync(new URL(`../sql/${file}`, import.meta.url), "utf-8"));
}
const db: SqlClient = {
  query: async (text, params) => ({ rows: (await pg.query(text, params)).rows as Record<string, unknown>[] }),
};

const store = postgresRecordStore(db);
await runForwardCollection({
  store,
  scan: liveScanApi("record"),
  now: new Date(),
  deadline: Date.now() + COLLECTOR_LOCK.holdMs - COLLECTOR_LOCK.marginMs,
});
await runSupplyCollection({ writer: postgresSupplyWriter(db) });
await runFinalize({ store, now: new Date(), roundTotalsVerified: ROUND_TOTALS_SERIES_VERIFIED });
await publishRecord({ reader: postgresRecordReader(db), cache: directoryFileCache("out"), now: new Date() });
await pg.close();
```

The schedule the record runs on: the collector every five minutes, the
supply collector every 15 minutes, finalize hourly at :35, render hourly at
:40, the snapshot backfill every five minutes from 02:00 to 06:00 UTC. On a
database of your own, apply `sql/plain-postgres-roles.sql` (not needed on
Supabase), `sql/schema.sql`, `sql/schema-1.1.0.sql` and `sql/supply.sql`
first, in that order (the example applies them on every run: they are
idempotent), then run `sql/check-schema.sql` once, which must fail with
`RECORD CHECK (rolled back): all checks ok`. A database that already holds
days whose issuance went final under schema 1.0.0 also runs
`scripts/supabase/featured-asset-history-1.1.0.sql` once, after
`sql/schema-1.1.0.sql` and the 1.1.0 code. It adds the new column to those
days as a final 0 with no revision (finalize does the same only on the days
of its window), and until it has, the render publishes nothing (`publish.ts`,
`daysAwaitingAddedSeries`). It is a dry run unless edited, and its header
says what it checks and writes.

The runtime seams default to one process: `runtime/shared-cache.ts` (the Scan
gate, the call queue, the Super Validators' one place in flight and the job
locks) and `runtime/cache-store.ts` keep
state in memory, `runtime/alerts.ts` writes alerts to the console. A
deployment with several workers plugs in shared backends.

## Tests

```sh
pnpm typecheck
pnpm test
```

The suite needs no network and no database server: Scan is stubbed or
replayed, and the Postgres tests run the real schema, its live check and the
reference adapter in an in-process Postgres (PGlite). The forward's test
starts a local TLS server, so it needs the `openssl` command, which CI's
runner has. CI runs the type check,
the tests and the offline verify on every push. A separate scheduled job,
`published-record`, needs the network: every day it verifies yesterday's
published files against this code with `--skip-scan --strict`
(`docs/drift-check.md` says what that does and does not prove).

## License

The code is licensed under the Apache License, Version 2.0 (`LICENSE`,
`NOTICE`). The published data is licensed under CC BY 4.0: it covers the
daily aggregates CCTools derives and their documentation, not the underlying
Scan data, which the Scan host serves under its own terms.

The recorded data in this repository is not covered by the Apache License:
the Scan answers (`fixtures/verify/*/scan-tape.jsonl` and
`src/**/__tests__/fixtures/`) are Scan data under the terms of the host that
served them, and the copies of published files
(`fixtures/verify/*/published/`) are the record's own, under CC BY 4.0.

Canton is a registered trademark of Digital Asset (Switzerland) GmbH. Digital
Asset is not affiliated with, and has not sponsored or endorsed, CCTools.
