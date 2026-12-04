import { ethers, network } from "hardhat";
import * as fs from "fs";
import * as path from "path";
import { AGGREGATOR_ABI, BASE_MAINNET_RPC, HISSE_SOURCES } from "./hisse-sources";

/**
 * Deploys the Hisse markets TESTNET demo:
 *   - TestUSD (faucet collateral, no value)
 *   - one MirrorPriceFeed per stock, seeded with the latest Base mainnet NAV round
 *   - the HisseMarket implementation and HisseMarketFactory (mirrors approved)
 * and writes the addresses to deployments/<network>.json for the frontend and scripts.
 *
 *   npx hardhat run scripts/deploy-hisse.ts --network baseSepolia
 *
 * Mainnet would use the real feeds and USDC directly; this script refuses to run there.
 */
async function main() {
  if (network.name === "base") {
    throw new Error("deploy-hisse.ts deploys the testnet demo (mirrored prices, faucet token). Not for Base mainnet.");
  }
  const [deployer] = await ethers.getSigners();
  const mainnet = new ethers.JsonRpcProvider(BASE_MAINNET_RPC);
  console.log(`Network: ${network.name} · deployer: ${deployer.address}`);

  const tusd = await (await ethers.getContractFactory("TestUSD")).deploy();
  await tusd.waitForDeployment();
  const impl = await (await ethers.getContractFactory("HisseMarket")).deploy();
  await impl.waitForDeployment();
  const factory = await (await ethers.getContractFactory("HisseMarketFactory")).deploy(
    await impl.getAddress(),
    await tusd.getAddress(),
    deployer.address,
  );
  await factory.waitForDeployment();
  console.log(`TestUSD ${await tusd.getAddress()}\nHisseMarket impl ${await impl.getAddress()}\nFactory ${await factory.getAddress()}`);

  const MirrorPriceFeed = await ethers.getContractFactory("MirrorPriceFeed");
  const feeds: Record<string, { mirror: string; source: string; token: string }> = {};
  for (const s of HISSE_SOURCES) {
    const mirror = await MirrorPriceFeed.deploy(8, `Coinbase ${s.symbol} (Base mainnet mirror)`, s.feed, deployer.address);
    await mirror.waitForDeployment();
    const src = new ethers.Contract(s.feed, AGGREGATOR_ABI, mainnet);
    const [, answer, , updatedAt] = await src.latestRoundData();
    await (await mirror.push(answer, updatedAt)).wait();
    await (await factory.setFeedAllowed(await mirror.getAddress(), true)).wait();
    feeds[s.symbol] = { mirror: await mirror.getAddress(), source: s.feed, token: s.token };
    console.log(`${s.symbol}: mirror ${await mirror.getAddress()} seeded at ${ethers.formatUnits(answer, 8)}`);
  }

  const out = {
    network: network.name,
    chainId: Number((await ethers.provider.getNetwork()).chainId),
    deployer: deployer.address,
    deployedAt: new Date().toISOString(),
    collateral: await tusd.getAddress(),
    implementation: await impl.getAddress(),
    factory: await factory.getAddress(),
    feeds,
  };
  if (network.name === "hardhat") {
    console.log("(in-process hardhat network: not writing a deployments file)");
    return;
  }
  const dir = path.join(__dirname, "..", "deployments");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${network.name}.json`), JSON.stringify(out, null, 2) + "\n");
  console.log(`Wrote deployments/${network.name}.json`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
