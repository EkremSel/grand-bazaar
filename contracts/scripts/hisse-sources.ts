/**
 * Coinbase tokenized stocks on Base mainnet that have a Chainlink NAV/reference feed
 * (from https://api.coinbase.com/v1/tokenized-stocks/nav-feeds, checked 2026-12-04).
 * All feeds report 8 decimals and are titled "Coinbase <TICKER>".
 */
export interface HisseSource {
  symbol: string; // underlying ticker
  token: string; // tokenized stock (e.g. NVDAc) on Base mainnet
  feed: string; // NAV/reference feed on Base mainnet
}

export const HISSE_SOURCES: HisseSource[] = [
  { symbol: "NVDA", token: "0xb20000000000000000000078ee7ce2fE4908108C", feed: "0x04689a41629776563E6822F76f2e57D148d28513" },
  { symbol: "TSLA", token: "0xb2000000000000000000001e800a7f5189430cD0", feed: "0xFaf869185383a24F8cb00e27BdA6b63B9905DCb4" },
  { symbol: "AAPL", token: "0xb200000000000000000000C2e324d24d7eEcd1fb", feed: "0x787f13dEa48Db0897CbCDD985de77809D837F988" },
  { symbol: "MSFT", token: "0xB200000000000000000000Ab99cFa739E253872B", feed: "0xeB10A6c9aa7E537aEd766C08c35Dae35B321b18c" },
  { symbol: "META", token: "0xb2000000000000000000008bC8786B856E61707C", feed: "0x6526aE6797A76123638b863AeE4dD27Ba4E4b27D" },
  { symbol: "AMZN", token: "0xb200000000000000000000d9192b6B456483C2E8", feed: "0x06A8E4b3aBB3B7543d8396FB2B763d22820cB295" },
  { symbol: "GOOGL", token: "0xb2000000000000000000002D0BA3164cc74f58B7", feed: "0x5bF49E0ffA937CE2FfF033c739aD7C634c4D34F2" },
];

export const AGGREGATOR_ABI = [
  "function decimals() view returns (uint8)",
  "function description() view returns (string)",
  "function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)",
  "function getRoundData(uint80) view returns (uint80, int256, uint256, uint256, uint80)",
];

export const BASE_MAINNET_RPC = process.env.BASE_RPC_URL || "https://mainnet.base.org";
