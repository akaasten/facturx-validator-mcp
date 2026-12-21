export type FacturXProfile =
  | "MINIMUM"
  | "BASIC WL"
  | "BASIC"
  | "EN 16931"
  | "EXTENDED"
  | "UNKNOWN";

export interface ProfileDefinition {
  id: Exclude<FacturXProfile, "UNKNOWN">;
  name: string;
  urns: string[];
  en16931Compliant: boolean;
  includesLineItems: boolean;
  french2026Ready: string;
  descriptionEn: string;
  descriptionFr: string;
  typicalUseCases: string[];
}

export const FACTURX_PROFILES: ProfileDefinition[] = [
  {
    id: "MINIMUM",
    name: "MINIMUM",
    urns: [
      "urn:factur-x.eu:1p0:minimum",
      "urn:zugferd.de:2p0:minimum",
      "urn:zugferd.de:2p1:minimum"
    ],
    en16931Compliant: false,
    includesLineItems: false,
    french2026Ready:
      "Not sufficient for standard B2B domestic e-invoicing (lacks line items and full VAT breakdown). Only covers minimal header metadata.",
    descriptionEn:
      "Minimal header-only profile containing invoice number, date, seller/buyer identifiers, and grand totals. Designed for simple archiving or basic automated routing, not full EN 16931 processing.",
    descriptionFr:
      "Profil minimal d'en-tete contenant numero de facture, date, identifiants vendeur/acheteur et totaux. Concu pour l'archivage ou le routage simple, insuffisant pour la facturation electronique B2B standard.",
    typicalUseCases: [
      "Basic PDF archiving with machine-readable totals",
      "Legacy ERP workflows before full EN 16931 adoption"
    ]
  },
  {
    id: "BASIC WL",
    name: "BASIC WL (Without Lines)",
    urns: [
      "urn:factur-x.eu:1p0:basicwl",
      "urn:zugferd.de:2p0:basicwl",
      "urn:zugferd.de:2p1:basicwl"
    ],
    en16931Compliant: false,
    includesLineItems: false,
    french2026Ready:
      "Not sufficient for full French B2B e-invoicing when line-level details are required, though useful as an intermediate header+VAT summary format.",
    descriptionEn:
      "Header-and-VAT-breakdown profile without invoice lines. Includes payment terms, bank details, allowances/charges, and tax category summaries.",
    descriptionFr:
      "Profil avec en-tete et ventilation TVA sans lignes de facture. Inclut les conditions de paiement, coordonnees bancaires et remises/frais globaux.",
    typicalUseCases: [
      "Automated accounts payable booking at VAT-rate level",
      "Invoices where line details stay only in the visual PDF"
    ]
  },
  {
    id: "BASIC",
    name: "BASIC",
    urns: [
      "urn:cen.eu:en16931:2017#compliant#urn:factur-x.eu:1p0:basic",
      "urn:cen.eu:en16931:2017#compliant#urn:zugferd.de:2p0:basic",
      "urn:cen.eu:en16931:2017#compliant#urn:zugferd.de:2p1:basic"
    ],
    en16931Compliant: true,
    includesLineItems: true,
    french2026Ready:
      "EN 16931 compliant with basic line items. Accepted for simple B2B invoices, though EN 16931 (Comfort) is the recommended baseline for France 2026-2027.",
    descriptionEn:
      "Subset of EN 16931 that includes mandatory invoice line items (description, quantity, unit price, net amount, VAT rate) alongside header and VAT summary.",
    descriptionFr:
      "Sous-ensemble de la norme EN 16931 incluant les lignes de facture essentielles (designation, quantite, prix unitaire, montant HT, taux de TVA) et les totaux.",
    typicalUseCases: [
      "Simple B2B product or service invoices needing EN 16931 compliance",
      "SMEs emitting straightforward itemized invoices"
    ]
  },
  {
    id: "EN 16931",
    name: "EN 16931 (COMFORT)",
    urns: [
      "urn:cen.eu:en16931:2017",
      "urn:cen.eu:en16931:2017#compliant#urn:factur-x.eu:1p0:en16931",
      "urn:cen.eu:en16931:2017#compliant#urn:factur-x.eu:1p0:comfort",
      "urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0"
    ],
    en16931Compliant: true,
    includesLineItems: true,
    french2026Ready:
      "Recommended target profile for the French 2026-2027 e-invoicing mandate (Socle minimum EN 16931 via PA/PDP).",
    descriptionEn:
      "Full European semantic model (EN 16931) covering all core business terms for B2B and B2G electronic invoicing, including full party identifiers, delivery details, line-level allowances/charges, and tax breakdown.",
    descriptionFr:
      "Modele semantique europeen complet (EN 16931). Profil de reference recommande pour la reforme francaise 2026-2027 et les marches publics europeens.",
    typicalUseCases: [
      "French 2026-2027 B2B e-invoicing reform compliance",
      "European B2G (Chorus Pro / Peppol) and cross-border B2B invoicing"
    ]
  },
  {
    id: "EXTENDED",
    name: "EXTENDED",
    urns: [
      "urn:cen.eu:en16931:2017#conformant#urn:factur-x.eu:1p0:extended",
      "urn:cen.eu:en16931:2017#conformant#urn:zugferd.de:2p0:extended",
      "urn:cen.eu:en16931:2017#conformant#urn:zugferd.de:2p1:extended"
    ],
    en16931Compliant: true,
    includesLineItems: true,
    french2026Ready:
      "EN 16931 conformant superset. Accepted for French 2026-2027 e-invoicing when extra sector or ERP data is needed.",
    descriptionEn:
      "Superset of EN 16931 adding extended commercial fields such as multiple delivery locations, complex discounts, multi-order references, and logistics metadata.",
    descriptionFr:
      "Extension de la norme EN 16931 ajoutant des donnees metier avancees (livraisons multiples, remises complexes, references de commandes multiples, logistique).",
    typicalUseCases: [
      "Retail, logistics, manufacturing, and multi-site ERP billing",
      "Complex B2B contracts requiring extra structured metadata beyond EN 16931"
    ]
  }
];

