/**
 * The verify renders the record again from its published rows, whose times
 * are at whole seconds: rows stored milliseconds apart inside one second must
 * render back to the bytes that were published.
 */
import { describe, expect, it } from "vitest";
import { fullDay, gapRow, revisionRow } from "../../open-record/__tests__/helpers/rows";
import { RECORD_FIRST_DATE } from "../../open-record/contract";
import { buildModel, renderGapsCsv, renderRevisionsCsv, renderValuesCsv } from "../../open-record/render";
import { gapRows, revisionRows, valueRows } from "../published";

describe("the published rows", () => {
  it("render back to the same revisions.csv and gaps.csv when several rows share a second", () => {
    const day = RECORD_FIRST_DATE;
    // One second of a backfill: series written in an order of their own, milliseconds apart.
    const series = ["validator_rewards_cc", "sv_rewards_cc", "app_rewards_cc", "dev_fund_cc", "issuance_cc"] as const;
    const revisions = series.map((s, i) => revisionRow(day, s, `2026-11-24T02:02:03.${100 + i * 150}+00:00`));
    const gaps = [
      gapRow(day, "supply_cc", { status: "resolved", detected_at: "2026-10-07T00:35:00.900+00:00", resolved_at: "2026-10-07T01:35:00+00:00" }),
      gapRow(day, "supply_cc", { status: "resolved", detected_at: "2026-10-07T00:35:00.100+00:00", resolved_at: "2026-10-07T03:35:00+00:00" }),
    ];
    const model = buildModel(fullDay(day), gaps, revisions);
    const published = { values: renderValuesCsv(model).body, gaps: renderGapsCsv(model).body, revisions: renderRevisionsCsv(model).body };
    const again = buildModel(valueRows(published.values), gapRows(published.gaps), revisionRows(published.revisions));
    expect(renderRevisionsCsv(again).body).toBe(published.revisions);
    expect(renderGapsCsv(again).body).toBe(published.gaps);
  });
});
