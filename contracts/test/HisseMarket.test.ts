import { expect } from "chai";
import { ethers } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";

/**
 * HisseMarket: parimutuel yes/no markets on a tokenized stock's reference price,
 * settled on the first feed round published at or after resolveTime.
 */
const USD = (n: number) => BigInt(Math.round(n * 1e6)); // 6-decimal collateral
const PX = (n: number) => BigInt(Math.round(n * 1e8)); // 8-decimal feed
const DAY = 24 * 60 * 60;

describe("HisseMarket", () => {
  async function deploy() {
    const [owner, alice, bob, carol] = await ethers.getSigners();

    const token = await (await ethers.getContractFactory("MockERC20")).deploy("Test USD", "tUSD", 6);
    const feed = await (await ethers.getContractFactory("MirrorPriceFeed")).deploy(
      8,
      "Coinbase NVDA (mirror)",
      ethers.ZeroAddress,
      owner.address,
    );
    const impl = await (await ethers.getContractFactory("HisseMarket")).deploy();
    const factory = await (await ethers.getContractFactory("HisseMarketFactory")).deploy(
      await impl.getAddress(),
      await token.getAddress(),
      owner.address,
    );
    await factory.setFeedAllowed(await feed.getAddress(), true);

    for (const u of [alice, bob, carol]) {
      await token.mint(u.address, USD(10_000));
    }

    const now = await time.latest();
    const closeTime = now + DAY;
    const resolveTime = now + 2 * DAY;

    async function createMarket(strike = PX(150), close = closeTime, resolve = resolveTime) {
      const tx = await factory.createMarket(
        await feed.getAddress(),
        strike,
        close,
        resolve,
        "NVDA",
        "NVDA >= $150 at resolve?",
      );
      const receipt = await tx.wait();
      const ev = receipt!.logs
        .map((l) => factory.interface.parseLog(l))
        .find((p) => p?.name === "MarketCreated");
      const market = await ethers.getContractAt("HisseMarket", ev!.args.market);
      return market;
    }

    async function stake(market: any, who: any, yes: boolean, amount: bigint) {
      await token.connect(who).approve(await market.getAddress(), amount);
      await market.connect(who).stake(yes, amount);
    }

    return { owner, alice, bob, carol, token, feed, impl, factory, closeTime, resolveTime, createMarket, stake };
  }

  describe("creation", () => {
    it("only creates markets on approved feeds", async () => {
      const { factory, closeTime, resolveTime } = await deploy();
      const rogue = ethers.Wallet.createRandom().address;
      await expect(
        factory.createMarket(rogue, PX(150), closeTime, resolveTime, "X", "q"),
      ).to.be.revertedWithCustomError(factory, "FeedNotAllowed");
    });

    it("validates strike and times", async () => {
      const { createMarket, impl, closeTime, resolveTime } = await deploy();
      const now = await time.latest();
      await expect(createMarket(0n)).to.be.revertedWithCustomError(impl, "BadStrike");
      await expect(createMarket(PX(150), now - 1, resolveTime)).to.be.revertedWithCustomError(impl, "BadTimes");
      await expect(createMarket(PX(150), closeTime, closeTime - 1)).to.be.revertedWithCustomError(impl, "BadTimes");
    });

    it("rejects markets that run too long", async () => {
      const { createMarket, factory, closeTime } = await deploy();
      const now = await time.latest();
      await expect(createMarket(PX(150), closeTime, now + 401 * DAY)).to.be.revertedWithCustomError(factory, "TooLong");
    });

    it("lets only the owner approve feeds", async () => {
      const { factory, feed, alice } = await deploy();
      await expect(factory.connect(alice).setFeedAllowed(await feed.getAddress(), false))
        .to.be.revertedWithCustomError(factory, "OwnableUnauthorizedAccount");
    });

    it("cannot initialize the implementation directly", async () => {
      const { impl, token, feed, closeTime, resolveTime } = await deploy();
      await expect(
        impl.initialize(await token.getAddress(), await feed.getAddress(), PX(150), closeTime, resolveTime, "X", "q"),
      ).to.be.revertedWithCustomError(impl, "InvalidInitialization");
    });

    it("lists markets", async () => {
      const { factory, createMarket } = await deploy();
      const m1 = await createMarket();
      const m2 = await createMarket(PX(160));
      expect(await factory.marketsCount()).to.equal(2n);
      expect(await factory.getMarkets(0, 10)).to.deep.equal([await m1.getAddress(), await m2.getAddress()]);
      expect(await factory.getMarkets(1, 10)).to.deep.equal([await m2.getAddress()]);
      expect(await factory.getMarkets(5, 10)).to.deep.equal([]);
    });
  });

  describe("staking", () => {
    it("tracks pools, implied probability and quotes", async () => {
      const { createMarket, stake, alice, bob } = await deploy();
      const m = await createMarket();
      expect(await m.probabilityYesBps()).to.equal(5000n);

      await stake(m, alice, true, USD(300));
      await stake(m, bob, false, USD(100));
      expect(await m.yesPool()).to.equal(USD(300));
      expect(await m.noPool()).to.equal(USD(100));
      expect(await m.probabilityYesBps()).to.equal(7500n);
      // 100 more on NO -> NO pool 200, pot 500 -> 100 * 500 / 200 = 250
      expect(await m.quotePayout(false, USD(100))).to.equal(USD(250));
    });

    it("rejects zero stakes and stakes after close", async () => {
      const { createMarket, stake, alice, closeTime } = await deploy();
      const m = await createMarket();
      await expect(m.connect(alice).stake(true, 0)).to.be.revertedWithCustomError(m, "ZeroAmount");
      await time.increaseTo(closeTime);
      await expect(stake(m, alice, true, USD(1))).to.be.revertedWithCustomError(m, "MarketClosed");
    });
  });

  describe("settlement", () => {
    it("settles YES on the first round after resolveTime and pays winners pro rata", async () => {
      const { createMarket, stake, feed, token, alice, bob, carol, resolveTime } = await deploy();
      const m = await createMarket();
      await stake(m, alice, true, USD(300));
      await stake(m, carol, true, USD(100));
      await stake(m, bob, false, USD(400));

      await expect(m.settle(1)).to.be.revertedWithCustomError(m, "TooEarly");

      await time.increaseTo(resolveTime + 2 * 3600);
      await feed.push(PX(140), resolveTime - 100); // round 1: before resolve
      await feed.push(PX(151), resolveTime + 60); // round 2: first after resolve
      await feed.push(PX(149), resolveTime + 3600); // round 3: later, ignored

      await expect(m.settle(1)).to.be.revertedWithCustomError(m, "RoundBeforeTarget");
      await expect(m.settle(3)).to.be.revertedWithCustomError(m, "NotFirstRound");
      await expect(m.settle(2)).to.emit(m, "Resolved").withArgs(true, PX(151), resolveTime + 60, 2);
      expect(await m.state()).to.equal(1n); // Resolved

      // pot 800, YES pool 400: alice 300 -> 600, carol 100 -> 200, bob 0
      await expect(m.connect(alice).claim()).to.changeTokenBalance(token, alice, USD(600));
      await expect(m.connect(carol).claim()).to.changeTokenBalance(token, carol, USD(200));
      await expect(m.connect(bob).claim()).to.changeTokenBalance(token, bob, 0n);
      await expect(m.connect(alice).claim()).to.be.revertedWithCustomError(m, "NothingToClaim");
      expect(await token.balanceOf(await m.getAddress())).to.equal(0n);
      await expect(m.settle(2)).to.be.revertedWithCustomError(m, "MarketNotOpen");
    });

    it("treats a price exactly at the strike as YES", async () => {
      const { createMarket, stake, feed, alice, bob, resolveTime } = await deploy();
      const m = await createMarket();
      await stake(m, alice, true, USD(10));
      await stake(m, bob, false, USD(10));
      await time.increaseTo(resolveTime + 120);
      await feed.push(PX(150), resolveTime + 60);
      await m.settle(1);
      expect(await m.yesWon()).to.equal(true);
    });

    it("settles NO and splits the pot among NO stakers", async () => {
      const { createMarket, stake, feed, token, alice, bob, carol, resolveTime } = await deploy();
      const m = await createMarket();
      await stake(m, alice, true, USD(200));
      await stake(m, bob, false, USD(100));
      await stake(m, carol, false, USD(300));
      await time.increaseTo(resolveTime + 120);
      await feed.push(PX(149.99), resolveTime + 60);
      await m.settle(1);
      expect(await m.yesWon()).to.equal(false);
      // pot 600, NO pool 400: bob 150, carol 450
      await expect(m.connect(bob).claim()).to.changeTokenBalance(token, bob, USD(150));
      await expect(m.connect(carol).claim()).to.changeTokenBalance(token, carol, USD(450));
      await expect(m.connect(alice).claim()).to.changeTokenBalance(token, alice, 0n);
    });

    it("refunds everyone if the settlement price came too late", async () => {
      const { createMarket, stake, feed, token, alice, bob, resolveTime } = await deploy();
      const m = await createMarket();
      await stake(m, alice, true, USD(50));
      await stake(m, bob, false, USD(70));
      const late = resolveTime + 4 * DAY + 1;
      await time.increaseTo(late + 10);
      await feed.push(PX(200), late);
      await expect(m.settle(1)).to.emit(m, "Invalidated");
      expect(await m.state()).to.equal(2n); // Invalid
      await expect(m.connect(alice).claim()).to.changeTokenBalance(token, alice, USD(50));
      await expect(m.connect(bob).claim()).to.changeTokenBalance(token, bob, USD(70));
    });

    it("refunds everyone when no price is published within the window", async () => {
      const { createMarket, stake, feed, token, alice, resolveTime } = await deploy();
      const m = await createMarket();
      await stake(m, alice, true, USD(25));
      await feed.push(PX(140), (await time.latest()) - 10); // stale round before resolve
      await time.increaseTo(resolveTime + 4 * DAY - 10);
      await time.setNextBlockTimestamp(resolveTime + 4 * DAY); // exactly at the window end
      await expect(m.invalidateNoData()).to.be.revertedWithCustomError(m, "TooEarly");
      await time.setNextBlockTimestamp(resolveTime + 4 * DAY + 1); // one second past it
      await expect(m.invalidateNoData()).to.emit(m, "Invalidated");
      await expect(m.connect(alice).claim()).to.changeTokenBalance(token, alice, USD(25));
    });

    it("does not allow invalidation when a settlement round exists", async () => {
      const { createMarket, stake, feed, alice, bob, resolveTime } = await deploy();
      const m = await createMarket();
      await stake(m, alice, true, USD(25));
      await stake(m, bob, false, USD(25));
      await time.increaseTo(resolveTime + 4 * DAY + 100);
      await feed.push(PX(151), resolveTime + 60);
      await expect(m.invalidateNoData()).to.be.revertedWithCustomError(m, "SettlementStillPossible");
      await m.settle(1);
      expect(await m.yesWon()).to.equal(true);
    });

    it("refunds everyone when nobody backed the winning side", async () => {
      const { createMarket, stake, feed, token, alice, resolveTime } = await deploy();
      const m = await createMarket();
      await stake(m, alice, true, USD(40));
      await time.increaseTo(resolveTime + 120);
      await feed.push(PX(100), resolveTime + 60); // NO wins, but NO pool is empty
      await expect(m.settle(1)).to.emit(m, "Invalidated");
      await expect(m.connect(alice).claim()).to.changeTokenBalance(token, alice, USD(40));
    });

    it("blocks claims while open and stakes after settlement", async () => {
      const { createMarket, stake, feed, alice, bob, resolveTime } = await deploy();
      const m = await createMarket();
      await stake(m, alice, true, USD(10));
      await stake(m, bob, false, USD(10));
      await expect(m.connect(alice).claim()).to.be.revertedWithCustomError(m, "MarketNotOpen");
      await time.increaseTo(resolveTime + 120);
      await feed.push(PX(151), resolveTime + 60);
      await m.settle(1);
      await expect(m.connect(alice).stake(true, 1)).to.be.revertedWithCustomError(m, "MarketNotOpen");
    });
  });

  describe("testnet helpers", () => {
    it("MirrorPriceFeed only accepts increasing, non-future rounds from its owner", async () => {
      const { feed, alice } = await deploy();
      const now = await time.latest();
      await expect(feed.connect(alice).push(PX(1), now)).to.be.revertedWithCustomError(feed, "OwnableUnauthorizedAccount");
      await expect(feed.push(PX(1), now + 1000)).to.be.revertedWithCustomError(feed, "FutureTimestamp");
      await feed.push(PX(1), now - 10);
      await expect(feed.push(PX(2), now - 10)).to.be.revertedWithCustomError(feed, "NonMonotonic");
      const [id, answer] = await feed.latestRoundData();
      expect(id).to.equal(1n);
      expect(answer).to.equal(PX(1));
      await expect(feed.getRoundData(9)).to.be.revertedWithCustomError(feed, "NoData");
    });

    it("TestUSD faucet mints 1,000 tUSD at most once per hour", async () => {
      const [, user] = await ethers.getSigners();
      const t = await (await ethers.getContractFactory("TestUSD")).deploy();
      await t.connect(user).faucet();
      expect(await t.balanceOf(user.address)).to.equal(USD(1000));
      await expect(t.connect(user).faucet()).to.be.revertedWithCustomError(t, "CoolingDown");
      await time.increase(3600);
      await t.connect(user).faucet();
      expect(await t.balanceOf(user.address)).to.equal(USD(2000));
    });
  });
});
