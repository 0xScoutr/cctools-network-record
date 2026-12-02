-- Schema 1.1.0 of the open record (src/open-record/contract.ts): featured_asset_rewards_cc, the CIP-0104
-- featured-asset reward issuance of a day's rounds (Splice 0.10.x, splice-amulet 0.1.25), the eighth issuance
-- category. From the DSO's switch of CIP-0104 to its amended calculation, a round's StartIssuing may carry
-- optTotalFeaturedAssetRewardCoupons and optIssuancePerFeaturedAssetRewardCoupon, and the seven categories of schema
-- 1.0.0 would no longer add up to the round's issuance.
--
-- Apply it after sql/schema.sql, every time that file is applied: the 1.1.0 code reads and writes the column it adds.
-- Additive and idempotent: one nullable column on network_record_rounds, filled from each stored round's StartIssuing
-- split, and the series name added to the three series CHECKs of sql/schema.sql. Nothing is deleted and no record
-- value changes here.
--
-- A database that already has final days from schema 1.0.0 has no featured_asset_rewards_cc row on them, and finalize
-- never writes one there (src/scan-record/finalize.ts reports it as unexplained): each such day needs the value once,
-- as a final null row filled through revise_network_record() as a backfill of 0 with issuance_cc's method, source host
-- and as_of, after checking that every round of the day is stored with a featured_asset_rewards_cc of 0. The CCTools
-- deployment does that with a one-time history script of its own, which is not part of this package.

alter table public.network_record_rounds add column if not exists featured_asset_rewards_cc numeric;

-- Each stored round's amount as src/scan-record/rounds.ts categoryAmounts computes it:
-- optTotalFeaturedAssetRewardCoupons times optIssuancePerFeaturedAssetRewardCoupon, a measured 0 when the split carries
-- neither (every round before 2026-12-01 14:00 UTC), at the 20 places the collector writes (collector.ts captureWrite).
-- A row without a split has no category amount at all and stays null.
update public.network_record_rounds
   set featured_asset_rewards_cc = round(
         coalesce((split #>> '{summary,featuredAssetCoupons}')::numeric, 0)
       * coalesce((split #>> '{rates,featuredAsset}')::numeric, 0), 20)
 where featured_asset_rewards_cc is null
   and split is not null;

alter table public.network_record_values drop constraint if exists network_record_values_series_check;
alter table public.network_record_values add constraint network_record_values_series_check check (series in (
  'first_round', 'last_round', 'rounds', 'supply_cc', 'net_supply_change_cc',
  'reference_price_usd', 'issuance_cc', 'app_rewards_cc', 'validator_rewards_cc',
  'sv_rewards_cc', 'dev_fund_cc', 'faucet_rewards_cc', 'unfeatured_app_rewards_cc',
  'unclaimed_rewards_cc', 'super_validators', 'sv_voting_threshold',
  'featured_apps', 'validator_licenses', 'app_reward_coupons',
  'validator_reward_coupons', 'featured_asset_rewards_cc'));

alter table public.network_record_revisions drop constraint if exists network_record_revisions_series_check;
alter table public.network_record_revisions add constraint network_record_revisions_series_check check (series in (
  'first_round', 'last_round', 'rounds', 'supply_cc', 'net_supply_change_cc',
  'reference_price_usd', 'issuance_cc', 'app_rewards_cc', 'validator_rewards_cc',
  'sv_rewards_cc', 'dev_fund_cc', 'faucet_rewards_cc', 'unfeatured_app_rewards_cc',
  'unclaimed_rewards_cc', 'super_validators', 'sv_voting_threshold',
  'featured_apps', 'validator_licenses', 'app_reward_coupons',
  'validator_reward_coupons', 'featured_asset_rewards_cc'));

alter table public.network_record_gaps drop constraint if exists network_record_gaps_series_check;
alter table public.network_record_gaps add constraint network_record_gaps_series_check check (series in (
  'first_round', 'last_round', 'rounds', 'supply_cc', 'net_supply_change_cc',
  'reference_price_usd', 'issuance_cc', 'app_rewards_cc', 'validator_rewards_cc',
  'sv_rewards_cc', 'dev_fund_cc', 'faucet_rewards_cc', 'unfeatured_app_rewards_cc',
  'unclaimed_rewards_cc', 'super_validators', 'sv_voting_threshold',
  'featured_apps', 'validator_licenses', 'app_reward_coupons',
  'validator_reward_coupons', 'featured_asset_rewards_cc', 'all'));
