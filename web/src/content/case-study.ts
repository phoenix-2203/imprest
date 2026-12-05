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

export const CASE_STUDY: CaseStudy | null = null;
