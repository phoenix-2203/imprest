import { expect } from "chai";
import hre from "hardhat";
import { getAddress } from "viem";

describe("ImprestFactory", () => {
  it("makes the caller the float of a new policy, once", async () => {
    const [biz] = await hre.viem.getWalletClients();
    const token = await hre.viem.deployContract("MockToken");
    const factory = await hre.viem.deployContract("ImprestFactory", [token.address]);
    await factory.write.create([5_000_000_000n]);
    const policyAddr = await factory.read.policyOf([biz.account.address]);
    const policy = await hre.viem.getContractAt("ImprestPolicy", policyAddr);
    expect(getAddress(await policy.read.float())).to.equal(getAddress(biz.account.address));
    expect(getAddress(await policy.read.token())).to.equal(getAddress(token.address));
    expect(await policy.read.floatDailyCap()).to.equal(5_000_000_000n);
    try {
      await factory.write.create([1n]);
      expect.fail("second create should revert");
    } catch (e: any) {
      expect(String(e.message)).to.contain("AlreadyCreated");
    }
  });
});
