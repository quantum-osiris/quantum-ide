/**
 * Single source for company identity and contact details shown on the site (footer, /consulting).
 *
 * TODO(owner): confirm before launch. The legal name, street address, CAGE code and contact details below
 * were supplied by the owner and carried over from the previous footer and /consulting page. They have not
 * been checked against SAM.gov or another approved company record in this change.
 *
 * Erasable TypeScript, no imports, so `node --test` and every other module can load it.
 */
export const COMPANY = {
  legalName: "Agile Defense Systems LLC",
  street: "861 Corporate Dr.",
  locality: "Lexington, KY 40503, USA",
  city: "Lexington",
  region: "KY",
  cageCode: "9HUP5",
  contactName: "Devin Phillip Davis",
  contactEmail: "engineering@quantumosiris.com",
  contactPhoneDisplay: "(859) 513-2080",
  contactPhoneE164: "+18595132080",
  githubUrl: "https://github.com/quantum-osiris",
  /** Who vouches for the fields above. Change only after checking an approved record. */
  verificationStatus: "OWNER_PROVIDED_NOT_INDEPENDENTLY_VERIFIED",
} as const
