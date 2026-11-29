/** Fixed, checkable facts the pages cite. Everything else comes from the API or the chain. */
export const FACTS = {
  factory: "0x7e8DEA3FF18Cb2c267Fca6f0814DC2c55F1A25FC",
  erc8004Registry: "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432",
  textileReactor: "0xa9AA0a64769cBed4d3B1Ceb4Df01CdE915C235b3",
  cNGN: "0xF6829D7393dAe24509eb1E52eE8e572e2E271a4f",
  usdt: "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e",
  attribution: "altana,imprest,celo_9bf0687adf2f",
  repo: "https://github.com/phoenix-2203/imprest",
  /** Our own test store (labelled team everywhere). */
  teamStore: {
    wallet: "0xB8CF50adcd23ab9DA5987033be829c99f0299F21",
    policy: "0x912784F74e70B81d82E41ff60FdbCBDfB289E4d8",
    firstConversion: { tx: "0x5aad7d9751f211b3016b83ae77f0ba18aafa21d7df814c4e2b7c2a19dba1840d", paid: 1.389, got: 2000 },
    firstPayout: "0xd457ae63293c67b069a3af3d70dedc51222af0f121750924031f18233ef27b60",
  },
} as const;

export const agentPage = (agentId: string | number) => `https://8004scan.io/agents/celo/${agentId}`;
