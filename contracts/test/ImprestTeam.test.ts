import { expect } from "chai";
import hre from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { keccak256, toHex, getAddress, type Hex } from "viem";

const U = (n: number) => BigInt(Math.round(n * 1e6));
const id = (s: string): Hex => keccak256(toHex(s));

async function setup() {
  const [floatW, ada, bayo, outsider] = await hre.viem.getWalletClients();
  const usdt = await hre.viem.deployContract("MockToken");
  const cngn = await hre.viem.deployContract("MockToken");
  const idrx = await hre.viem.deployContract("MockToken");
  const reactor = await hre.viem.deployContract("MockReactor");
  const factory = await hre.viem.deployContract("ImprestTeamFactory", [usdt.address, reactor.address, [cngn.address]]);
  await factory.write.create([U(500)]);
  const team = await hre.viem.getContractAt("ImprestTeam", await factory.read.teamOf([floatW.account.address]));
  await usdt.write.mint([floatW.account.address, U(10_000)]);
  // Owner setup: the team contract may pay out the float's USD₮ and each currency.
  for (const t of [usdt, cngn, idrx]) await t.write.approve([team.address, 2n ** 255n]);
  await team.write.setMember([ada.account.address, U(100), U(150), 1]); // $100 a request, $150 a day, 1 open
  /** The agent's batch: mark, the float swaps on Textile (USD₮ in, token out), then advance. */
  const pay = async (key: string, to: Hex, token: { address: Hex }, amount: number, maxUsd: number, usdIn: number, out: number) => {
    await team.write.mark([token.address]);
    await usdt.write.approve([reactor.address, U(usdIn)]);
    await reactor.write.swap([usdt.address, U(usdIn), token.address, U(out)]);
    return team.write.advance([id(key), to, token.address, U(amount), U(maxUsd), id("memo")]);
  };
  return { floatW, ada, bayo, outsider, usdt, cngn, idrx, reactor, factory, team, pay };
}

async function reverts(p: Promise<unknown>, what: string) {
  try {
    await p;
  } catch (e: any) {
    expect(String(e?.message ?? e)).to.contain(what);
    return;
  }
  expect.fail(`expected revert ${what}`);
}

