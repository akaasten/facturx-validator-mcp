import { readFileSync } from "node:fs";
import { inflateRawSync, inflateSync } from "node:zlib";
import { FACTURX_NAMES, LEGACY_NAMES, PdfEnvelope, readPdfEnvelope } from "./envelope.js";
import { ValidationResult, validateFacturXXml } from "./validator.js";

export interface PdfExtractionInput {
  filePath?: string;
  base64?: string;
}

export interface PdfExtractionResult {
  found: boolean;
  embeddedFilename: string | null;
  streamEncoding: "raw" | "FlateDecode" | "unknown" | null;
  xmlLength: number;
  xml: string | null;
  validation: ValidationResult | null;
  errors: string[];
}

/** The two PDF-level checks: attachment name and presence of the Factur-X XMP block. */
function checkEnvelope(envelope: PdfEnvelope | null, validation: ValidationResult): ValidationResult {
  if (!envelope) {
    const unreadable = {
      code: "PDF_STRUCTURE_UNREADABLE",
      severity: "error" as const,
      message: "The PDF structure could not be read, so its attachment name and XMP metadata were not checked."
    };
    return { ...validation, valid: false, errors: [...validation.errors, unreadable] };
  }
  const { filenames, hasFacturXXmp } = envelope;
  const errors = [...validation.errors];
  const warnings = [...validation.warnings];
  const lower = filenames.map((name) => name.toLowerCase());
  // The prescribed names are case-sensitive; the legacy ZUGFeRD name is matched in any case.
  if (!filenames.some((name) => FACTURX_NAMES.includes(name))) {
    if (lower.some((name) => LEGACY_NAMES.includes(name))) {
      warnings.push({
        code: "PDF_LEGACY_ATTACHMENT_NAME",
        severity: "warning",
        message: "Attachment uses the older ZUGFeRD name; Factur-X expects 'factur-x.xml'."
      });
    } else {
      errors.push({
        code: "PDF_ATTACHMENT_NAME",
        severity: "error",
        message: filenames.length
          ? `The XML attachment is named '${filenames.join("', '")}'; Factur-X expects 'factur-x.xml'.`
          : "No attachment name could be read; Factur-X expects 'factur-x.xml'."
      });
    }
  }
  if (!hasFacturXXmp) {
    errors.push({
      code: "PDF_XMP_FACTURX_MISSING",
      severity: "error",
      message: "The PDF XMP metadata has no Factur-X description."
    });
  }
  return { ...validation, valid: errors.length === 0, errors, warnings };
}

function extractCiiXmlSlice(text: string): string | null {
  const hasRoot = /<(?:[a-zA-Z0-9_-]+:)?CrossIndustryInvoice[\s>]/i.test(text);
  if (!hasRoot) return null;

  const xmlDeclIdx = text.indexOf("<?xml");
  const rootMatch = /<(?:[a-zA-Z0-9_-]+:)?CrossIndustryInvoice[\s>]/.exec(text);
  if (!rootMatch) return null;

  const startIdx =
    xmlDeclIdx !== -1 && xmlDeclIdx < rootMatch.index ? xmlDeclIdx : rootMatch.index;

  const endMatch = /<\/(?:[a-zA-Z0-9_-]+:)?CrossIndustryInvoice\s*>/.exec(
    text.slice(startIdx)
  );
  if (!endMatch) {
    return text.slice(startIdx).replace(/\0+$/, "").trim();
  }

  return text
    .slice(startIdx, startIdx + endMatch.index + endMatch[0].length)
    .replace(/\0+$/, "")
    .trim();
}

function tryDecompressFlate(bytes: Buffer): Buffer | null {
  try {
    return inflateSync(bytes);
  } catch {
    try {
      return inflateRawSync(bytes);
    } catch {
      return null;
    }
  }
}

interface PdfStreamCandidate {
  dict: string;
  data: Buffer;
}

function scanPdfStreams(pdfBuffer: Buffer): PdfStreamCandidate[] {
  const raw = pdfBuffer.toString("latin1");
  const candidates: PdfStreamCandidate[] = [];
  let searchPos = 0;

  while (searchPos < raw.length) {
    const streamIdx = raw.indexOf("stream", searchPos);
    if (streamIdx === -1) break;

    // Ensure 'stream' is a standalone keyword, not part of 'endstream' or a name
    const prevChar = streamIdx > 0 ? raw[streamIdx - 1] : "\n";
    if (!/[\s>\]]/.test(prevChar)) {
      searchPos = streamIdx + 6;
      continue;
    }

    let dataStart = streamIdx + 6;
    if (raw[dataStart] === "\r" && raw[dataStart + 1] === "\n") {
      dataStart += 2;
    } else if (raw[dataStart] === "\n" || raw[dataStart] === "\r") {
      dataStart += 1;
    } else {
      searchPos = streamIdx + 6;
      continue;
    }

    const endStreamIdx = raw.indexOf("endstream", dataStart);
    if (endStreamIdx === -1) break;

    let dataEnd = endStreamIdx;
    if (dataEnd > dataStart && raw[dataEnd - 1] === "\n") dataEnd--;
    if (dataEnd > dataStart && raw[dataEnd - 1] === "\r") dataEnd--;

    // Grab preceding dictionary (up to 1024 chars back)
    const dictWindowStart = Math.max(0, streamIdx - 1024);
    const beforeStream = raw.slice(dictWindowStart, streamIdx);
    const dictStart = beforeStream.lastIndexOf("<<");
    const dict = dictStart !== -1 ? beforeStream.slice(dictStart) : "";

    candidates.push({
      dict,
      data: pdfBuffer.subarray(dataStart, dataEnd)
    });

    searchPos = endStreamIdx + 9;
  }

  return candidates;
}

