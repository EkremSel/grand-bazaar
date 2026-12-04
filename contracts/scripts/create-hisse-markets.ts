import { ethers, network } from "hardhat";
import * as fs from "fs";
import * as path from "path";

/**
 * Creates the markets listed in scripts/hisse-markets.json on the deployed factory.
 * Markets whose close time has already passed are skipped. Questions are stored onchain
 * in canonical English; the web app renders them in Turkish from symbol/strike/time.
 *
 *   npx hardhat run scripts/create-hisse-markets.ts --network baseSepolia
 */
function fmtUtc(iso: string) {
  return iso.replace("T", " ").replace(":00Z", " UTC");
}

async function main() {
  const dep = JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", "deployments", `${network.name}.json`), "utf8"),
  );
  const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, "hisse-markets.json"), "utf8"));
  const factory = await ethers.getContractAt("HisseMarketFactory", dep.factory);
  const now = Math.floor(Date.now() / 1000);

  for (const m of cfg.markets) {
    const close = Math.floor(Date.parse(m.close) / 1000);
    const resolve = Math.floor(Date.parse(m.resolve) / 1000);
    if (close <= now + 60) {
      console.log(`skip ${m.symbol} ${m.kind}: close time passed`);
      continue;
    }
    const feed = dep.feeds[m.symbol]?.mirror;
    if (!feed) throw new Error(`no feed for ${m.symbol}`);
    const strike = ethers.parseUnits(String(m.strike), 8);
    const question = `${m.symbol} reference price >= $${Number(m.strike).toFixed(2)} at ${fmtUtc(m.resolve)}? [${m.kind}]`;
    const tx = await factory.createMarket(feed, strike, close, resolve, m.symbol, question);
    const receipt = await tx.wait();
    const ev = receipt!.logs.map((l: any) => factory.interface.parseLog(l)).find((p: any) => p?.name === "MarketCreated");
    console.log(`${ev!.args.market}  ${question}`);
  }
  console.log(`factory now lists ${await factory.marketsCount()} markets`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
