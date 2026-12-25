// The choices that the CRM fixes, without the SDK: the rules check them and the pages offer them.
export const COMPANY_TYPES = ["Customer", "Prospect", "Supplier", "Partner"] as const;
export const COMPANY_SIZES = ["1-10", "11-50", "51-200", "201-500", "500+"] as const;
export const DEAL_SOURCES = [
  "Referral",
  "Website",
  "Trade fair",
  "Outbound",
  "Existing customer",
] as const;
