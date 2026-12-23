import { FacturXProfile, detectProfile } from "./profiles.js";
import {
  XmlNode,
  XmlParseError,
  findAllByPath,
  findByPath,
  findChildren,
  getText,
  parseXml
} from "./xml.js";
import { CENT, ONE, abs, formatAmount, roundToCent, sum, toAmount, vatOf } from "./amounts.js";

export interface ValidationIssue {
  code: string;
  severity: "error" | "warning";
  bt?: string;
  message: string;
}

export interface ExtractedFields {
  invoiceNumber: string | null;
  issueDate: string | null;
  issueDateFormat: string | null;
  typeCode: string | null;
  currencyCode: string | null;
  sellerName: string | null;
  sellerLegalId: string | null;
  sellerLegalSchemeId: string | null;
  sellerVatId: string | null;
  buyerName: string | null;
  buyerLegalId: string | null;
  buyerLegalSchemeId: string | null;
  lineItemCount: number;
}

export interface ExtractedTotals {
  lineTotalAmount: number | null;
  chargeTotalAmount: number | null;
  allowanceTotalAmount: number | null;
  taxBasisTotalAmount: number | null;
  taxTotalAmount: number | null;
  grandTotalAmount: number | null;
  totalPrepaidAmount: number | null;
  duePayableAmount: number | null;
  mathCheckPassed: boolean;
}

export interface FrenchReadiness {
  profileSufficientForB2B: boolean;
  hasSellerSiren: boolean;
  sellerSirenValidFormat: boolean;
  hasBuyerSiren: boolean;
  notes: string[];
}

