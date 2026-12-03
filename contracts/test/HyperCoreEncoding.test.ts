import { expect } from "chai";
import { ethers } from "hardhat";

/**
 * Proves the CoreWriter action bytes produced on-chain match the documented spec:
 *   [version: 1 byte = 0x01][actionId: 3 bytes big-endian][abi-encoded args]
 * This runs on a plain local node — it exercises only the pure encoders, not the
 * live CoreWriter (0x3333…) or precompiles, which exist only on HyperEVM.
 */
describe("HyperCore CoreWriter encoding", () => {
  async function deploy() {
    const Harness = await ethers.getContractFactory("HyperCoreHarness");
    const h = await Harness.deploy();
    await h.waitForDeployment();
    return h;
  }

  it("encodes a limit order as [01][000001][abi args]", async () => {
    const h = await deploy();

    const asset = 3;
    const isBuy = true;
    const limitPx = 6_500_000_000_000n; // 65000 * 1e8
    const sz = 100_000_000n; // 1.0 * 1e8
    const reduceOnly = false;
    const tif = 2; // GTC
    const cloid = 0n;

    const payload: string = await h.limitOrderPayload(asset, isBuy, limitPx, sz, reduceOnly, tif, cloid);

    const args = ethers.AbiCoder.defaultAbiCoder().encode(
      ["uint32", "bool", "uint64", "uint64", "bool", "uint8", "uint128"],
      [asset, isBuy, limitPx, sz, reduceOnly, tif, cloid],
    );
    const expected = ethers.concat(["0x01", "0x000001", args]);

    expect(payload.toLowerCase()).to.equal(expected.toLowerCase());
    expect(payload.slice(0, 4)).to.equal("0x01"); // encoding version
    expect("0x" + payload.slice(4, 10)).to.equal("0x000001"); // 3-byte action id
  });

  it("encodes cancel-by-oid as action 00000a", async () => {
    const h = await deploy();
    const payload: string = await h.cancelByOidPayload(3, 12345n);
    const args = ethers.AbiCoder.defaultAbiCoder().encode(["uint32", "uint64"], [3, 12345n]);
    const expected = ethers.concat(["0x01", "0x00000a", args]);
    expect(payload.toLowerCase()).to.equal(expected.toLowerCase());
  });

  it("normalizes perp prices to 1e18 via szDecimals", async () => {
    const h = await deploy();
    // szDecimals=6 => divisor 10^(6-6)=1 => raw scaled straight to 1e18.
    expect(await h.pxTo1e18(123456n, 6)).to.equal(123456n * 10n ** 18n);
    // szDecimals=5 => divisor 10 => half the scaling.
    expect(await h.pxTo1e18(123450n, 5)).to.equal((123450n * 10n ** 18n) / 10n);
  });
});
