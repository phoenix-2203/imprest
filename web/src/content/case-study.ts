/**
 * The named user. Fill this in only with the business's consent; the landing and proof pages show
 * an honest "first groups onboarding" state while it is null. Never invent a quote.
 */
export type CaseStudy = {
  business: string;
  place?: string;
  uses: string; // what they use Imprest for, in their words or a plain summary they approved
  staff: number;
  changed?: string; // what changed for them, in their words
  did?: string; // what they've done so far, read from their own transactions on Celo
  quote?: { text: string; who: string };
  photo?: string; // /brand/... only with consent
  wallet: string; // their group wallet, so every claim links to Celo
};

const QUABNIX: CaseStudy = {
  business: "Quabnix Labs",
  place: "Nigeria",
  uses: "Paying for the VPS subscription behind the projects they build for hackathons.",
  staff: 2,
  changed:
    "Before, whoever ran short had to ask the other partner for money every time a subscription came due. Now they keep one shared float that both can top up, draw from it whenever a development cost comes up, and every payment comes with proof.",
  quote: { text: "We just fund the float and take what we need for the build, and everything is transparent, with proof for every payment.", who: "Quab, Co-founder, Quabnix Labs" },
  wallet: "0xec509acEb3A67083F701fa330cD5b0F4cBDb089e",
};

const MINI_KITCHEN: CaseStudy = {
  business: "Mini Kitchen",
  uses: "A Web3 community whose members work together and help each other, sharing the cost of bills like VPS hosting, Discord, Claude and other subscriptions.",
  staff: 3,
  changed:
    "Members chip in for shared bills, but paying used to wait until a dev or team member was around, with the money sitting in one person's wallet. Now it sits in the group's float, and whoever needs to pay a bill can, with a receipt to show for it.",
  did: "₦60,000 for their Claude plan, ₦9,900 for X Premium, ₦3,000 for Discord Nitro and $2 of gas for a mint, each closed with a receipt. A ₦5,000 advance they didn't need came back in full and was swapped back to USD₮ within seconds. Five advances, five closed.",
  quote: {
    text: "Paying our bills used to mean waiting until a dev or team member was around. With Imprest, the money doesn't sit in one person's wallet while we wait. We've already used it to pay some of our December bills, and honestly, we like it.",
    who: "Team member (CM), Mini Kitchen",
  },
  wallet: "0x951121D4eb582B9a964eBEc9c16BC29E48892DBb",
};

const FRANCIS_GIVEAWAY: CaseStudy = {
  business: "Francis' Giveaway Float",
  uses: "A community giveaway sponsored by Francis: members claimed a small advance each, first come, first paid.",
  staff: 5,
  changed:
    "Sponsoring a giveaway across regions used to mean swapping and sending local currency to each person. With Imprest, Francis funded one USD₮ float and each member claimed in their own currency.",
  did: "Five members were paid within four minutes of the float opening, each in the currency they chose: naira, Argentine pesos or USD₮, for airtime, data, lunch, food and a battery.",
  quote: {
    text: "Running the giveaway with Imprest was fun and easy. I didn't have to swap and send local currencies to people in different regions: each community member claimed in their own currency, and I never had to swap anything for them.",
    who: "Francis, sponsor",
  },
  wallet: "0x23537A98006374fea6937606Ce22E85Bd19Bdd33",
};

const OJAJUNI_FAMILY: CaseStudy = {
  business: "Ojajuni Family Pot",
  uses: "A family: Mum funds one pot, and her two sons in school ask for what they need from their phones.",
  staff: 2,
  changed:
    "The boys used to have to reach Mum before they could get money for school needs. Now she funds the pot, they're paid in seconds within the limits she set, and they send proof of what they bought.",
  did: "₦11,500 for school manuals and ₦2,000 for airtime, both closed with receipts (₦1,999 of the ₦2,000 was spent, and Mum forgave the ₦1). The family's float is registered as an agent on Celo, ERC-8004 #10336.",
  quote: { text: "I love that I don't have to be available before the kids get their money. I really enjoyed the process.", who: "Mrs Ojajuni, Mom" },
  wallet: "0xf3e4b55847B36DE60BC427A09782F07F536d2A8C",
};

/** Named users, each with their consent. Empty: the pages show an honest "first groups onboarding" state. */
export const CASE_STUDIES: CaseStudy[] = [MINI_KITCHEN, OJAJUNI_FAMILY, FRANCIS_GIVEAWAY, QUABNIX];
