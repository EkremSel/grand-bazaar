import { expect } from "chai";
import { ethers } from "hardhat";

/**
 * Factory + per-user clone account behavior. CoreWriter/precompiles don't exist
 * on a local node, so we test deployment, determinism, ownership and access
 * control — not live order placement (that requires HyperEVM).
 */
describe("KapalicarsiAccountFactory", () => {
  async function deploy() {
    const [deployer, user, other] = await ethers.getSigners();
    const Impl = await ethers.getContractFactory("KapalicarsiAccount");
    const impl = await Impl.deploy();
    await impl.waitForDeployment();

    const Factory = await ethers.getContractFactory("KapalicarsiAccountFactory");
    const factory = await Factory.deploy(await impl.getAddress());
    await factory.waitForDeployment();

    return { factory, user, other };
  }

  it("creates a deterministic account owned by the user", async () => {
    const { factory, user } = await deploy();

    const predicted = await factory.predictAccount(user.address);
    await expect(factory.createAccount(user.address))
      .to.emit(factory, "AccountCreated")
      .withArgs(user.address, predicted);

    expect(await factory.accountOf(user.address)).to.equal(predicted);

    const account = await ethers.getContractAt("KapalicarsiAccount", predicted);
    expect(await account.owner()).to.equal(user.address);
  });

  it("is idempotent per owner (second create reverts)", async () => {
    const { factory, user } = await deploy();
    await factory.createAccount(user.address);
    await expect(factory.createAccount(user.address)).to.be.revertedWithCustomError(
      factory,
      "AccountExists",
    );
  });

  it("only the owner can place orders", async () => {
    const { factory, user, other } = await deploy();
    await factory.createAccount(user.address);
    const account = await ethers.getContractAt(
      "KapalicarsiAccount",
      await factory.accountOf(user.address),
    );

    await expect(
      account.connect(other).placeLimitOrder(3, true, 1n, 1n, false, 2, 0n),
    ).to.be.revertedWithCustomError(account, "OwnableUnauthorizedAccount");
  });

  it("a cloned account cannot be re-initialized", async () => {
    const { factory, user, other } = await deploy();
    await factory.createAccount(user.address);
    const account = await ethers.getContractAt(
      "KapalicarsiAccount",
      await factory.accountOf(user.address),
    );
    await expect(account.connect(other).initialize(other.address)).to.be.revertedWithCustomError(
      account,
      "InvalidInitialization",
    );
  });
});
