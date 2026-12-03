import { ethers, network } from "hardhat";

/**
 * Deployment: a KapalicarsiAccount on HyperEVM that trades on HyperCore.
 *
 * PREREQUISITE on HyperEVM: small blocks cap at 3M gas, which is not enough for a
 * non-trivial contract deploy. Toggle BIG blocks for the deployer FIRST, e.g. via
 * the Hyperliquid API/SDK action:  {"type":"evmUserModify","usingBigBlocks":true}
 * then run this script, then optionally unset it. See docs/ARCHITECTURE.md.
 *
 *   npx hardhat run scripts/deploy-hypercore.ts --network hyperliquidTestnet
 *   npx hardhat run scripts/deploy-hypercore.ts --network hyperliquid
 */
async function main() {
  const [deployer] = await ethers.getSigners();
  console.log(`Network: ${network.name} (chainId ${network.config.chainId})`);
  console.log("Deployer:", deployer.address);
  console.log("Balance (HYPE):", ethers.formatEther(await ethers.provider.getBalance(deployer.address)));

  if (network.config.chainId !== 999 && network.config.chainId !== 998) {
    console.warn("⚠️  Not on HyperEVM (999/998). HyperCore precompiles/CoreWriter won't exist here.");
  }

  console.log("\n📝 Deploying KapalicarsiAccount implementation...");
  const Impl = await ethers.getContractFactory("KapalicarsiAccount");
  const impl = await Impl.deploy();
  await impl.waitForDeployment();
  const implAddr = await impl.getAddress();
  console.log("✅ Implementation:", implAddr);

  console.log("\n📝 Deploying KapalicarsiAccountFactory...");
  const Factory = await ethers.getContractFactory("KapalicarsiAccountFactory");
  const factory = await Factory.deploy(implAddr);
  await factory.waitForDeployment();
  const factoryAddr = await factory.getAddress();
  console.log("✅ Factory:", factoryAddr, "(configure this as your app's account factory address)");

  console.log("\n📝 Creating the deployer's account clone...");
  await (await factory.createAccount(deployer.address)).wait();
  const accountAddr = await factory.accountOf(deployer.address);
  console.log("✅ Account (clone):", accountAddr);

  // Smoke-test a read precompile (perp index 3 — adjust to a live perp on the network).
  const account = await ethers.getContractAt("KapalicarsiAccount", accountAddr);
  try {
    const px = await account.oraclePrice1e18(3);
    console.log(`🔎 oraclePrice1e18(perp #3) = ${ethers.formatUnits(px, 18)}`);
  } catch (e) {
    console.warn("oraclePrice read failed (expected off HyperEVM, or wrong perp index):", (e as Error).message);
  }

  console.log("\nNext: fund this contract's HyperCore account with collateral, then call");
  console.log("placeLimitOrder / placeMarketableOrder from the owner. Orders relay via CoreWriter");
  console.log("and settle on HyperCore after a few seconds (anti-frontrunning delay).");
}

main().then(() => process.exit(0)).catch((e) => {
  console.error(e);
  process.exit(1);
});
