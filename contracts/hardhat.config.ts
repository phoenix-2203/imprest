import "@nomicfoundation/hardhat-viem";
import { subtask } from "hardhat/config";
import { TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD } from "hardhat/builtin-tasks/task-names";
import type { HardhatUserConfig } from "hardhat/config";
import path from "node:path";

// Use the solc-js compiler from npm instead of downloading a native binary.
subtask(TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD).setAction(async ({ solcVersion }, _hre, runSuper) => {
  if (solcVersion === "0.8.24") {
    const compilerPath = path.join(path.dirname(require.resolve("solc/package.json")), "soljson.js");
    return { compilerPath, isSolcJs: true, version: solcVersion, longVersion: "0.8.24+commit.e11b9ed9" };
  }
  return runSuper();
});

const deployer = process.env.DEPLOYER_PRIVATE_KEY;

const config: HardhatUserConfig = {
  solidity: { version: "0.8.24", settings: { optimizer: { enabled: true, runs: 500 }, evmVersion: "cancun" } },
  networks: {
    celo: {
      url: process.env.CELO_RPC_URL ?? "https://forno.celo.org",
      chainId: 42220,
      accounts: deployer ? [deployer] : [],
    },
  },
};
export default config;