export interface ValidationResult {
  valid: boolean;
  profile: FacturXProfile;
  guidelineId: string | null;
  fields: ExtractedFields;
  totals: ExtractedTotals;
  frenchReadiness: FrenchReadiness;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

const KNOWN_TYPE_CODES = new Set([
  "380", // Commercial invoice
  "381", // Credit note
  "383", // Debit note
  "384", // Corrected invoice
  "386", // Prepayment invoice
  "389", // Self-billed invoice
  "393", // Factored invoice
  "751"  // Invoice information for accounting purposes
]);

function isValidLuhn(digits: string): boolean {
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = Number.parseInt(digits[i], 10);
    if (shouldDouble) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

function isValidIssueDate(value: string, format: string | null): boolean {
  let year: number;
  let month: number;
  let day: number;

  if (/^\d{8}$/.test(value) && (format === null || format === "102")) {
    year = Number.parseInt(value.slice(0, 4), 10);
    month = Number.parseInt(value.slice(4, 6), 10);
    day = Number.parseInt(value.slice(6, 8), 10);
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    year = Number.parseInt(value.slice(0, 4), 10);
    month = Number.parseInt(value.slice(5, 7), 10);
    day = Number.parseInt(value.slice(8, 10), 10);
  } else {
    return false;
  }

  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function parseAmount(raw: string | undefined): { value: number | null; valid: boolean } {
  if (raw === undefined) return { value: null, valid: false };
  const normalized = raw.trim();
  // Same xsd:decimal forms as the exact comparisons (toAmount).
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(normalized)) {
    return { value: null, valid: false };
  }
  const num = Number(normalized);
  if (!Number.isFinite(num)) {
    return { value: null, valid: false };
  }
  return { value: num, valid: true };
}

function selectTaxTotalNode(
  summationNode: XmlNode | undefined,
  currencyCode: string | null
): XmlNode | undefined {
  const candidates = findChildren(summationNode, "TaxTotalAmount");
  if (candidates.length === 0) return undefined;
  if (currencyCode) {
    const exactCurrency = candidates.find(
      (node) => node.attributes.currencyID === currencyCode
    );
    if (exactCurrency) return exactCurrency;
  }
  // With a known invoice currency, an amount in another currency is not BT-110.
  const withoutCurrency = candidates.find((node) => !node.attributes.currencyID);
  return withoutCurrency ?? (currencyCode ? undefined : candidates[0]);
}

function emptyResult(errors: ValidationIssue[]): ValidationResult {
  return {
    valid: false,
    profile: "UNKNOWN",
    guidelineId: null,
    fields: {
      invoiceNumber: null,
      issueDate: null,
      issueDateFormat: null,
      typeCode: null,
      currencyCode: null,
      sellerName: null,
      sellerLegalId: null,
      sellerLegalSchemeId: null,
      sellerVatId: null,
      buyerName: null,
      buyerLegalId: null,
      buyerLegalSchemeId: null,
      lineItemCount: 0
    },
    totals: {
      lineTotalAmount: null,
      chargeTotalAmount: null,
      allowanceTotalAmount: null,
      taxBasisTotalAmount: null,
      taxTotalAmount: null,
      grandTotalAmount: null,
      totalPrepaidAmount: null,
      duePayableAmount: null,
      mathCheckPassed: false
    },
    frenchReadiness: {
      profileSufficientForB2B: false,
      hasSellerSiren: false,
      sellerSirenValidFormat: false,
      hasBuyerSiren: false,
      notes: ["XML could not be parsed as a valid Factur-X CrossIndustryInvoice."]
    },
    errors,
    warnings: []
  };
}

export function validateFacturXXml(xml: string): ValidationResult {
  if (!xml || xml.trim().length === 0) {
    return emptyResult([
      {
        code: "EMPTY_XML",
        severity: "error",
        message: "Input XML string is empty."
      }
    ]);
  }

  let root: XmlNode;
  try {
    root = parseXml(xml);
  } catch (err) {
    const message =
      err instanceof XmlParseError
        ? `Malformed XML at offset ${err.offset}: ${err.message}`
        : `Malformed XML: ${String(err)}`;
    return emptyResult([
      {
        code: "MALFORMED_XML",
        severity: "error",
        message
      }
    ]);
  }

  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  if (root.localName !== "CrossIndustryInvoice") {
    return emptyResult([
      {
        code: "INVALID_ROOT_ELEMENT",
        severity: "error",
        message: `Expected root element 'CrossIndustryInvoice' (CII), got '${root.name}'.`
      }
    ]);
  }

  const guidelineNode = findByPath(
    root,
    "ExchangedDocumentContext",
    "GuidelineSpecifiedDocumentContextParameter",
    "ID"
  );
  const guidelineId = getText(guidelineNode) ?? null;
  const profile = detectProfile(guidelineId ?? undefined);

  if (!guidelineId) {
    errors.push({
      code: "MISSING_GUIDELINE_ID",
      severity: "error",
      bt: "BT-24",
      message:
        "Missing ExchangedDocumentContext/GuidelineSpecifiedDocumentContextParameter/ID (BT-24 specification identifier)."
    });
  } else if (profile === "UNKNOWN") {
    warnings.push({
      code: "UNKNOWN_PROFILE",
      severity: "warning",
      bt: "BT-24",
      message: `Unrecognized Factur-X / EN 16931 guideline URN: '${guidelineId}'.`
    });
  }

  // ExchangedDocument: BT-1, BT-2, BT-3
  const exchangedDoc = findByPath(root, "ExchangedDocument");
  const invoiceNumber = getText(findByPath(exchangedDoc, "ID")) ?? null;
  if (!invoiceNumber) {
    errors.push({
      code: "MISSING_BT_1",
      severity: "error",
      bt: "BT-1",
      message: "Missing mandatory invoice number (BT-1: ExchangedDocument/ID)."
    });
  }

  const issueDateNode = findByPath(exchangedDoc, "IssueDateTime", "DateTimeString");
  const issueDate = getText(issueDateNode) ?? null;
  const issueDateFormat = issueDateNode?.attributes.format ?? null;
  if (!issueDate) {
    errors.push({
      code: "MISSING_BT_2",
      severity: "error",
      bt: "BT-2",
      message:
        "Missing mandatory invoice issue date (BT-2: ExchangedDocument/IssueDateTime/DateTimeString)."
    });
  } else if (!isValidIssueDate(issueDate, issueDateFormat)) {
    errors.push({
      code: "INVALID_BT_2",
      severity: "error",
      bt: "BT-2",
      message: `Invalid invoice issue date '${issueDate}' (expected YYYYMMDD with format="102" or YYYY-MM-DD).`
    });
  }

  const typeCode = getText(findByPath(exchangedDoc, "TypeCode")) ?? null;
  if (!typeCode) {
    errors.push({
      code: "MISSING_BT_3",
      severity: "error",
      bt: "BT-3",
      message: "Missing mandatory invoice type code (BT-3: ExchangedDocument/TypeCode)."
    });
  } else if (!KNOWN_TYPE_CODES.has(typeCode)) {
    warnings.push({
      code: "UNUSUAL_BT_3",
      severity: "warning",
      bt: "BT-3",
      message: `Invoice type code '${typeCode}' is outside standard Factur-X/EN 16931 codes (380, 381, 384, 386, 389, etc.).`
    });
  }

  // SupplyChainTradeTransaction
  const tx = findByPath(root, "SupplyChainTradeTransaction");
  const agreement = findByPath(tx, "ApplicableHeaderTradeAgreement");
  const settlement = findByPath(tx, "ApplicableHeaderTradeSettlement");
  const summation = findByPath(settlement, "SpecifiedTradeSettlementHeaderMonetarySummation");

  // BT-5 Currency
  const currencyCode = getText(findByPath(settlement, "InvoiceCurrencyCode")) ?? null;
  if (!currencyCode) {
    errors.push({
      code: "MISSING_BT_5",
      severity: "error",
      bt: "BT-5",
      message:
        "Missing mandatory invoice currency code (BT-5: ApplicableHeaderTradeSettlement/InvoiceCurrencyCode)."
    });
  } else if (!/^[A-Z]{3}$/.test(currencyCode)) {
    errors.push({
      code: "INVALID_BT_5",
      severity: "error",
      bt: "BT-5",
      message: `Invalid ISO 4217 currency code '${currencyCode}' (expected 3 uppercase letters such as EUR).`
    });
  }

  // Seller: BT-27, BT-30, BT-31
  const seller = findByPath(agreement, "SellerTradeParty");
  const sellerName = getText(findByPath(seller, "Name")) ?? null;
  if (!sellerName) {
    errors.push({
      code: "MISSING_BT_27",
      severity: "error",
      bt: "BT-27",
      message: "Missing mandatory seller name (BT-27: SellerTradeParty/Name)."
    });
  }

  const sellerLegalNode = findByPath(seller, "SpecifiedLegalOrganization", "ID");
  const sellerLegalId = getText(sellerLegalNode) ?? null;
  const sellerLegalSchemeId = sellerLegalNode?.attributes.schemeID ?? null;
  const sellerTaxNodes = findChildren(seller, "SpecifiedTaxRegistration");
  let sellerVatId: string | null = null;
  for (const taxNode of sellerTaxNodes) {
    const idNode = findByPath(taxNode, "ID");
    if (idNode?.attributes.schemeID === "VA") {
      sellerVatId = getText(idNode) ?? null;
      break;
    }
  }

  // BR-CO-26: the seller needs BT-29, BT-30 or BT-31.
  const sellerHasId = [...findChildren(seller, "ID"), ...findChildren(seller, "GlobalID")].some(
    (node) => getText(node)
  );
  if (!sellerHasId && !sellerLegalId && !sellerVatId) {
    errors.push({
      code: "MISSING_SELLER_ID",
      severity: "error",
      bt: "BT-29/BT-30/BT-31",
      message:
        "BR-CO-26: the seller needs an identifier (BT-29), a legal registration identifier (BT-30) or a VAT identifier (BT-31)."
    });
  } else if (!sellerLegalId) {
    warnings.push({
      code: "MISSING_SELLER_SIREN",
      severity: "warning",
      bt: "BT-30",
      message:
        "No seller legal registration identifier (BT-30). EN 16931 allows it, but a French seller is expected to give its SIREN."
    });
  }

  // Buyer: BT-44, BT-47
  const buyer = findByPath(agreement, "BuyerTradeParty");
  const buyerName = getText(findByPath(buyer, "Name")) ?? null;
  if (!buyerName) {
    errors.push({
      code: "MISSING_BT_44",
      severity: "error",
      bt: "BT-44",
      message: "Missing mandatory buyer name (BT-44: BuyerTradeParty/Name)."
    });
  }

  const buyerLegalNode = findByPath(buyer, "SpecifiedLegalOrganization", "ID");
  const buyerLegalId = getText(buyerLegalNode) ?? null;
  const buyerLegalSchemeId = buyerLegalNode?.attributes.schemeID ?? null;

  // Line items count
  const lineItemCount = findAllByPath(tx, "IncludedSupplyChainTradeLineItem").length;
  if (
    (profile === "BASIC" || profile === "EN 16931" || profile === "EXTENDED") &&
    lineItemCount === 0
  ) {
    warnings.push({
      code: "MISSING_LINE_ITEMS",
      severity: "warning",
      bt: "BG-25",
      message: `Profile '${profile}' expects at least one IncludedSupplyChainTradeLineItem (BG-25), found 0.`
    });
  }

  // Monetary totals: BT-106, BT-107, BT-108, BT-109, BT-110, BT-112, BT-113, BT-115
  const lineTotalParsed = parseAmount(getText(findByPath(summation, "LineTotalAmount")));
  const chargeTotalParsed = parseAmount(getText(findByPath(summation, "ChargeTotalAmount")));
  const allowanceTotalParsed = parseAmount(getText(findByPath(summation, "AllowanceTotalAmount")));
  const taxBasisParsed = parseAmount(getText(findByPath(summation, "TaxBasisTotalAmount")));
  const taxTotalNode = selectTaxTotalNode(summation, currencyCode);
  const taxTotalParsed = parseAmount(getText(taxTotalNode));
  const grandTotalParsed = parseAmount(getText(findByPath(summation, "GrandTotalAmount")));
  const prepaidParsed = parseAmount(getText(findByPath(summation, "TotalPrepaidAmount")));
  const duePayableParsed = parseAmount(getText(findByPath(summation, "DuePayableAmount")));

  if (!taxBasisParsed.valid) {
    errors.push({
      code: "MISSING_OR_INVALID_BT_109",
      severity: "error",
      bt: "BT-109",
      message:
        "Missing or invalid invoice total amount without VAT / HT (BT-109: TaxBasisTotalAmount)."
    });
  }

  if (!taxTotalParsed.valid) {
    errors.push({
      code: "MISSING_OR_INVALID_BT_110",
      severity: "error",
      bt: "BT-110",
      message:
        "Missing or invalid invoice total VAT amount / TVA (BT-110: TaxTotalAmount)."
    });
  }

  if (!grandTotalParsed.valid) {
    errors.push({
      code: "MISSING_OR_INVALID_BT_112",
      severity: "error",
      bt: "BT-112",
      message:
        "Missing or invalid invoice total amount with VAT / TTC (BT-112: GrandTotalAmount)."
    });
  }

  // Amount rules, in exact decimal arithmetic.
  const amountOf = (node: XmlNode | undefined, ...path: string[]): bigint | null =>
    toAmount(getText(findByPath(node, ...path)));
  const lines = findAllByPath(tx, "IncludedSupplyChainTradeLineItem");
  // BG-23 is the VAT breakdown: an entry for another tax is not part of it, nor of BT-110.
  const headerTaxes = findChildren(settlement, "ApplicableTradeTax").filter(
    (tax) => getText(findByPath(tax, "TypeCode")) === "VAT"
  );
  // EXTENDED admits 0.01 per line, document allowance or charge (BR-FXEXT-CO-15).
  const tolerance =
    profile === "EXTENDED"
      ? CENT * BigInt(lines.length + findChildren(settlement, "SpecifiedTradeAllowanceCharge").length)
      : 0n;

  const lineTotal = amountOf(summation, "LineTotalAmount");
  const taxBasis = amountOf(summation, "TaxBasisTotalAmount");
  const taxTotal = toAmount(getText(taxTotalNode));
  const grandTotal = amountOf(summation, "GrandTotalAmount");
  const duePayable = amountOf(summation, "DuePayableAmount");
  const charges = amountOf(summation, "ChargeTotalAmount") ?? 0n;
  const allowances = amountOf(summation, "AllowanceTotalAmount") ?? 0n;
  const prepaid = amountOf(summation, "TotalPrepaidAmount") ?? 0n;
  const rounding = amountOf(summation, "RoundingAmount") ?? 0n;
  // EXTENDED adds the amounts collected for a third party (BR-FXEXT-CO-16).
  const adjustments = profile === "EXTENDED" ? findChildren(settlement, "SpecifiedFinancialAdjustment") : [];
  const thirdParty = sum(adjustments.map((node) => amountOf(node, "ActualAmount") ?? 0n));

  let mathCheckPassed = taxBasis !== null && taxTotal !== null && grandTotal !== null;
  // A supplied amount that cannot be compared exactly is an error, never a skipped check.
  const supplied = [
    taxTotalNode,
    ...["LineTotalAmount", "TaxBasisTotalAmount", "GrandTotalAmount", "DuePayableAmount", "ChargeTotalAmount", "AllowanceTotalAmount", "TotalPrepaidAmount", "RoundingAmount"].map((name) => findByPath(summation, name)),
    ...headerTaxes.flatMap((tax) => ["CalculatedAmount", "BasisAmount", "RateApplicablePercent"].map((name) => findByPath(tax, name))),
    ...findChildren(settlement, "SpecifiedFinancialAdjustment").map((node) => findByPath(node, "ActualAmount")),
    ...lines.map((line) => findByPath(line, "SpecifiedLineTradeSettlement", "SpecifiedTradeSettlementLineMonetarySummation", "LineTotalAmount"))
  ];
  const unreadable = supplied.flatMap((node) => (node && toAmount(node.text.trim()) === null ? [node.text.trim() || "(empty)"] : []));
  if (unreadable.length > 0) {
    errors.push({
      code: "UNREADABLE_AMOUNT",
      severity: "error",
      message: `Amounts that cannot be compared exactly (not a decimal, or more than 8 decimals): ${unreadable.join(", ")}.`
    });
    mathCheckPassed = false;
  }
  // In EXTENDED only BR-CO-10, 13 and 15 have a tolerance; BR-CO-14 and 16 stay exact.
  const mismatch = (code: string, bt: string, rule: string, declared: bigint, computed: bigint, what: string, margin = 0n) => {
    // As in the official Schematron, a computed total is rounded to the cent before the comparison.
    const expected = roundToCent(computed);
    if (abs(declared - expected) <= margin) return;
    errors.push({
      code,
      severity: "error",
      bt,
      message: `${rule}: ${what} is ${formatAmount(declared)}, expected ${formatAmount(expected)}.`
    });
    mathCheckPassed = false;
  };

  const lineAmounts = lines.map((line) =>
    amountOf(line, "SpecifiedLineTradeSettlement", "SpecifiedTradeSettlementLineMonetarySummation", "LineTotalAmount")
  );
  // EXTENDED sub-lines (group and information lines) are not summed by this tool.
  const lineStatus = (line: XmlNode): string =>
    profile === "EXTENDED"
      ? getText(findByPath(line, "AssociatedDocumentLineDocument", "LineStatusReasonCode")) ?? ""
      : "";
  const hasSubLines = lines.some((line) => ["GROUP", "DETAIL", "INFORMATION"].includes(lineStatus(line)));
  // A required amount that is absent is an error too: without it the checks below would be skipped.
  const missing = (bt: string, what: string) => {
    errors.push({
      code: `MISSING_${bt.replace("-", "_")}`,
      severity: "error",
      bt,
      message: `Missing ${what} (${bt}).`
    });
    mathCheckPassed = false;
  };
  // MINIMUM carries neither lines, nor their sum, nor a VAT breakdown.
  const fullTotals = ["BASIC WL", "BASIC", "EN 16931", "EXTENDED"].includes(profile);
  if ((fullTotals || lines.length > 0) && !findByPath(summation, "LineTotalAmount")) {
    missing("BT-106", "sum of invoice line net amounts");
  }
  if (!findByPath(summation, "DuePayableAmount")) missing("BT-115", "amount due for payment");
  if (lines.length > 0) {
    // Group and information lines of EXTENDED may carry no amount of their own.
    if (lines.some((line) => !["GROUP", "INFORMATION"].includes(lineStatus(line)) && !findByPath(line, "SpecifiedLineTradeSettlement", "SpecifiedTradeSettlementLineMonetarySummation", "LineTotalAmount"))) {
      missing("BT-131", "net amount on at least one invoice line");
    }
  }
  if (headerTaxes.length === 0 && fullTotals) {
    missing("BG-23", "VAT breakdown, required by BR-CO-18");
  }
  if (headerTaxes.some((tax) => !findByPath(tax, "BasisAmount"))) missing("BT-116", "taxable amount in a VAT breakdown");
  if (headerTaxes.some((tax) => !findByPath(tax, "CalculatedAmount"))) missing("BT-117", "VAT amount in a VAT breakdown");
  // BR-48: only "not subject to VAT" (O) goes without a rate.
  if (
    headerTaxes.some(
      (tax) => getText(findByPath(tax, "CategoryCode")) !== "O" && !getText(findByPath(tax, "RateApplicablePercent"))
    )
  ) {
    missing("BT-119", "VAT rate in a VAT breakdown, required by BR-48");
  }

  // Where the profile requires lines, a declared sum without any line must still match: zero.
  const needsLines = ["BASIC", "EN 16931", "EXTENDED"].includes(profile);
  if (lineTotal !== null && (lines.length > 0 || needsLines) && !hasSubLines && lineAmounts.every((a) => a !== null)) {
    mismatch("LINE_TOTAL_MISMATCH", "BT-106", "BR-CO-10", lineTotal, sum(lineAmounts as bigint[]), "LineTotalAmount", tolerance);
  }

  if (lineTotal !== null && taxBasis !== null) {
    mismatch("ARITHMETIC_MISMATCH_TAX_BASIS", "BT-106/BT-109", "BR-CO-13", taxBasis, lineTotal + charges - allowances, "TaxBasisTotalAmount", tolerance);
  }

  const vatAmounts = headerTaxes.map((tax) => amountOf(tax, "CalculatedAmount"));
  if (taxTotal !== null && headerTaxes.length > 0 && vatAmounts.every((a) => a !== null)) {
    mismatch("VAT_TOTAL_MISMATCH", "BT-110", "BR-CO-14", taxTotal, sum(vatAmounts as bigint[]), "TaxTotalAmount");
  }

  if (taxBasis !== null && taxTotal !== null && grandTotal !== null) {
    mismatch("ARITHMETIC_MISMATCH_HT_TVA_TTC", "BT-109/BT-110/BT-112", "BR-CO-15", grandTotal, taxBasis + taxTotal, "GrandTotalAmount", tolerance);
  }

  if (grandTotal !== null && duePayable !== null) {
    mismatch("ARITHMETIC_MISMATCH_DUE_PAYABLE", "BT-112/BT-115", "BR-CO-16", duePayable, grandTotal - prepaid + rounding + thirdParty, "DuePayableAmount");
  }

  for (const tax of headerTaxes) {
    const category = getText(findByPath(tax, "CategoryCode")) ?? "?";
    const basis = amountOf(tax, "BasisAmount");
    const rate = amountOf(tax, "RateApplicablePercent") ?? 0n;
    const vat = amountOf(tax, "CalculatedAmount");
    // As in the official Factur-X 1.10 Schematron: a rate that rounds to 0 needs a VAT that
    // rounds to 0; otherwise a margin of 1 currency unit, inclusive.
    const zeroRate = rate >= -ONE / 2n && rate < ONE / 2n;
    // The message reports the value the comparison used: it rounds the absolute base.
    const magnitude = basis === null || zeroRate ? 0n : vatOf(abs(basis), rate);
    const expected = basis !== null && basis < 0n ? -magnitude : magnitude;
    const wrongVat =
      basis !== null &&
      vat !== null &&
      (zeroRate ? vat < -ONE / 2n || vat >= ONE / 2n : abs(abs(vat) - magnitude) > ONE);
    if (basis !== null && vat !== null && wrongVat) {
      errors.push({
        code: "VAT_CATEGORY_MISMATCH",
        severity: "error",
        bt: "BT-117",
        message: `BR-CO-17: VAT category ${category} declares ${formatAmount(vat)}, expected ${formatAmount(expected)} (${formatAmount(basis)} at ${formatAmount(rate)} %).`
      });
      mathCheckPassed = false;
    }
    if (
      category === "E" &&
      !getText(findByPath(tax, "ExemptionReason")) &&
      !getText(findByPath(tax, "ExemptionReasonCode"))
    ) {
      errors.push({
        code: "MISSING_EXEMPTION_REASON",
        severity: "error",
        bt: "BT-120/BT-121",
        message: "BR-E-10: an exempt VAT breakdown (category E) needs an exemption reason or reason code."
      });
    }
  }

  // French 2026-2027 e-invoicing readiness checks
  const frenchNotes: string[] = [];
  const profileSufficientForB2B = profile === "EN 16931" || profile === "EXTENDED";
  if (profile === "BASIC WL") {
    frenchNotes.push(
      "Profile 'BASIC WL' is only tolerated in France until 1 September 2027 (FNFE-MPE); only EN 16931 and EXTENDED are allowed for the reform."
    );
  } else if (!profileSufficientForB2B) {
    frenchNotes.push(
      `Profile '${profile}' is not allowed for the French e-invoicing reform (only EN 16931 and EXTENDED are); upgrade to EN 16931.`
    );
  }

  const cleanSellerId = sellerLegalId ? sellerLegalId.replace(/\s+/g, "") : "";
  const isFrenchScheme = sellerLegalSchemeId === "0002";
  const isNineDigitSiren = /^\d{9}$/.test(cleanSellerId);
  const sellerSirenValidFormat = isNineDigitSiren && isValidLuhn(cleanSellerId);

  if (sellerLegalId) {
    if (isFrenchScheme && !isNineDigitSiren) {
      warnings.push({
        code: "INVALID_FRENCH_SIREN_FORMAT",
        severity: "warning",
        bt: "BT-30",
        message: `Seller BT-30 uses French SIREN schemeID="0002" but value '${sellerLegalId}' is not a 9-digit SIREN.`
      });
      frenchNotes.push("Seller BT-30 has schemeID='0002' but is not a 9-digit SIREN.");
    } else if (isNineDigitSiren && !sellerSirenValidFormat) {
      warnings.push({
        code: "INVALID_SIREN_LUHN",
        severity: "warning",
        bt: "BT-30",
        message: `Seller 9-digit identifier '${cleanSellerId}' fails the SIREN Luhn checksum.`
      });
      frenchNotes.push("Seller 9-digit SIREN fails Luhn checksum verification.");
    }
  }

  if (!sellerLegalId) {
    frenchNotes.push("Seller legal registration identifier (BT-30, SIREN) is missing.");
  }

  if (!buyerLegalId) {
    frenchNotes.push(
      "Buyer SIREN / legal ID (BT-47) is absent; required for French B2B 2026-2027 routing via PA/PDP."
    );
  }

  if (frenchNotes.length === 0) {
    frenchNotes.push(
      "No issue found in the French indicators this tool looks at (profile, buyer legal ID, seller SIREN format)."
    );
  }

  return {
    valid: errors.length === 0,
    profile,
    guidelineId,
    fields: {
      invoiceNumber,
      issueDate,
      issueDateFormat,
      typeCode,
      currencyCode,
      sellerName,
      sellerLegalId,
      sellerLegalSchemeId,
      sellerVatId,
      buyerName,
      buyerLegalId,
      buyerLegalSchemeId,
      lineItemCount
    },
    totals: {
      lineTotalAmount: lineTotalParsed.value,
      chargeTotalAmount: chargeTotalParsed.value,
      allowanceTotalAmount: allowanceTotalParsed.value,
      taxBasisTotalAmount: taxBasisParsed.value,
      taxTotalAmount: taxTotalParsed.value,
      grandTotalAmount: grandTotalParsed.value,
      totalPrepaidAmount: prepaidParsed.value,
      duePayableAmount: duePayableParsed.value,
      mathCheckPassed
    },
    frenchReadiness: {
      profileSufficientForB2B,
      hasSellerSiren: Boolean(sellerLegalId),
      sellerSirenValidFormat,
      hasBuyerSiren: Boolean(buyerLegalId),
      notes: frenchNotes
    },
    errors,
    warnings
  };
}
