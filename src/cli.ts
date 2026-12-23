#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { extractFacturXFromPdf } from "./pdf.js";
import { SERVER_VERSION } from "./server.js";
import { ValidationResult, validateFacturXXml } from "./validator.js";

function printHelp(): void {
  console.log(`facturx-validate v${SERVER_VERSION}

Check some EN 16931 business terms and totals of a Factur-X / ZUGFeRD XML or PDF invoice.

Usage:
  facturx-validate <file.xml|file.pdf> [--json]
  facturx-validate --help | -h
  facturx-validate --version | -v

Options:
  --json       Print machine-readable JSON output
  -h, --help   Show this help message
  -v, --version Show version

Exit codes:
  0  No error in the checks performed (not a full conformance check)
  1  Validation errors, extraction failure, or invalid arguments

Free browser validator & PDF converter: https://checkfacturx.app`);
}

function formatAmount(val: number | null, currency: string | null): string {
  if (val === null) return "N/A";
  return currency ? `${val.toFixed(2)} ${currency}` : val.toFixed(2);
}

function printHumanReport(
  targetPath: string,
  validation: ValidationResult,
  pdfMeta?: { embeddedFilename: string | null; streamEncoding: string | null }
): void {
  const checked = pdfMeta
    ? "required fields, totals, VAT breakdown, attachment name, Factur-X XMP"
    : "required fields, totals, VAT breakdown";
  console.log(
    validation.valid
      ? `Factur-X checks: no error found (${checked}). This is not a full conformance check.`
      : `Factur-X checks: errors found (${checked}).`
  );
  console.log(`File: ${targetPath}`);
  if (pdfMeta) {
    console.log(
      `Embedded XML: ${pdfMeta.embeddedFilename ?? "unknown"} (${pdfMeta.streamEncoding ?? "unknown"})`
    );
  }
  console.log(`Profile: ${validation.profile}`);
  if (validation.guidelineId) {
    console.log(`Guideline URN: ${validation.guidelineId}`);
  }
  console.log("");
  console.log("Fields:");
  console.log(`  Invoice Number (BT-1): ${validation.fields.invoiceNumber ?? "MISSING"}`);
  console.log(`  Issue Date (BT-2):     ${validation.fields.issueDate ?? "MISSING"}`);
  console.log(`  Type Code (BT-3):      ${validation.fields.typeCode ?? "MISSING"}`);
  console.log(`  Currency (BT-5):       ${validation.fields.currencyCode ?? "MISSING"}`);
  console.log(`  Seller (BT-27):        ${validation.fields.sellerName ?? "MISSING"}`);
  console.log(
    `  Seller SIREN (BT-30):  ${validation.fields.sellerLegalId ?? "MISSING"}${
      validation.fields.sellerLegalSchemeId
        ? ` (schemeID=${validation.fields.sellerLegalSchemeId})`
        : ""
    }`
  );
  console.log(`  Buyer (BT-44):         ${validation.fields.buyerName ?? "MISSING"}`);
  console.log(`  Line Items (BG-25):    ${validation.fields.lineItemCount}`);
  console.log("");
  console.log("Totals:");
  const cur = validation.fields.currencyCode;
  console.log(
    `  Tax Basis HT (BT-109):  ${formatAmount(validation.totals.taxBasisTotalAmount, cur)}`
  );
  console.log(
    `  Tax Total TVA (BT-110): ${formatAmount(validation.totals.taxTotalAmount, cur)}`
  );
  console.log(
    `  Grand Total TTC (BT-112): ${formatAmount(validation.totals.grandTotalAmount, cur)}`
  );
  console.log(
    `  Amount checks:          ${validation.totals.mathCheckPassed ? "PASS" : "FAIL"}`
  );

  if (validation.errors.length > 0) {
    console.log("");
    console.log(`Errors (${validation.errors.length}):`);
    for (const err of validation.errors) {
      console.log(`  - [${err.code}]${err.bt ? ` (${err.bt})` : ""} ${err.message}`);
    }
  }

  if (validation.warnings.length > 0) {
    console.log("");
    console.log(`Warnings (${validation.warnings.length}):`);
    for (const warn of validation.warnings) {
      console.log(`  - [${warn.code}]${warn.bt ? ` (${warn.bt})` : ""} ${warn.message}`);
    }
  }

  console.log("");
  console.log("French 2026-2027 Readiness:");
  for (const note of validation.frenchReadiness.notes) {
    console.log(`  - ${note}`);
  }
}

async function runCli(argv: string[]): Promise<number> {
  const args = argv.slice(2);
  if (args.length === 0 || args.includes("-h") || args.includes("--help")) {
    printHelp();
    return args.length === 0 ? 1 : 0;
  }

  if (args.includes("-v") || args.includes("--version")) {
    console.log(SERVER_VERSION);
    return 0;
  }

  const jsonMode = args.includes("--json");
  const fileArgs = args.filter((a) => !a.startsWith("-"));
  if (fileArgs.length !== 1) {
    console.error("Error: Please provide exactly one .xml or .pdf file path.");
    return 1;
  }

  const targetPath = fileArgs[0];
  let fileBuffer: Buffer;
  try {
    fileBuffer = readFileSync(targetPath);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (jsonMode) {
      console.log(JSON.stringify({ valid: false, errors: [msg] }, null, 2));
    } else {
      console.error(`Error reading '${targetPath}': ${msg}`);
    }
    return 1;
  }

  const ext = extname(targetPath).toLowerCase();
  const isPdf =
    ext === ".pdf" || fileBuffer.subarray(0, 5).toString("latin1") === "%PDF-";

  if (isPdf) {
    const pdfResult = await extractFacturXFromPdf({ filePath: targetPath });
    if (jsonMode) {
      console.log(JSON.stringify(pdfResult, null, 2));
    } else if (!pdfResult.found || !pdfResult.validation) {
      console.error(`Factur-X Extraction Failed: ${targetPath}`);
      for (const err of pdfResult.errors) {
        console.error(`  - ${err}`);
      }
    } else {
      printHumanReport(targetPath, pdfResult.validation, {
        embeddedFilename: pdfResult.embeddedFilename,
        streamEncoding: pdfResult.streamEncoding
      });
    }
    return pdfResult.found && pdfResult.validation?.valid ? 0 : 1;
  }

  const xmlText = fileBuffer.toString("utf8");
  const result = validateFacturXXml(xmlText);
  if (jsonMode) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    printHumanReport(targetPath, result);
  }
  return result.valid ? 0 : 1;
}

const exitCode = await runCli(process.argv);
process.exit(exitCode);
