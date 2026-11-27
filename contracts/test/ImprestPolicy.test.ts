import { expect } from "chai";
import hre from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { keccak256, toHex, getAddress, type Hex } from "viem";

const N = (naira: number) => BigInt(naira) * 10n ** 6n; // cNGN in 6-decimal units
const id = (s: string): Hex => keccak256(toHex(s));

async function setup() {
  const [floatW, staffA, staffB, outsider] = await hre.viem.getWalletClients();
  const token = await hre.viem.deployContract("MockToken");
  const policy = await hre.viem.deployContract("ImprestPolicy", [floatW.account.address, token.address, N(100_000)]);
  await token.write.mint([floatW.account.address, N(1_000_000)]);
  await token.write.approve([policy.address, 2n ** 255n]); // float approves the policy once
  // staffA: up to 20k per request, 30k a day, 1 open advance
  await policy.write.setStaff([staffA.account.address, N(20_000), N(30_000), 1]);
  return { floatW, staffA, staffB, outsider, token, policy };
}

async function expectRevert(p: Promise<unknown>, error: string) {
  try {
    await p;
  } catch (e: any) {
    expect(String(e?.message ?? e)).to.contain(error);
    return;
  }
  expect.fail(`expected revert ${error}`);
}

describe("ImprestPolicy", () => {
  it("pays a registered staff member and records the advance", async () => {
    const { staffA, token, policy } = await setup();
    await policy.write.disburse([id("r1"), staffA.account.address, N(8_000), id("diesel")]);
    expect(await token.read.balanceOf([staffA.account.address])).to.equal(N(8_000));
    const adv = await policy.read.advances([id("r1")]);
    expect(getAddress(adv[0])).to.equal(getAddress(staffA.account.address));
    expect(adv[3]).to.equal(N(8_000));
    const s = await policy.read.staff([staffA.account.address]);
    expect(s[1]).to.equal(1); // openAdvances
  });

  it("only the float can call it", async () => {
    const { staffA, outsider, policy } = await setup();
    const asOutsider = await hre.viem.getContractAt("ImprestPolicy", policy.address, { client: { wallet: outsider } });
    await expectRevert(asOutsider.write.disburse([id("x"), staffA.account.address, N(1), id("m")]), "NotFloat");
    await expectRevert(asOutsider.write.setStaff([outsider.account.address, N(1), N(1), 1]), "NotFloat");
    await expectRevert(asOutsider.write.retire([id("x"), 0n, id("r")]), "NotFloat");
  });

  it("refuses people the owner never registered, or removed", async () => {
    const { staffA, staffB, policy } = await setup();
    await expectRevert(policy.write.disburse([id("r1"), staffB.account.address, N(1_000), id("m")]), "NotStaff");
    await policy.write.removeStaff([staffA.account.address]);
    await expectRevert(policy.write.disburse([id("r2"), staffA.account.address, N(1_000), id("m")]), "NotStaff");
  });

  it("enforces the per-request cap and rejects zero and duplicate ids", async () => {
    const { staffA, policy } = await setup();
    await expectRevert(policy.write.disburse([id("r1"), staffA.account.address, N(20_001), id("m")]), "OverRequestCap");
    await expectRevert(policy.write.disburse([id("r1"), staffA.account.address, 0n, id("m")]), "ZeroAmount");
    await policy.write.setStaff([staffA.account.address, N(20_000), N(30_000), 5]);
    await policy.write.disburse([id("r1"), staffA.account.address, N(1_000), id("m")]);
    await expectRevert(policy.write.disburse([id("r1"), staffA.account.address, N(1_000), id("m")]), "DuplicateId");
  });

  it("won't pay again until the last advance is retired against a receipt", async () => {
    const { staffA, policy } = await setup();
    await policy.write.disburse([id("r1"), staffA.account.address, N(5_000), id("m")]);
    await expectRevert(policy.write.disburse([id("r2"), staffA.account.address, N(5_000), id("m")]), "TooManyOpenAdvances");
    await policy.write.retire([id("r1"), N(4_500), id("receipt-photo")]);
    const adv = await policy.read.advances([id("r1")]);
    expect(adv[4]).to.equal(N(4_500)); // spent
    await policy.write.disburse([id("r2"), staffA.account.address, N(5_000), id("m")]);
  });

  it("checks retirements", async () => {
    const { staffA, policy } = await setup();
    await expectRevert(policy.write.retire([id("nope"), 0n, id("r")]), "UnknownAdvance");
    await policy.write.disburse([id("r1"), staffA.account.address, N(5_000), id("m")]);
    await expectRevert(policy.write.retire([id("r1"), N(5_001), id("r")]), "SpentExceedsAdvance");
    await expectRevert(policy.write.retire([id("r1"), N(5_000), "0x" + "00".repeat(32) as Hex]), "EmptyReceipt");
    await policy.write.retire([id("r1"), N(5_000), id("r")]);
    await expectRevert(policy.write.retire([id("r1"), N(5_000), id("r")]), "AlreadyRetired");
  });

  it("enforces each person's daily cap and resets it the next UTC day", async () => {
    const { staffA, policy } = await setup();
    await policy.write.setStaff([staffA.account.address, N(20_000), N(30_000), 10]);
    await policy.write.disburse([id("r1"), staffA.account.address, N(20_000), id("m")]);
    await expectRevert(policy.write.disburse([id("r2"), staffA.account.address, N(10_001), id("m")]), "OverStaffDailyCap");
    await policy.write.disburse([id("r2"), staffA.account.address, N(10_000), id("m")]);
    await time.increase(24 * 60 * 60);
    await policy.write.disburse([id("r3"), staffA.account.address, N(20_000), id("m")]);
  });

  it("enforces the whole float's daily cap across staff", async () => {
    const { staffA, staffB, policy } = await setup();
    await policy.write.setFloatDailyCap([N(25_000)]);
    await policy.write.setStaff([staffB.account.address, N(20_000), N(30_000), 1]);
    await policy.write.disburse([id("r1"), staffA.account.address, N(15_000), id("m")]);
    await expectRevert(policy.write.disburse([id("r2"), staffB.account.address, N(15_000), id("m")]), "OverFloatDailyCap");
    const [staffLeft, floatLeft] = await policy.read.remainingToday([staffB.account.address]);
    expect(staffLeft).to.equal(N(30_000));
    expect(floatLeft).to.equal(N(10_000));
  });
});
