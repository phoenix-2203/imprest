// Deploys ImprestFactory on Celo mainnet, bound to cNGN.
// Run on your own machine:  DEPLOYER_PRIVATE_KEY=0x... npx hardhat run scripts/deploy.ts --network celo
// (or put DEPLOYER_PRIVATE_KEY in your shell from a password manager; never commit it)
import hre from "hardhat";

const CNGN = "0xF6829D7393dAe24509eb1E52eE8e572e2E271a4f";

async function main() {
  const pub = await hre.viem.getPublicClient();
  const chainId = await pub.getChainId();
  if (chainId !== 42220) throw new Error(`expected Celo mainnet (42220), got ${chainId}`);
  const factory = await hre.viem.deployContract("ImprestFactory", [CNGN]);
  console.log("ImprestFactory:", factory.address);
  console.log("Put this in .env as FACTORY_ADDRESS");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
