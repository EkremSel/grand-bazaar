import { ethers, network } from "hardhat";
import * as fs from "fs";
import * as path from "path";
import { AGGREGATOR_ABI, BASE_MAINNET_RPC } from "./hisse-sources";

/**
 * Copies Base mainnet NAV rounds onto the testnet MirrorPriceFeeds, keeping their original
 * timestamps. To save gas it does not copy every round, only:
 *   - for each market deadline T that falls after the last mirrored round: the FIRST source
 *     round at or after T (the round that settles those markets), and
 *   - the latest source round (for display).
 * Because nothing between the last mirrored round and that first round is copied, the
 * mirror's first round at/after T is the source's first round at/after T, so testnet
 * markets settle on exactly the price they would on mainnet.
 *
 *   npx hardhat run scripts/mirror-prices.ts --network baseSepolia
 *   MIRROR_WATCH=900 npx hardhat run scripts/mirror-prices.ts --network baseSepolia   # every 15 min
 */
const MAX_WALK = 500; // source rounds to walk back per feed per pass

async function marketDeadlines(factoryAddr: string): Promise<Map<string, number[]>> {
  const factory = await ethers.getContractAt("HisseMarketFactory", factoryAddr);
  const markets: string[] = await factory.getMarkets(0, 1000);
  const byFeed = new Map<string, number[]>();
  for (const addr of markets) {
    const m = await ethers.getContractAt("HisseMarket", addr);
    const [feed, resolveTime, state] = await Promise.all([m.feed(), m.resolveTime(), m.state()]);
    if (state !== 0n) continue; // only open markets still need a settlement round
    const key = feed.toLowerCase();
    byFeed.set(key, [...(byFeed.get(key) ?? []), Number(resolveTime)]);
  }
  return byFeed;
}

async function syncOnce(deployment: any) {
  const mainnet = new ethers.JsonRpcProvider(BASE_MAINNET_RPC);
  const deadlines = await marketDeadlines(deployment.factory);

  for (const [symbol, f] of Object.entries<any>(deployment.feeds)) {
    const mirror = await ethers.getContractAt("MirrorPriceFeed", f.mirror);
    const source = new ethers.Contract(f.source, AGGREGATOR_ABI, mainnet);
    const [, , , mirroredAtRaw] = await mirror.latestRoundData();
    const mirroredAt = Number(mirroredAtRaw);

    // Source rounds newer than the mirror, oldest first.
    const newer: { answer: bigint; updatedAt: number }[] = [];
    let [roundId, answer, , updatedAt] = await source.latestRoundData();
    while (Number(updatedAt) > mirroredAt && newer.length < MAX_WALK) {
      newer.unshift({ answer, updatedAt: Number(updatedAt) });
      if ((roundId & ((1n << 64n) - 1n)) <= 1n) break; // first round of a phase
      roundId -= 1n;
      [, answer, , updatedAt] = await source.getRoundData(roundId);
    }
    if (newer.length === 0) {
      console.log(`${symbol}: up to date`);
      continue;
    }

    // First newer round at/after each pending deadline, plus the latest round.
    const picks = new Set<number>([newer.length - 1]);
    for (const t of deadlines.get(f.mirror.toLowerCase()) ?? []) {
      if (t <= mirroredAt) continue; // already decided by an earlier mirrored round
      const i = newer.findIndex((r) => r.updatedAt >= t);
      if (i >= 0) picks.add(i);
    }

    for (const i of [...picks].sort((a, b) => a - b)) {
      const r = newer[i];
      await (await mirror.push(r.answer, r.updatedAt)).wait();
      console.log(`${symbol}: mirrored ${ethers.formatUnits(r.answer, 8)} @ ${new Date(r.updatedAt * 1000).toISOString()}`);
    }
  }
}

async function main() {
  const file = path.join(__dirname, "..", "deployments", `${network.name}.json`);
  if (!fs.existsSync(file)) throw new Error(`No deployment for ${network.name}; run deploy-hisse.ts first.`);
  const deployment = JSON.parse(fs.readFileSync(file, "utf8"));

  const every = Number(process.env.MIRROR_WATCH || 0);
  do {
    await syncOnce(deployment).catch((e) => console.error("sync failed:", e?.shortMessage ?? e));
    if (every > 0) await new Promise((r) => setTimeout(r, every * 1000));
  } while (every > 0);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
