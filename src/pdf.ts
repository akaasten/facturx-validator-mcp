import { readFileSync } from "node:fs";
import { inflateRawSync, inflateSync } from "node:zlib";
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

const KNOWN_FILENAME_PATTERNS = [
  /\/(?:UF|F)\s*\(\s*([^)]*(?:factur-x|zugferd|xrechnung)[^)]*\.xml)\s*\)/gi,
  /\/(?:UF|F)\s*<([0-9A-Fa-f]+)>/g
];

function decodePdfHexString(hex: string): string {
  const clean = hex.replace(/\s+/g, "");
  if (clean.length % 2 !== 0) return "";
  const bytes = Buffer.from(clean, "hex");
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    // UTF-16BE BOM
    let out = "";
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    }
    return out;
  }
  return bytes.toString("latin1");
}

function detectEmbeddedFilenames(pdfText: string): string[] {
  const found: string[] = [];
  for (const regex of KNOWN_FILENAME_PATTERNS) {
    regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(pdfText)) !== null) {
      const candidate = regex === KNOWN_FILENAME_PATTERNS[1] ? decodePdfHexString(match[1]) : match[1];
      if (/(?:factur-x|zugferd|xrechnung).*\.xml$/i.test(candidate)) {
        found.push(candidate);
      }
    }
  }
  return found;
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

export function extractFacturXFromPdf(input: PdfExtractionInput): PdfExtractionResult {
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

  const pdfLatin1 = pdfBuffer.toString("latin1");
  const detectedFilenames = detectEmbeddedFilenames(pdfLatin1);
  const preferredFilename = detectedFilenames[0] ?? null;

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
            embeddedFilename: preferredFilename ?? "factur-x.xml",
            streamEncoding: "FlateDecode",
            xmlLength: xmlSlice.length,
            xml: xmlSlice,
            validation: validateFacturXXml(xmlSlice),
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
        embeddedFilename: preferredFilename ?? "factur-x.xml",
        streamEncoding: "raw",
        xmlLength: rawSlice.length,
        xml: rawSlice,
        validation: validateFacturXXml(rawSlice),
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
            embeddedFilename: preferredFilename ?? "factur-x.xml",
            streamEncoding: "FlateDecode",
            xmlLength: xmlSlice.length,
            xml: xmlSlice,
            validation: validateFacturXXml(xmlSlice),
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
      embeddedFilename: preferredFilename ?? "factur-x.xml",
      streamEncoding: "raw",
      xmlLength: fallbackXml.length,
      xml: fallbackXml,
      validation: validateFacturXXml(fallbackXml),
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
