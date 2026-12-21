#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createFacturXMcpServer } from "./server.js";

export { createFacturXMcpServer, SERVER_NAME, SERVER_VERSION } from "./server.js";
export { validateFacturXXml } from "./validator.js";
export type {
  ValidationResult,
  ValidationIssue,
  ExtractedFields,
  ExtractedTotals,
  FrenchReadiness
} from "./validator.js";
export { extractFacturXFromPdf } from "./pdf.js";
export type { PdfExtractionInput, PdfExtractionResult } from "./pdf.js";
export {
  FACTURX_PROFILES,
  detectProfile,
  explainFacturXProfile
} from "./profiles.js";
export type {
  FacturXProfile,
  ProfileDefinition,
  ProfileExplanationResult
} from "./profiles.js";

async function main(): Promise<void> {
  const server = createFacturXMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

function isDirectCliExecution(): boolean {
  if (typeof process === "undefined" || !Array.isArray(process.argv) || !process.argv[1]) {
    return false;
  }
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return (
      process.argv[1].endsWith("index.js") ||
      process.argv[1].endsWith("facturx-validator-mcp")
    );
  }
}

if (isDirectCliExecution()) {
  main().catch((err) => {
    console.error("Failed to start facturx-validator-mcp:", err);
    process.exit(1);
  });
}
