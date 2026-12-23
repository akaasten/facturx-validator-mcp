/**
 * The PDF envelope of a Factur-X file: attachment names and document-level XMP metadata.
 * The PDF objects are read by pdf-lib, which knows object streams, indirect references,
 * escaped names and both kinds of strings.
 */
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFObject,
  PDFRawStream,
  PDFStream,
  PDFString,
  decodePDFRawStream
} from "pdf-lib";
import { XmlNode, parseXml } from "./xml.js";

export interface PdfEnvelope {
  filenames: string[];
  hasFacturXXmp: boolean;
}

export const FACTURX_NAMES = ["factur-x.xml", "xrechnung.xml"];
export const LEGACY_NAMES = ["zugferd-invoice.xml"];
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

/** File names of every file specification, wherever it sits in the object tree. */
function attachmentNames(document: PDFDocument): string[] {
  const found = new Set<string>();
  const visit = (object: PDFObject): void => {
    if (object instanceof PDFArray) object.asArray().forEach(visit);
    const dict = object instanceof PDFStream ? object.dict : object instanceof PDFDict ? object : null;
    if (!dict) return;
    if (dict.has(PDFName.of("EF")) || dict.lookup(PDFName.of("Type")) === PDFName.of("Filespec")) {
      for (const key of ["UF", "F"]) {
        const value = dict.lookup(PDFName.of(key));
        if (value instanceof PDFString || value instanceof PDFHexString) {
          const name = value.decodeText();
          if (/\.xml$/i.test(name)) found.add(name);
        }
      }
    }
    // Direct children only: referenced objects are enumerated on their own.
    dict.values().forEach(visit);
  };
  for (const [, object] of document.context.enumerateIndirectObjects()) visit(object);
  return [...found];
}

function documentHasFacturXXmp(document: PDFDocument): boolean {
  const metadata = document.catalog.lookup(PDFName.of("Metadata"));
  if (!(metadata instanceof PDFRawStream)) return false;
  return hasFacturXDescription(Buffer.from(decodePDFRawStream(metadata).decode()).toString("utf8"));
}

/** Returns null when the PDF structure cannot be read. */
export async function readPdfEnvelope(pdf: Buffer): Promise<PdfEnvelope | null> {
  try {
    const document = await PDFDocument.load(pdf, { ignoreEncryption: true, updateMetadata: false });
    return { filenames: attachmentNames(document), hasFacturXXmp: documentHasFacturXXmp(document) };
  } catch {
    return null;
  }
}
