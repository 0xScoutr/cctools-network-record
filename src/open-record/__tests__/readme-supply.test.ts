import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The README's supply paragraph says what the record does on any day it is read: the days before 2026-09-02 are filled
 * only once the import's check passes, so it names the two overlap days and never reads as done before the import.
 */
const README = readFileSync(join(__dirname, "..", "..", "..", "README.md"), "utf8").replace(/\r\n/g, "\n").replace(/\n\s*/g, " ");

describe("README, supply before 2026-09-02", () => {
  it("names the overlap days, the end-of-day snapshot and the DSO-signed holdings, and is true before the import", () => {
    expect(README).toContain("the sums for 2026-09-02 and 2026-09-03 equal the registry's own readings of those days");
    expect(README).toContain("each end-of-day (D+1 00:00Z) ACS snapshot");
    expect(README).toContain("`initialAmount` of every DSO-signed `Amulet` and `LockedAmulet`");
    expect(README).toContain("until a day is imported it stays empty, with its reason");
    expect(README).not.toContain("fills its days");
  });
});
