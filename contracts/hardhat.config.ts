import "@nomicfoundation/hardhat-viem";
import { subtask } from "hardhat/config";
import { TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD } from "hardhat/builtin-tasks/task-names";
import type { HardhatUserConfig } from "hardhat/config";
import path from "node:path";

// Use the solc-js compiler from npm when its version matches (no native download needed).
// Otherwise fall back to Hardhat's normal download.
subtask(TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD).setAction(async ({ solcVersion }, _hre, runSuper) => {
  try {
    const pkg = require.resolve("solc/package.json", { paths: [__dirname] });
    if (require(pkg).version === solcVersion) {
      return { compilerPath: path.join(path.dirname(pkg), "soljson.js"), isSolcJs: true, version: solcVersion, longVersion: `${solcVersion}+commit.e11b9ed9` };
    }
  } catch {}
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
