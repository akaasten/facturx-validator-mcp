import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { extractFacturXFromPdf } from "./pdf.js";
import { explainFacturXProfile } from "./profiles.js";
import { validateFacturXXml } from "./validator.js";

export const SERVER_NAME = "facturx-validator-mcp";
export const SERVER_VERSION = "1.0.0";

export function createFacturXMcpServer(): McpServer {
  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION
  });

  server.registerTool(
    "validate_facturx_xml",
    {
      title: "Validate Factur-X CII XML",
      description:
        "Parse a Factur-X / ZUGFeRD CrossIndustryInvoice XML string, detect the Factur-X profile (MINIMUM, BASIC WL, BASIC, EN 16931, EXTENDED), check some EN 16931 business terms, the seller identifier, the totals and the VAT breakdown, and report French e-invoicing indicators. This is not a full conformance check: neither the XSD nor the Schematron is run.",
      inputSchema: {
        xml: z
          .string()
          .min(1)
          .describe("Factur-X / ZUGFeRD CrossIndustryInvoice XML content")
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false
      }
    },
    async ({ xml }) => {
      const result = validateFacturXXml(xml);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2)
          }
        ]
      };
    }
  );

  server.registerTool(
    "extract_facturx_from_pdf",
    {
      title: "Extract & Validate Factur-X XML from PDF",
      description:
        "Scan a PDF file (local filePath or base64-encoded PDF) for an embedded Factur-X / ZUGFeRD CrossIndustryInvoice XML stream (raw or FlateDecode zlib-compressed), extract the XML, run the validate_facturx_xml checks, and check the attachment name and the presence of the Factur-X XMP block. PDF/A conformance is not checked.",
      inputSchema: {
        filePath: z
          .string()
          .optional()
          .describe("Absolute or relative local path to a Factur-X PDF file"),
        base64: z
          .string()
          .optional()
          .describe(
            "Base64-encoded PDF content (with or without data:application/pdf;base64, prefix)"
          )
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false
      }
    },
    async ({ filePath, base64 }) => {
      if (!filePath && !base64) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  found: false,
                  errors: ["Either 'filePath' or 'base64' must be provided."]
                },
                null,
                2
              )
            }
          ]
        };
      }

      const result = await extractFacturXFromPdf({ filePath, base64 });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2)
          }
        ]
      };
    }
  );

  server.registerTool(
    "explain_facturx_profile",
    {
      title: "Explain Factur-X Profiles & France 2026-2027 Readiness",
      description:
        "Explain Factur-X profiles (MINIMUM, BASIC WL, BASIC, EN 16931, EXTENDED), their official URN identifiers, line-item coverage, and French 2026-2027 e-invoicing reform requirements.",
      inputSchema: {
        profile: z
          .string()
          .optional()
          .describe(
            "Optional profile to focus on: MINIMUM, BASIC WL, BASIC, EN 16931, or EXTENDED"
          ),
        language: z
          .enum(["en", "fr"])
          .optional()
          .describe("Output summary language: 'en' (default) or 'fr'")
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false
      }
    },
    async ({ profile, language }) => {
      const result = explainFacturXProfile(profile, language ?? "en");
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2)
          }
        ]
      };
    }
  );

  return server;
}
