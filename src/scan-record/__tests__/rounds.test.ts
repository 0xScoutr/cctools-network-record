import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dec, format, mul } from "../decimal";
import {
  categoryAmounts,
  checkRoundIssuance,
  couponTotals,
  featuredAssetRewards,
  findStartIssuing,
  issuanceTolerance,
  parseOpenAndIssuing,
  type ScanTransaction,
} from "../rounds";

const FIXTURES = join(process.cwd(), "src/scan-record/__tests__/fixtures");
const load = (name: string) => JSON.parse(readFileSync(join(FIXTURES, name), "utf-8"));
const txs = (): ScanTransaction[] => load("updates-start-issuing-114513.json").transactions;

describe("parseOpenAndIssuing", () => {
  it("reads open rounds with their price, config and tick, and issuing rounds with their creation time", () => {
    const parsed = parseOpenAndIssuing(load("open-and-issuing.json"));
    expect(parsed.open).toEqual([
      {
        round: 114683,
        contractId: "00f4057cd4439d88",
        opensAt: "2026-09-25T10:52:26.749664Z",
        amuletPrice: "0.119296",
        issuanceConfig: expect.objectContaining({ amuletToIssuePerYear: "10000000000.0" }),
        tickDurationUs: "600000000",
      },
    ]);
    expect(parsed.issuing).toEqual([
      { round: 114513, contractId: "00c98a61d34f5395", createdAt: "2026-09-24T06:06:09.707106Z" },
    ]);
  });

  it("returns empty lists for an empty or malformed body", () => {
    expect(parseOpenAndIssuing({})).toEqual({ open: [], issuing: [] });
    expect(parseOpenAndIssuing(null)).toEqual({ open: [], issuing: [] });
  });
});

describe("findStartIssuing", () => {
  it("finds the round's StartIssuing by the IssuingMiningRound it created", () => {
    const c = findStartIssuing(txs(), { contractId: "00c98a61d34f5395" });
    expect(c).toEqual({
      round: 114513,
      updateId: "1220f8518aa9",
      recordTime: "2026-09-24T06:06:09.881439Z",
      migrationId: 4,
      issuingContractId: "00c98a61d34f5395",
      summary: {
        featuredAppCoupons: "203513.6207535227",
        unfeaturedAppCoupons: "0E-10",
        validatorCoupons: "66903.7706586005",
        svRewardWeight: "3746500",
        validatorFaucetCoupons: "0",
      },
      rates: {
        featuredApp: "0.5506383526",
        unfeaturedApp: "0.5506383526",
        validator: "0.2000000000",
        sv: "0.0096487823",
        validatorFaucet: "0E-10",
      },
      unclaimed: "19153.4924508655",
      devFund: "9512.9375951294",
    });
  });

  it("finds it by round number too, and returns null for a round that is not there", () => {
    expect(findStartIssuing(txs(), { round: 114513 })?.updateId).toBe("1220f8518aa9");
    expect(findStartIssuing(txs(), { round: 999 })).toBeNull();
    expect(findStartIssuing(txs(), { contractId: "nope" })).toBeNull();
  });
});

/**
 * splice-amulet 0.1.25 (Splice 0.10.x, MainNet from 2026-12-01 14:00 UTC) adds Optionals to the StartIssuing summary
 * (Issuance.daml OpenMiningRoundSummary: optIssuancePerFeaturedAppRewardCoupon, optUnclaimedAppRewards,
 * optTotalFeaturedAssetRewardCoupons, optIssuancePerFeaturedAssetRewardCoupon) and to the IssuingMiningRound
 * (Round.daml: optIssuancePerFeaturedAssetRewardCoupon). Round 114513's real transaction with them as a dry run would
 * send them: the off-ledger rate equal to the round's own, no featured-asset coupons, and optUnclaimedAppRewards not
 * sent (null in compact_json).
 */
function startIssuingWith010Fields(): ScanTransaction[] {
  const all = txs();
  for (const tx of all) {
    for (const ev of Object.values(tx.events_by_id)) {
      if (ev.event_type === "exercised_event" && ev.choice === "AmuletRules_MiningRound_StartIssuing") {
        Object.assign((ev.choice_argument as { summary: Record<string, unknown> }).summary, {
          optIssuancePerFeaturedAppRewardCoupon: "0.5506383526",
          optUnclaimedAppRewards: null,
          optTotalFeaturedAssetRewardCoupons: "0.0000000000",
          optIssuancePerFeaturedAssetRewardCoupon: "0.0000000000",
        });
      }
      if (ev.event_type === "created_event" && String(ev.template_id).endsWith(":Splice.Round:IssuingMiningRound")) {
        (ev.create_arguments as Record<string, unknown>).optIssuancePerFeaturedAssetRewardCoupon = "0.0000000000";
      }
    }
  }
  return all;
}

