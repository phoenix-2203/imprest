/**
 * The named user. Fill this in only with the business's consent; the landing and proof pages show
 * an honest "first groups onboarding" state while it is null. Never invent a quote.
 */
export type CaseStudy = {
  business: string;
  place: string;
  uses: string; // what they use Imprest for, in their words or a plain summary they approved
  staff: number;
  changed: string; // what changed for them
  quote?: { text: string; who: string };
  photo?: string; // /brand/... only with consent
  wallet: string; // their group wallet, so every claim links to Celo
};

export const CASE_STUDY: CaseStudy | null = {
  business: "Quabnix Labs",
  place: "Nigeria",
  uses: "Paying for the VPS subscription behind the projects they build for hackathons.",
  staff: 2,
  changed:
    "Before, whoever ran short had to ask the other partner for money every time a subscription came due. Now they keep one shared float that both can top up, draw from it whenever a development cost comes up, and every payment comes with proof.",
  quote: { text: "We just fund the float and take what we need for the build, and everything is transparent, with proof for every payment.", who: "Quab, Co-founder, Quabnix Labs" },
  wallet: "0xec509acEb3A67083F701fa330cD5b0F4cBDb089e",
};
