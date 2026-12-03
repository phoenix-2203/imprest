import { expect } from "chai";
import hre from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { encodeFunctionData, keccak256, parseAbi, toHex, getAddress, type Hex } from "viem";

const U = (n: number) => BigInt(Math.round(n * 1e6));
const id = (s: string): Hex => keccak256(toHex(s));
const reactorAbi = parseAbi(["function swap(address,uint256,address,uint256)"]);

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
  await usdt.write.approve([team.address, 2n ** 255n]);
  await team.write.setMember([ada.account.address, U(100), U(150), 1]); // $100 a request, $150 a day, 1 open
  const swap = (usdIn: number, tokenOut: Hex, out: number) =>
    encodeFunctionData({ abi: reactorAbi, functionName: "swap", args: [usdt.address, U(usdIn), tokenOut, U(out)] });
  return { floatW, ada, bayo, outsider, usdt, cngn, idrx, reactor, factory, team, swap };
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
    await team.write.advance([id("a1"), ada.account.address, usdt.address, U(40), U(40), "0x", id("domain")]);
    expect(await usdt.read.balanceOf([ada.account.address])).to.equal(U(40));
    const a = await team.read.advances([id("a1")]);
    expect(a[5]).to.equal(U(40)); // usdCost
  });

  it("pays in the member's currency through Textile, counts the USD₮ really spent, returns the rest", async () => {
    const { floatW, ada, usdt, cngn, team, swap } = await setup();
    const before = await usdt.read.balanceOf([floatW.account.address]);
    // Quote: up to $60 for ₦80,000; the swap uses $55.5 and yields ₦80,100.
    await team.write.advance([id("a2"), ada.account.address, cngn.address, U(80_000), U(60), swap(55.5, cngn.address, 80_100), id("venue")]);
    expect(await cngn.read.balanceOf([ada.account.address])).to.equal(U(80_100));
    expect(await usdt.read.balanceOf([floatW.account.address])).to.equal(before - U(55.5));
    expect(await usdt.read.balanceOf([team.address])).to.equal(0n);
    const [left] = await team.read.remainingToday([ada.account.address]);
    expect(left).to.equal(U(150 - 55.5));
  });

  it("refuses a swap that delivers less than promised, and currencies the owner hasn't allowed", async () => {
    const { ada, cngn, idrx, team, swap } = await setup();
    await reverts(team.write.advance([id("a3"), ada.account.address, cngn.address, U(80_000), U(60), swap(55, cngn.address, 79_000), id("x")]), "ShortSwap");
    await reverts(team.write.advance([id("a4"), ada.account.address, idrx.address, U(1_000), U(60), swap(55, idrx.address, 1_000), id("x")]), "CurrencyNotAllowed");
    await team.write.setCurrency([idrx.address, true]);
    await team.write.advance([id("a5"), ada.account.address, idrx.address, U(1_000), U(60), swap(55, idrx.address, 1_000), id("x")]);
  });

  it("enforces per-request, daily and team caps on the USD₮ actually spent", async () => {
    const { ada, bayo, usdt, cngn, team, swap } = await setup();
    // The agent claims a small maxUsd but the swap would need more: it simply fails (can't spend what wasn't pulled).
    await reverts(team.write.advance([id("b1"), ada.account.address, cngn.address, U(1), U(120), swap(110, cngn.address, 1), id("x")]), "OverRequestCap");
    await team.write.advance([id("b2"), ada.account.address, usdt.address, U(90), U(90), "0x", id("x")]);
    await team.write.retire([id("b2"), U(90), id("proof")]);
    await reverts(team.write.advance([id("b3"), ada.account.address, usdt.address, U(70), U(70), "0x", id("x")]), "OverMemberDailyCap");
    await team.write.setMember([bayo.account.address, U(1000), U(1000), 1]);
    await reverts(team.write.advance([id("b4"), bayo.account.address, usdt.address, U(420), U(420), "0x", id("x")]), "OverTeamDailyCap");
    await time.increase(86_400);
    await team.write.advance([id("b5"), bayo.account.address, usdt.address, U(420), U(420), "0x", id("x")]);
  });

  it("no new advance until the last one is retired against proof; strangers can't touch the rules", async () => {
    const { ada, outsider, usdt, team } = await setup();
    await team.write.advance([id("c1"), ada.account.address, usdt.address, U(10), U(10), "0x", id("x")]);
    await reverts(team.write.advance([id("c2"), ada.account.address, usdt.address, U(10), U(10), "0x", id("x")]), "TooManyOpen");
    await reverts(team.write.retire([id("c1"), U(11), id("p")]), "SpentExceedsAdvance");
    await reverts(team.write.retire([id("c1"), U(9), "0x0000000000000000000000000000000000000000000000000000000000000000"]), "EmptyProof");
    await team.write.retire([id("c1"), U(9), id("p")]);
    const a = await team.read.advances([id("c1")]);
    expect(a[6]).to.equal(U(9));
    await team.write.advance([id("c2"), ada.account.address, usdt.address, U(10), U(10), "0x", id("x")]);
    await reverts(team.write.setMember([outsider.account.address, U(1), U(1), 1], { account: outsider.account }), "NotFloat");
    await reverts(team.write.advance([id("c3"), outsider.account.address, usdt.address, U(1), U(1), "0x", id("x")]), "NotMember");
  });

  it("the factory makes one team per float with the default currencies", async () => {
    const { floatW, cngn, factory, team } = await setup();
    expect(getAddress(await team.read.float())).to.equal(getAddress(floatW.account.address));
    expect(await team.read.payable_([cngn.address])).to.equal(true);
    await reverts(factory.write.create([U(1)]), "AlreadyCreated");
  });
});