export function detectProfile(guidelineId: string | undefined): FacturXProfile {
  if (!guidelineId) return "UNKNOWN";
  const normalized = guidelineId.trim().toLowerCase();

  if (normalized.includes(":extended")) return "EXTENDED";
  if (normalized.includes(":basicwl")) return "BASIC WL";
  if (normalized.includes(":basic")) return "BASIC";
  if (normalized.includes(":minimum")) return "MINIMUM";
  if (
    normalized === "urn:cen.eu:en16931:2017" ||
    normalized.includes(":en16931") ||
    normalized.includes(":comfort") ||
    normalized.includes("xrechnung")
  ) {
    return "EN 16931";
  }

  return "UNKNOWN";
}

export interface ProfileExplanationResult {
  requestedProfile: string | null;
  profiles: ProfileDefinition[];
  frenchReform2026_2027: {
    timeline: {
      september2026: string;
      september2027: string;
    };
    recommendedProfiles: string[];
    mandatoryIdentifiers: string[];
    routing: string;
  };
  onlineTool: {
    name: string;
    url: string;
    note: string;
  };
  summary: string;
}

export function explainFacturXProfile(
  profile?: string,
  language: "en" | "fr" = "en"
): ProfileExplanationResult {
  const normalizedInput = profile?.trim().toUpperCase();
  let matchedProfiles = FACTURX_PROFILES;

  if (normalizedInput) {
    const alias = normalizedInput === "COMFORT" ? "EN 16931" : normalizedInput;
    const filtered = FACTURX_PROFILES.filter(
      (p) => p.id === alias || p.name.toUpperCase().includes(alias)
    );
    if (filtered.length > 0) {
      matchedProfiles = filtered;
    }
  }

  const frenchReform = {
    timeline: {
      september2026:
        language === "fr"
          ? "1er septembre 2026 : reception obligatoire pour toutes les entreprises assujetties a la TVA en France, et emission obligatoire pour les grandes entreprises et ETI."
          : "September 1, 2026: Mandatory e-invoice reception for all VAT-registered businesses in France, and mandatory issuance for large enterprises and mid-cap companies (ETI).",
      september2027:
        language === "fr"
          ? "1er septembre 2027 : emission obligatoire pour les PME, TPE et micro-entreprises."
          : "September 1, 2027: Mandatory e-invoice issuance for SMEs (PME) and micro-enterprises."
    },
    recommendedProfiles: ["EN 16931", "EXTENDED", "BASIC (simplified B2B cases)"],
    mandatoryIdentifiers: [
      "BT-30 Seller SIREN (9 digits, schemeID=\"0002\")",
      "BT-47 Buyer SIREN (9 digits, schemeID=\"0002\")",
      "BT-31 Seller VAT number (ex. FR + 11 chars)",
      "BT-3 Invoice TypeCode (380 invoice, 381 credit note)",
      "BT-109 / BT-110 / BT-112 consistent HT, TVA, and TTC totals"
    ],
    routing:
      language === "fr"
        ? "Les factures doivent transiter par une Plateforme Agreee (PA, ex-PDP) en respectant le socle EN 16931 (Factur-X, UBL ou CII)."
        : "Invoices must be exchanged through an accredited Plateforme Agreee (PA, formerly PDP) using EN 16931 compliant formats (Factur-X, UBL, or CII)."
  };

  const summary =
    language === "fr"
      ? `Factur-X definit 5 profils (MINIMUM, BASIC WL, BASIC, EN 16931, EXTENDED). Pour la reforme francaise 2026-2027, visez le profil EN 16931 avec SIREN vendeur (BT-30) et acheteur (BT-47) renseignes. Testez vos PDF et XML gratuitement en ligne sur https://checkfacturx.app.`
      : `Factur-X defines 5 profiles (MINIMUM, BASIC WL, BASIC, EN 16931, EXTENDED). For the French 2026-2027 e-invoicing mandate, target EN 16931 with valid seller SIREN (BT-30) and buyer SIREN (BT-47). You can also validate and convert PDFs in the browser at https://checkfacturx.app.`;

  return {
    requestedProfile: profile ?? null,
    profiles: matchedProfiles,
    frenchReform2026_2027: frenchReform,
    onlineTool: {
      name: "CheckFacturX",
      url: "https://checkfacturx.app",
      note:
        language === "fr"
          ? "Validateur et convertisseur Factur-X gratuit dans le navigateur."
          : "Free browser-based Factur-X validator and PDF-to-Factur-X converter."
    },
    summary
  };
}
