import { HardhatUserConfig } from "hardhat/config";
import "@nomicfoundation/hardhat-toolbox";

const accounts = process.env.PRIVATE_KEY ? [process.env.PRIVATE_KEY] : [];

const config: HardhatUserConfig = {
  solidity: {
    version: "0.8.20",
    settings: {
      optimizer: {
        enabled: true,
        runs: 200,
      },
    },
  },
  networks: {
    hardhat: {
      chainId: 31337,
    },
    // Hyperliquid HyperEVM.
    // NOTE: HyperEVM small blocks cap at 3M gas. Deploying KapalicarsiAccount or
    // any non-trivial contract requires opting into BIG blocks (30M) first by
    // sending the L1 action {"type":"evmUserModify","usingBigBlocks":true} from the
    // deployer, then unsetting it. See docs/ARCHITECTURE.md.
    hyperliquid: {
      url: process.env.HYPEREVM_RPC || "https://rpc.hyperliquid.xyz/evm",
      accounts,
      chainId: 999,
    },
    hyperliquidTestnet: {
      url: process.env.HYPEREVM_TESTNET_RPC || "https://rpc.hyperliquid-testnet.xyz/evm",
      accounts,
      chainId: 998,
    },
  },
  paths: {
    sources: "./contracts",
    tests: "./test",
    cache: "./cache",
    artifacts: "./artifacts",
  },
};

export default config;
