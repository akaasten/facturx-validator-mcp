import { readFileSync } from "node:fs";
import { inflateRawSync, inflateSync } from "node:zlib";
import { ValidationResult, validateFacturXXml } from "./validator.js";
import { XmlNode, parseXml } from "./xml.js";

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

const FILENAME_PATTERNS = [/\/(?:UF|F)\s*\(((?:\\[\s\S]|[^()\\])*)\)/g, /\/(?:UF|F)\s*<([0-9A-Fa-f\s]+)>/g];
const FACTURX_NAMES = ["factur-x.xml", "xrechnung.xml"];
const LEGACY_NAMES = ["zugferd-invoice.xml"];
const FACTURX_XMP_NAMESPACE = /^urn:(?:factur-x|zugferd|ferd):pdfa:CrossIndustryDocument:invoice:\d+p\d+#$/;

/** An INVOICE DocumentType in the Factur-X namespace, resolved where it is written (prefixed or default). */
function hasFacturXDescription(xmp: string): boolean {
  const isDocumentType = (name: string, value: string, scope: Map<string, string>, fallback: string): boolean => {
    const colon = name.indexOf(":");
    const uri = scope.get(colon === -1 ? fallback : name.slice(0, colon)) ?? "";
    return (
      name.slice(colon + 1) === "DocumentType" &&
      FACTURX_XMP_NAMESPACE.test(uri) &&
      value.trim() === "INVOICE"
    );
  };
  const visit = (node: XmlNode, inherited: Map<string, string>): boolean => {
    // Copy the bindings only where an element declares some, so that large packets stay cheap.
    let scope = inherited;
    for (const [name, value] of Object.entries(node.attributes)) {
      if (name !== "xmlns" && !name.startsWith("xmlns:")) continue;
      if (scope === inherited) scope = new Map(inherited);
      scope.set(name.slice(6), value);
    }
    return (
      (node.children.length === 0 && isDocumentType(node.name, node.text, scope, "")) ||
      // An attribute without a prefix has no namespace, even under a default declaration.
      Object.entries(node.attributes).some(([name, value]) => name.includes(":") && isDocumentType(name, value, scope, "")) ||
      node.children.some((child) => visit(child, scope))
    );
  };
  // Only trailing padding is dropped. A backward scan: a regex anchored at the end is quadratic on padded packets.
  let end = xmp.length;
  while (end > 0 && "\0 \t\r\n".includes(xmp[end - 1])) end--;
  try {
    return visit(parseXml(xmp.slice(0, end).trim()), new Map());
  } catch {
    return false;
  }
}

function decodePdfHexString(hex: string): string {
  const clean = hex.replace(/\s+/g, "");
  if (clean.length % 2 !== 0) return "";
  return decodePdfTextBytes(Buffer.from(clean, "hex"));
}

const PDF_ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" };

/** Resolves the escapes of a PDF literal string: octal codes, control characters, line continuations. */
function decodePdfLiteralString(raw: string): string {
  const bytes = raw.replace(/\\(\r\n|[\r\n]|[0-7]{1,3}|[\s\S])/g, (_, escape: string) => {
    if (/^[\r\n]/.test(escape)) return "";
    if (/^[0-7]/.test(escape)) return String.fromCharCode(parseInt(escape, 8) & 0xff);
    return PDF_ESCAPES[escape] ?? escape;
  });
  return decodePdfTextBytes(Buffer.from(bytes, "latin1"));
}