export async function extractFacturXFromPdf(input: PdfExtractionInput): Promise<PdfExtractionResult> {
  let pdfBuffer: Buffer;
  try {
    if (input.filePath) {
      pdfBuffer = readFileSync(input.filePath);
    } else if (input.base64) {
      const cleaned = input.base64
        .replace(/^data:application\/pdf;base64,/i, "")
        .replace(/\s+/g, "");
      pdfBuffer = Buffer.from(cleaned, "base64");
    } else {
      return {
        found: false,
        embeddedFilename: null,
        streamEncoding: null,
        xmlLength: 0,
        xml: null,
        validation: null,
        errors: ["Either 'filePath' or 'base64' must be provided."]
      };
    }
  } catch (err) {
    return {
      found: false,
      embeddedFilename: null,
      streamEncoding: null,
      xmlLength: 0,
      xml: null,
      validation: null,
      errors: [`Failed to read PDF input: ${err instanceof Error ? err.message : String(err)}`]
    };
  }

  if (pdfBuffer.length < 5 || !pdfBuffer.subarray(0, 8).toString("latin1").includes("%PDF-")) {
    return {
      found: false,
      embeddedFilename: null,
      streamEncoding: null,
      xmlLength: 0,
      xml: null,
      validation: null,
      errors: ["Input does not appear to be a valid PDF file (missing %PDF- header)."]
    };
  }

  const envelope = await readPdfEnvelope(pdfBuffer);
  const detectedFilenames = envelope?.filenames ?? [];
  const preferredFilename =
    detectedFilenames.find((name) => FACTURX_NAMES.includes(name)) ??
    detectedFilenames[0] ??
    null;
  const check = (xml: string): ValidationResult => checkEnvelope(envelope, validateFacturXXml(xml));

  const streams = scanPdfStreams(pdfBuffer);

  // Prioritize streams whose dictionary indicates an EmbeddedFile or XML subtype
  const prioritized = [...streams].sort((a, b) => {
    const score = (dict: string): number => {
      let s = 0;
      if (/\/EmbeddedFile/i.test(dict)) s += 4;
      if (/xml/i.test(dict)) s += 2;
      if (/\/FlateDecode/i.test(dict)) s += 1;
      return s;
    };
    return score(b.dict) - score(a.dict);
  });

  for (const candidate of prioritized) {
    const isFlate = /\/FlateDecode/i.test(candidate.dict);

    if (isFlate) {
      const inflated = tryDecompressFlate(candidate.data);
      if (inflated) {
        const xmlSlice = extractCiiXmlSlice(inflated.toString("utf8"));
        if (xmlSlice) {
          return {
            found: true,
            embeddedFilename: preferredFilename,
            streamEncoding: "FlateDecode",
            xmlLength: xmlSlice.length,
            xml: xmlSlice,
            validation: check(xmlSlice),
            errors: []
          };
        }
      }
    }

    // Try raw UTF-8 stream
    const rawText = candidate.data.toString("utf8");
    const rawSlice = extractCiiXmlSlice(rawText);
    if (rawSlice) {
      return {
        found: true,
        embeddedFilename: preferredFilename,
        streamEncoding: "raw",
        xmlLength: rawSlice.length,
        xml: rawSlice,
        validation: check(rawSlice),
        errors: []
      };
    }

    // Fallback: try FlateDecode even if dictionary omitted or obscured /Filter
    if (!isFlate) {
      const inflated = tryDecompressFlate(candidate.data);
      if (inflated) {
        const xmlSlice = extractCiiXmlSlice(inflated.toString("utf8"));
        if (xmlSlice) {
          return {
            found: true,
            embeddedFilename: preferredFilename,
            streamEncoding: "FlateDecode",
            xmlLength: xmlSlice.length,
            xml: xmlSlice,
            validation: check(xmlSlice),
            errors: []
          };
        }
      }
    }
  }

  // Last-resort direct buffer scan for uncompressed CrossIndustryInvoice XML
  const fallbackXml = extractCiiXmlSlice(pdfBuffer.toString("utf8"));
  if (fallbackXml) {
    return {
      found: true,
      embeddedFilename: preferredFilename,
      streamEncoding: "raw",
      xmlLength: fallbackXml.length,
      xml: fallbackXml,
      validation: check(fallbackXml),
      errors: []
    };
  }

  return {
    found: false,
    embeddedFilename: preferredFilename,
    streamEncoding: null,
    xmlLength: 0,
    xml: null,
    validation: null,
    errors: [
      preferredFilename
        ? `Found embedded file reference '${preferredFilename}', but no valid CrossIndustryInvoice XML stream could be extracted.`
        : "No embedded Factur-X / ZUGFeRD CrossIndustryInvoice XML stream found in this PDF."
    ]
  };
}