describe("ImprestTeam", () => {
  it("pays a member in USD₮ straight from the float", async () => {
    const { ada, usdt, team } = await setup();
    await team.write.advance([id("a1"), ada.account.address, usdt.address, U(40), U(40), id("domain")]);
    expect(await usdt.read.balanceOf([ada.account.address])).to.equal(U(40));
    const a = await team.read.advances([id("a1")]);
    expect(a[5]).to.equal(U(40)); // usdCost
  });

  it("pays in the member's currency after the float's own swap, counting the USD₮ it really spent", async () => {
    const { floatW, ada, usdt, cngn, team, pay } = await setup();
    const before = await usdt.read.balanceOf([floatW.account.address]);
    // Quote: ₦80,000 for up to $60; the float's swap costs $55.5.
    await pay("a2", ada.account.address, cngn, 80_000, 60, 55.5, 80_000);
    expect(await cngn.read.balanceOf([ada.account.address])).to.equal(U(80_000));
    expect(await usdt.read.balanceOf([floatW.account.address])).to.equal(before - U(55.5));
    expect(await usdt.read.balanceOf([team.address])).to.equal(0n); // the contract never holds money
    const [left] = await team.read.remainingToday([ada.account.address]);
    expect(left).to.equal(U(150 - 55.5));
  });

  it("refuses a short swap, a swap dearer than the quote, no mark, and currencies the owner hasn't allowed", async () => {
    const { ada, cngn, idrx, team, pay } = await setup();
    await reverts(team.write.advance([id("a5"), ada.account.address, cngn.address, U(1), U(1), id("x")]), "NoMark");
    await reverts(pay("a3", ada.account.address, cngn, 80_000, 60, 55, 79_000), "ShortSwap");
    await reverts(pay("a4", ada.account.address, cngn, 80_000, 50, 55, 80_000), "CostOverMax");
    await reverts(team.write.mark([idrx.address]), "CurrencyNotAllowed");
    await team.write.setCurrency([idrx.address, true]);
    await pay("a6", ada.account.address, idrx, 1_000, 60, 55, 1_000);
  });

  it("tokens bought before the mark can't be passed off as a free payout", async () => {
    const { floatW, ada, usdt, cngn, reactor, team } = await setup();
    // The float already holds ₦80,000 from an earlier swap; mark, then advance with no swap in between.
    await usdt.write.approve([reactor.address, U(55)]);
    await reactor.write.swap([usdt.address, U(55), cngn.address, U(80_000)]);
    await team.write.mark([cngn.address]);
    await reverts(team.write.advance([id("f1"), ada.account.address, cngn.address, U(80_000), U(60), id("x")]), "ShortSwap");
    // A swap after the mark that spends nothing (dollars unchanged) is refused too.
    await reactor.write.swap([usdt.address, 0n, cngn.address, U(80_000)]);
    await reverts(team.write.advance([id("f2"), ada.account.address, cngn.address, U(80_000), U(60), id("x")]), "NothingSpent");
    void floatW;
  });

  it("enforces per-request, daily and team caps on the USD₮ actually spent", async () => {
    const { ada, bayo, usdt, cngn, team, pay } = await setup();
    await reverts(pay("b1", ada.account.address, cngn, 1, 120, 110, 1), "OverRequestCap");
    await team.write.advance([id("b2"), ada.account.address, usdt.address, U(90), U(90), id("x")]);
    await team.write.retire([id("b2"), U(90), id("proof")]);
    await reverts(team.write.advance([id("b3"), ada.account.address, usdt.address, U(70), U(70), id("x")]), "OverMemberDailyCap");
    await team.write.setMember([bayo.account.address, U(1000), U(1000), 1]);
    await reverts(team.write.advance([id("b4"), bayo.account.address, usdt.address, U(420), U(420), id("x")]), "OverTeamDailyCap");
    await time.increase(86_400);
    await team.write.advance([id("b5"), bayo.account.address, usdt.address, U(420), U(420), id("x")]);
  });

  it("no new advance until the last one is retired against proof; strangers can't touch the rules", async () => {
    const { ada, outsider, usdt, cngn, team } = await setup();
    await team.write.advance([id("c1"), ada.account.address, usdt.address, U(10), U(10), id("x")]);
    await reverts(team.write.advance([id("c2"), ada.account.address, usdt.address, U(10), U(10), id("x")]), "TooManyOpen");
    await reverts(team.write.retire([id("c1"), U(11), id("p")]), "SpentExceedsAdvance");
    await reverts(team.write.retire([id("c1"), U(9), "0x0000000000000000000000000000000000000000000000000000000000000000"]), "EmptyProof");
    await team.write.retire([id("c1"), U(9), id("p")]);
    const a = await team.read.advances([id("c1")]);
    expect(a[6]).to.equal(U(9));
    await team.write.advance([id("c2"), ada.account.address, usdt.address, U(10), U(10), id("x")]);
    await reverts(team.write.setMember([outsider.account.address, U(1), U(1), 1], { account: outsider.account }), "NotFloat");
    await reverts(team.write.mark([cngn.address], { account: outsider.account }), "NotFloat");
    await reverts(team.write.advance([id("c3"), outsider.account.address, usdt.address, U(1), U(1), id("x")]), "NotMember");
  });

  it("the factory makes one team per float with the default currencies", async () => {
    const { floatW, cngn, factory, team } = await setup();
    expect(getAddress(await team.read.float())).to.equal(getAddress(floatW.account.address));
    expect(await team.read.payable_([cngn.address])).to.equal(true);
    await reverts(factory.write.create([U(1)]), "AlreadyCreated");
  });
});
