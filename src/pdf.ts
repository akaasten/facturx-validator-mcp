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

interface PdfObjectFacts {
  filenames: string[];
  /** /Metadata of the active catalog; null when it has none, undefined without a catalog. */
  metadataId: string | null | undefined;
}

/**
 * Reads the keys of PDF dictionaries: comments are skipped and a string is one token, so text
 * inside them is never taken for a key. A dictionary only owns its direct entries.
 */
function readPdfObjects(objects: string): PdfObjectFacts {
  const found = new Set<string>();
  const catalogs = new Map<string, string | null>();
  let lastCatalog: string | null | undefined;
  let rootId = "";
  let objectId = "";
  let beforePrevious = "";
  const dictionaries: string[][] = [];
  const tokens = /%[^\r\n]*|<<|>>|<[0-9A-Fa-f\s]*>|\(|\/[^\s()<>[\]{}/%]*|[^\s()<>[\]{}/%]+/g;
  let previous = "";
  for (let match = tokens.exec(objects); match; match = tokens.exec(objects)) {
    let token = match[0];
    if (token.startsWith("%")) continue;
    if (token.startsWith("/")) token = token.replace(/#([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    let text: string | null = null;
    if (token === "(") {
      let depth = 1;
      let end = tokens.lastIndex;
      for (; end < objects.length; end++) {
        if (objects[end] === "\\") end++;
        else if (objects[end] === "(") depth++;
        else if (objects[end] === ")" && --depth === 0) break;
      }
      text = decodePdfLiteralString(objects.slice(tokens.lastIndex, end));
      tokens.lastIndex = end + 1;
    } else if (token.startsWith("<") && token !== "<<") {
      text = decodePdfHexString(token.slice(1, -1));
    }
    if (text !== null) {
      if ((previous === "/F" || previous === "/UF") && /\.xml$/i.test(text)) found.add(text);
      token = "()";
    }
    if (token === "obj" && dictionaries.length === 0) objectId = `${beforePrevious} ${previous}`;
    if (token === "<<") {
      dictionaries.push([]);
    } else if (token === ">>") {
      const own = dictionaries.pop() ?? [];
      const reference = (key: string): string | null => {
        const i = own.indexOf(key);
        return i !== -1 && own[i + 3] === "R" ? `${own[i + 1]} ${own[i + 2]}` : null;
      };
      // A trailer or cross-reference stream names the active catalog; the last one written wins.
      rootId = reference("/Root") ?? rootId;
      if (own.some((key, i) => key === "/Type" && own[i + 1] === "/Catalog")) {
        lastCatalog = reference("/Metadata");
        if (dictionaries.length === 0) catalogs.set(objectId, lastCatalog);
      }
      dictionaries.at(-1)?.push("<<>>");
    } else {
      dictionaries.at(-1)?.push(token);
    }
    beforePrevious = previous;
    previous = token;
  }
  const metadataId = catalogs.has(rootId) ? catalogs.get(rootId) : lastCatalog;
  return { filenames: [...found], metadataId };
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

    // The dictionary and the object header sit between the previous stream and this one.
    const beforeStream = raw.slice(searchPos, streamIdx);
    const dictStart = outerDictStart(beforeStream);
    const dict = dictStart !== -1 ? beforeStream.slice(dictStart) : "";

    const header = [...beforeStream.matchAll(/(?<!\d)(\d{1,10})\s+(\d{1,5})\s+obj\b/g)].pop();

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

/** Writes each object of an object stream with its own header, like the objects of the file. */
function unpackObjectStream(dict: string, content: string): string {
  const first = Number(/\/First\s+(\d+)/.exec(dict)?.[1]);
  if (!Number.isInteger(first)) return content;
  const index = content.slice(0, first).trim().split(/\s+/).map(Number);
  let out = "";
  for (let i = 0; i + 1 < index.length; i += 2) {
    const end = i + 3 < index.length ? first + index[i + 3] : content.length;
    out += `${index[i]} 0 obj\n${content.slice(first + index[i + 1], end)}\nendobj\n`;
  }
  return out;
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
    if (/\/ObjStm/.test(stream.dict)) text += `\n${unpackObjectStream(stream.dict, inflate(stream).toString("latin1"))}\n`;
    position = stream.end;
  }
  return text + raw.slice(position);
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
  const { filenames: detectedFilenames, metadataId } = readPdfObjects(objects);
  const preferredFilename =
    detectedFilenames.find((name) => FACTURX_NAMES.includes(name.toLowerCase())) ??
    detectedFilenames[0] ??
    null;
  // Only the document-level metadata counts. Without a readable catalog, any metadata stream does.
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
