// Deploys ImprestTeamFactory (v2, any currency) on Celo mainnet.
// Run on your own machine; the key is read from your shell, never typed into a file:
//   read -s DEPLOYER_PRIVATE_KEY && export DEPLOYER_PRIVATE_KEY && npx hardhat run scripts/deploy-team.ts --network celo; unset DEPLOYER_PRIVATE_KEY
// Addresses from Textile FX's address book (fx-docs.textilecredit.com/protocol/address-book.html), Celo section.
import hre from "hardhat";

const USDT = "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e";
const REACTOR = "0xa9AA0a64769cBed4d3B1Ceb4Df01CdE915C235b3"; // Textile LimitOrderReactor on Celo
const CURRENCIES = {
  cNGN: "0xF6829D7393dAe24509eb1E52eE8e572e2E271a4f", // Nigerian naira, 6 decimals
  IDRX: "0x18Bc5bcC660cf2B9cE3cd51a404aFe1a0cBD3C22", // Indonesian rupiah, 2 decimals
  wBRL: "0xD76f5Faf6888e24D9F04Bf92a0c8B921FE4390e0", // Brazilian real, 18
  wARS: "0x0DC4F92879B7670e5f4e4e6e3c801D229129D90D", // Argentine peso, 18
  wMXN: "0x337E7456B420bD3481e7FA61fA9850343d610d34", // Mexican peso, 18
  wCOP: "0x8a1D45e102e886510e891d2Ec656a708991e2D76", // Colombian peso, 18
} as const;

async function main() {
  const pub = await hre.viem.getPublicClient();
  if ((await pub.getChainId()) !== 42220) throw new Error("expected Celo mainnet (42220)");
  const factory = await hre.viem.deployContract("ImprestTeamFactory", [USDT, REACTOR, Object.values(CURRENCIES)]);
  console.log("ImprestTeamFactory:", factory.address);
  console.log("Put this in .env as TEAM_FACTORY_ADDRESS");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
