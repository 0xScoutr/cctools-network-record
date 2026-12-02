/**
 * The offline verify over the recorded day in fixtures/verify: the published
 * files as served, and the Scan answers the online run read, replayed through
 * the same Scan client. No network.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ADDED_SERIES, SERIES_NAMES, type SeriesName } from "../../open-record/contract";
import { configureScan } from "../../runtime/scan-settings";
import { liveScanApi } from "../../scan-record/scan-client";
import { dirPublished, type PublishedSource } from "../published";
import { readTape, replayFetch, VERIFY_SCAN_CLASS } from "../tape";
import { verifyDay } from "../verify";
import { renderedNow } from "./helpers/rendered-now";

const DIR = join(process.cwd(), "fixtures", "verify", "2026-10-25");
const meta = JSON.parse(readFileSync(join(DIR, "meta.json"), "utf-8")) as {
  date: string;
  recorded_at: string;
  scan_host: string;
  migration_id_arg: number | null;
};

async function run(published: PublishedSource) {
  const replay = replayFetch(await readTape(join(DIR, "scan-tape.jsonl")));
  configureScan({ hosts: [meta.scan_host], fetch: replay });
  const report = await verifyDay({
    date: meta.date,
    published,
    scan: liveScanApi(VERIFY_SCAN_CLASS),
    migrationId: meta.migration_id_arg ?? undefined,
    now: new Date(meta.recorded_at),
  });
  return { report, replay };
}

afterEach(() => {
  configureScan({});
});

describe("the offline verify of the recorded day", () => {
  it("passes: the files are the served ones, re-derive from the recorded Scan answers, and say which schema rendered them", async () => {
    const { report, replay } = await run(dirPublished(DIR));
    expect(report.checks.filter((c) => c.status === "fail")).toEqual([]);
    expect(report.passed).toBe(true);
    expect(replay.unused()).toBe(0);
    for (const c of report.checks.filter((x) => x.part === "files")) expect(c.status, c.name).toBe("ok");
    // The day was recorded under schema 1.0.0. The files 1.1.0 renders the same (the rows) are compared byte for
    // byte; every other one differs at least by its version or the added series, which is a warning naming both.
    const render = report.checks.filter((x) => x.part === "render");
    expect(render.filter((c) => c.status === "ok").map((c) => c.name)).toEqual(["values.csv", "revisions.csv"]);
    for (const c of render.filter((x) => x.status !== "ok")) {
      expect(c.status, c.name).toBe("warn");
      expect(c.detail, c.name).toContain("published under schema 1.0.0 and rendered under 1.1.0");
    }
    // Every value Scan can serve again is re-derived from it; the two supply
    // series are reported apart, as inputs (supply_cc) and arithmetic on them,
    // and a series 1.0.0 did not have apart again, with what Scan gives for it.
    const supply = ["supply_cc", "net_supply_change_cc"];
    const scan = report.checks.filter((x) => x.part === "scan" && (SERIES_NAMES as readonly string[]).includes(x.name));
    expect(scan.map((c) => c.name).sort()).toEqual(SERIES_NAMES.filter((s) => !supply.includes(s)).sort());
    for (const c of scan.filter((x) => !ADDED_SERIES.includes(x.name as SeriesName))) expect(c.status, c.name).toBe("ok");
    expect(scan.find((c) => c.name === "featured_asset_rewards_cc")).toMatchObject({
      status: "info",
      detail: "not in schema 1.0.0, which the day file was published under; re-derived 0.0000000000",
    });
    expect(report.checks.filter((x) => x.part === "supply").map((c) => [c.name, c.status])).toEqual([
      ["supply_cc", "info"],
      ["net_supply_change_cc", "ok"],
    ]);
  });

  it("fails a day file whose value was changed after it was served", async () => {
    const real = dirPublished(DIR);
    const day = `days/${meta.date}.json`;
    // The day file as this code renders the recorded rows, so its render check compares under one schema version.
    const current = await renderedNow(real, meta.date, day);
    const tampered: PublishedSource = {
      origin: real.origin,
      async get(path) {
        const f = await real.get(path);
        if (!f || path !== day) return f;
        const doc = JSON.parse(current);
        doc.values.app_rewards_cc.value = "15688736.6819201123";
        return { ...f, body: `${JSON.stringify(doc, null, 2)}\n` };
      },
    };
    const { report } = await run(tampered);
    expect(report.passed).toBe(false);
    const failed = report.checks.filter((c) => c.status === "fail").map((c) => `${c.part}:${c.name}`);
    expect(failed).toEqual(expect.arrayContaining([`files:${day}`, `render:${day}`, "scan:app_rewards_cc"]));
  });
});
