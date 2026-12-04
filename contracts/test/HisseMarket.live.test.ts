import { expect } from "chai";
import { artifacts, ethers } from "hardhat";

/**
 * Checks SettlementRound against the REAL Coinbase NVDA NAV feed on Base mainnet.
 *
 * Nothing is deployed: the compiled SettlementRoundHarness bytecode is placed at a throwaway
 * address through an eth_call state override, so the exact compiled settlement logic runs
 * against live mainnet state, read-only. (Hardhat's local fork of Base currently fails with
 * EDR issue #911, so a fork is not used.)
 *
 * Opt-in because it needs network access:
 *   BASE_LIVE=1 npx hardhat test test/HisseMarket.live.test.ts
 *   (optional) BASE_RPC_URL=<your Base mainnet RPC, must support eth_call state overrides>
 */
const NVDA_FEED = "0x04689a41629776563E6822F76f2e57D148d28513"; // "Coinbase NVDA", 8 decimals
const RPC = process.env.BASE_RPC_URL || "https://mainnet.base.org";
const HARNESS_AT = "0x00000000000000000000000000000000000be11e"; // lowercase: skips checksum validation

(process.env.BASE_LIVE ? describe : describe.skip)("SettlementRound against the live Base mainnet NVDA feed", function () {
  this.timeout(120_000);

  const provider = new ethers.JsonRpcProvider(RPC);
  let harness: ethers.Interface;
  let code: string;
  let block: string;

  async function check(roundId: bigint, target: bigint): Promise<{ answer?: bigint; updatedAt?: bigint; error?: string }> {
    const data = harness.encodeFunctionData("firstAtOrAfter", [NVDA_FEED, roundId, target]);
    try {
      const out = await provider.send("eth_call", [{ to: HARNESS_AT, data }, block, { [HARNESS_AT]: { code } }]);
      const [answer, updatedAt] = harness.decodeFunctionResult("firstAtOrAfter", out);
      return { answer, updatedAt };
    } catch (e: any) {
      const revertData: string | undefined = e?.error?.data ?? e?.data ?? e?.info?.error?.data;
      return { error: revertData ? harness.parseError(revertData)?.name ?? "unknown" : String(e?.message) };
    }
  }

  before(async () => {
    const art = await artifacts.readArtifact("SettlementRoundHarness");
    harness = new ethers.Interface(art.abi);
    code = art.deployedBytecode;
    block = ethers.toQuantity(await provider.getBlockNumber()); // pin one block for every call
  });

  it("identifies the first round at or after a target time", async () => {
    const feed = new ethers.Contract(
      NVDA_FEED,
      (await artifacts.readArtifact("IAggregatorV3")).abi,
      provider,
    );
    expect(await feed.decimals({ blockTag: block })).to.equal(8n);
    expect(await feed.description({ blockTag: block })).to.equal("Coinbase NVDA");

    const [latestId, latestAnswer, , latestAt] = await feed.latestRoundData({ blockTag: block });
    const [, , , prevAt] = await feed.getRoundData(latestId - 1n, { blockTag: block });
    expect(prevAt).to.be.lessThan(latestAt);

    // Target between the previous and latest round: the latest round is the first one after it.
    const ok = await check(latestId, prevAt + 1n);
    expect(ok.error).to.equal(undefined);
    expect(ok.answer).to.equal(latestAnswer);
    expect(ok.updatedAt).to.equal(latestAt);

    // Target after the latest round: nothing qualifies yet.
    expect((await check(latestId, latestAt + 1n)).error).to.equal("RoundBeforeTarget");

    // Target at the previous round's time: the previous round is first, so the latest is rejected.
    expect((await check(latestId, prevAt)).error).to.equal("NotFirstRound");
  });
});