function decodePdfTextBytes(bytes: Buffer): string {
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

/** XML file names found in the PDF objects, including compressed object streams. */
function detectEmbeddedFilenames(pdfText: string): string[] {
  const found = new Set<string>();
  FILENAME_PATTERNS.forEach((regex, index) => {
    for (const match of pdfText.matchAll(regex)) {
      const name = index === 0 ? decodePdfLiteralString(match[1]) : decodePdfHexString(match[1]);
      if (/\.xml$/i.test(name)) found.add(name);
    }
  });
  return [...found];
}

/** The two PDF-level checks: attachment name and presence of the Factur-X XMP block. */
function checkEnvelope(filenames: string[], hasFacturXXmp: boolean, validation: ValidationResult): ValidationResult {
  const errors = [...validation.errors];
  const warnings = [...validation.warnings];
  const lower = filenames.map((name) => name.toLowerCase());
  if (!lower.some((name) => FACTURX_NAMES.includes(name))) {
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
  /** Object number and generation, e.g. "12 0". */
  id: string;
  /** Position of the raw data in the file. */
  start: number;
  end: number;
}

/** Start of the dictionary that closes last, so that nested ones (/DecodeParms << ... >>) stay inside it. */
function outerDictStart(text: string): number {
  let depth = 0;
  for (const token of [...text.matchAll(/<<|>>/g)].reverse()) {
    depth += token[0] === ">>" ? 1 : -1;
    if (depth === 0) return token.index;
  }
  return text.lastIndexOf("<<");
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
    const dictStart = outerDictStart(beforeStream);
    const dict = dictStart !== -1 ? beforeStream.slice(dictStart) : "";

    // The object header may sit further back than the dictionary window: search since the previous stream.
    const header = [...raw.slice(searchPos, streamIdx).matchAll(/(?<!\d)(\d{1,10})\s+(\d{1,5})\s+obj\b/g)].pop();

    candidates.push({
      dict,
      data: pdfBuffer.subarray(dataStart, dataEnd),
      id: header ? `${header[1]} ${header[2]}` : "",
      start: dataStart,
      end: dataEnd
    });

    searchPos = endStreamIdx + 9;
  }

  return candidates;
}

/**
 * The PDF objects as text, in file order: stream data is left out (it is not PDF syntax), except
 * object streams, which are inflated in place.
 */
function pdfObjectText(pdfBuffer: Buffer, streams: PdfStreamCandidate[], inflate: (c: PdfStreamCandidate) => Buffer): string {
  const raw = pdfBuffer.toString("latin1");
  let text = "";
  let position = 0;
  for (const stream of streams) {
    text += raw.slice(position, stream.start);
    if (/\/ObjStm/.test(stream.dict)) text += `\n${inflate(stream).toString("latin1")}\n`;
    position = stream.end;
  }
  return text + raw.slice(position);
}

/**
 * The /Metadata reference of the last catalog written (incremental updates append).
 * Returns undefined when no catalog is found, null when the catalog has no metadata.
 */
function catalogMetadataId(objects: string): string | null | undefined {
  const catalog = [...objects.matchAll(/\/Type\s*\/Catalog\b/g)].pop();
  if (!catalog) return undefined;
  const start = outerDictStart(`${objects.slice(0, catalog.index)}>>`);
  if (start === -1) return undefined;
  // Only the catalog's own entries: nested dictionaries are left out.
  let depth = 0;
  let own = "";
  let position = start;
  const tokens = /<<|>>/g;
  tokens.lastIndex = start;
  for (let token = tokens.exec(objects); token; token = tokens.exec(objects)) {
    if (depth === 1) own += `${objects.slice(position, token.index)} `;
    position = token.index + 2;
    depth += token[0] === "<<" ? 1 : -1;
    if (depth === 0) break;
  }
  const reference = /\/Metadata\s+(\d+)\s+(\d+)\s+R\b/.exec(own);
  return reference ? `${reference[1]} ${reference[2]}` : null;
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

  const streams = scanPdfStreams(pdfBuffer);

  const inflatedOrRaw = (c: PdfStreamCandidate): Buffer =>
    /\/FlateDecode/i.test(c.dict) ? (tryDecompressFlate(c.data) ?? c.data) : c.data;
  const objects = pdfObjectText(pdfBuffer, streams, inflatedOrRaw);
  const detectedFilenames = detectEmbeddedFilenames(objects);
  const preferredFilename =
    detectedFilenames.find((name) => FACTURX_NAMES.includes(name.toLowerCase())) ??
    detectedFilenames[0] ??
    null;
  // Only the document-level metadata counts. Without a readable catalog, any metadata stream does.
  const metadataId = catalogMetadataId(objects);
  const documentMetadata =
    metadataId === undefined
      ? streams.filter((c) => /\/Metadata/.test(c.dict))
      : streams.filter((c) => c.id === metadataId).slice(-1);
  const hasFacturXXmp = documentMetadata.some((c) => hasFacturXDescription(inflatedOrRaw(c).toString("utf8")));
  const check = (xml: string): ValidationResult =>
    checkEnvelope(detectedFilenames, hasFacturXXmp, validateFacturXXml(xml));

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