describe("findStartIssuing on the Splice 0.10.x models", () => {
  it("keeps the CIP-0104 fields the SVs sent and leaves a null one off", () => {
    const c = findStartIssuing(startIssuingWith010Fields(), { round: 114513 })!;
    expect(c.summary).toEqual({
      featuredAppCoupons: "203513.6207535227",
      unfeaturedAppCoupons: "0E-10",
      validatorCoupons: "66903.7706586005",
      svRewardWeight: "3746500",
      validatorFaucetCoupons: "0",
      offLedgerFeaturedAppRate: "0.5506383526",
      featuredAssetCoupons: "0.0000000000",
    });
    expect(c.rates.featuredAsset).toBe("0.0000000000");
    expect(format(featuredAssetRewards(c)!)).toBe("0.0000000000");
    // Every category is priced exactly as before, the featured-asset one a measured 0 either way.
    const before = findStartIssuing(txs(), { round: 114513 })!;
    expect(categoryAmounts(c)).toEqual(categoryAmounts(before));
  });

  it("prices featured-asset rewards as coupons x rate, and none for a round of the older models", () => {
    expect(featuredAssetRewards(findStartIssuing(txs(), { round: 114513 })!)).toBeNull();
    const split = findStartIssuing(txs(), { round: 114513 })!;
    const withAssets = { ...split, summary: { ...split.summary, featuredAssetCoupons: "1200.5" }, rates: { ...split.rates, featuredAsset: "0.25" } };
    expect(format(featuredAssetRewards(withAssets)!)).toBe("300.1250000000");
  });
});

describe("issuance of round 114513", () => {
  const c = findStartIssuing(txs(), { round: 114513 })!;

  it("splits into the eight categories, unclaimed read from its own event, featured-asset a measured 0 before 0.10.x", () => {
    const cats = categoryAmounts(c);
    expect(Object.fromEntries(Object.entries(cats).map(([k, v]) => [k, format(v)]))).toEqual({
      app_rewards_cc: "112062.4048633809",
      validator_rewards_cc: "13380.7541317201",
      sv_rewards_cc: "36149.1628869500",
      dev_fund_cc: "9512.9375951294",
      faucet_rewards_cc: "0.0000000000",
      unfeatured_app_rewards_cc: "0.0000000000",
      unclaimed_rewards_cc: "19153.4924508655",
      featured_asset_rewards_cc: "0.0000000000",
    });
  });

  it("holds featured-asset rewards in their own category, so a round that mints them still sums to its issuance", () => {
    // CIP-0104: the off-ledger split pays featured-asset coupons out of what the round would leave unclaimed.
    const minted = dec("300.125");
    const withAssets = {
      ...c,
      summary: { ...c.summary, featuredAssetCoupons: "1200.5" },
      rates: { ...c.rates, featuredAsset: "0.25" },
      unclaimed: format(dec(c.unclaimed) - minted),
    };
    const cats = categoryAmounts(withAssets);
    expect(format(cats.featured_asset_rewards_cc)).toBe("300.1250000000");
    const config = { amuletToIssuePerYear: "10000000000.0" };
    expect(checkRoundIssuance(cats, withAssets.summary, config, "600000000").ok).toBe(true);
    // Without the eighth category the same round is 300.125 CC short.
    const { featured_asset_rewards_cc: _asset, ...seven } = cats;
    expect(checkRoundIssuance(seven as typeof cats, withAssets.summary, config, "600000000").ok).toBe(false);
  });

  it("widens the rounding bound by the featured-asset coupons, priced at a 10-place rate like the others", () => {
    const withAssets = { ...c.summary, featuredAssetCoupons: "1200.5" };
    // 1200.5 coupons x 1e-10, give or take the last unit of the bound's own integer division.
    expect(format(issuanceTolerance(withAssets) - issuanceTolerance(c.summary))).toBe("0.0000001201");
  });

  it("reads the featured-app and validator coupon totals of its StartIssuing summary", () => {
    const totals = couponTotals(c.summary);
    expect(Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, format(v)]))).toEqual({
      app_reward_coupons: "203513.6207535227",
      validator_reward_coupons: "66903.7706586005",
    });
    // The rewards are these totals times the round's rates, so the published pair can be checked.
    expect(format(mul(totals.app_reward_coupons, dec(c.rates.featuredApp)))).toBe(
      format(categoryAmounts(c).app_rewards_cc),
    );
  });

  it("sums to the round's scheduled issuance within the rounding bound", () => {
    const check = checkRoundIssuance(categoryAmounts(c), c.summary, { amuletToIssuePerYear: "10000000000.0" }, "600000000");
    expect(format(check.expected)).toBe("190258.7519025875");
    expect(format(check.sum)).toBe("190258.7519280459");
    expect(format(check.diff)).toBe("0.0000254584");
    expect(format(check.tolerance)).toBe("0.0004016927");
    expect(check.ok).toBe(true);
  });

  it("fails the gate when a category is missing", () => {
    const cats = { ...categoryAmounts(c), unclaimed_rewards_cc: dec("0") };
    const check = checkRoundIssuance(cats, c.summary, { amuletToIssuePerYear: "10000000000.0" }, "600000000");
    expect(check.ok).toBe(false);
  });
});
