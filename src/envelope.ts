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
  PDFRef,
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
const RDF_NAMESPACE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const FACTURX_XMP_NAMESPACE = /^urn:(?:factur-x|zugferd|ferd):pdfa:CrossIndustryDocument:invoice:\d+p\d+#$/;

/**
 * An INVOICE DocumentType in the Factur-X namespace, resolved where it is written (prefixed or default).
 * XMP properties belong to an rdf:Description of rdf:RDF, as its attributes or direct children.
 */
function hasFacturXDescription(xmp: string): boolean {
  const namespaceOf = (name: string, scope: Map<string, string>): string => {
    const colon = name.indexOf(":");
    return scope.get(colon === -1 ? "" : name.slice(0, colon)) ?? "";
  };
  const localOf = (name: string): string => name.slice(name.indexOf(":") + 1);
  const isDocumentType = (name: string, value: string, scope: Map<string, string>): boolean =>
    localOf(name) === "DocumentType" && FACTURX_XMP_NAMESPACE.test(namespaceOf(name, scope)) && value.trim() === "INVOICE";
  const bind = (node: XmlNode, inherited: Map<string, string>): Map<string, string> => {
    // Copy the bindings only where an element declares some, so that large packets stay cheap.
    let scope = inherited;
    for (const [name, value] of Object.entries(node.attributes)) {
      if (name !== "xmlns" && !name.startsWith("xmlns:")) continue;
      if (scope === inherited) scope = new Map(inherited);
      scope.set(name.slice(6), value);
    }
    return scope;
  };
  const isRdf = (node: XmlNode, local: string, scope: Map<string, string>): boolean =>
    localOf(node.name) === local && namespaceOf(node.name, scope) === RDF_NAMESPACE;
  const describes = (node: XmlNode, scope: Map<string, string>): boolean =>
    // An attribute without a prefix has no namespace, even under a default declaration.
    Object.entries(node.attributes).some(([name, value]) => name.includes(":") && isDocumentType(name, value, scope)) ||
    node.children.some((child) => child.children.length === 0 && isDocumentType(child.name, child.text, bind(child, scope)));
  const visit = (node: XmlNode, inherited: Map<string, string>): boolean => {
    const scope = bind(node, inherited);
    if (!isRdf(node, "RDF", scope)) return node.children.some((child) => visit(child, scope));
    // A blank node (rdf:nodeID) is another resource, never the document.
    const isBlank = (child: XmlNode): boolean => {
      const childScope = bind(child, scope);
      return Object.keys(child.attributes).some(
        (name) => name.includes(":") && localOf(name) === "nodeID" && namespaceOf(name, childScope) === RDF_NAMESPACE
      );
    };
    const descriptions = node.children.filter(
      (child) => isRdf(child, "Description", bind(child, scope)) && !isBlank(child)
    );
    // The document is the empty subject, or the one subject that every description names.
    // rdf:about itself: the parser's local-name alias could come from another namespace.
    const subject = (child: XmlNode): string => {
      const childScope = bind(child, scope);
      const about = Object.entries(child.attributes).find(
        ([name]) => name.includes(":") && localOf(name) === "about" && namespaceOf(name, childScope) === RDF_NAMESPACE
      );
      return about?.[1] ?? "";
    };
    const shared = new Set(descriptions.map(subject)).size === 1;
    return descriptions.some((child) => (shared || subject(child) === "") && describes(child, bind(child, scope)));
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

/**
 * File names of every embedded file specification the current catalog leads to. An object that an
 * update left behind is not part of the document any more.
 */
function attachmentNames(document: PDFDocument): string[] {
  const found = new Set<string>();
  const seen = new Set<PDFObject>();
  const pending: PDFObject[] = [document.catalog];
  const visit = (object: PDFObject): void => {
    // One entry at a time: spreading a large array would exceed the argument limit.
    if (object instanceof PDFArray) for (const item of object.asArray()) pending.push(item);
    const dict = object instanceof PDFStream ? object.dict : object instanceof PDFDict ? object : null;
    if (!dict) return;
    const embedded = dict.lookup(PDFName.of("EF"));
    if (
      embedded instanceof PDFDict &&
      ["UF", "F"].some((key) => embedded.lookup(PDFName.of(key)) instanceof PDFStream)
    ) {
      // One name per specification: readers take /UF, and /F only without it.
      const value = dict.lookup(PDFName.of("UF")) ?? dict.lookup(PDFName.of("F"));
      if (value instanceof PDFString || value instanceof PDFHexString) {
        const name = value.decodeText();
        if (/\.xml$/i.test(name)) found.add(name);
      }
    }
    for (const value of dict.values()) pending.push(value);
  };
  while (pending.length > 0) {
    const next = pending.pop()!;
    const object = next instanceof PDFRef ? document.context.lookup(next) : next;
    if (!object || seen.has(object)) continue;
    seen.add(object);
    visit(object);
  }
  return [...found];
}

function documentHasFacturXXmp(document: PDFDocument): boolean {
  const metadata = document.catalog.lookup(PDFName.of("Metadata"));
  if (!(metadata instanceof PDFRawStream)) return false;
  // Metadata that cannot be decoded is missing metadata: the attachment names still count.
  try {
    return hasFacturXDescription(Buffer.from(decodePDFRawStream(metadata).decode()).toString("utf8"));
  } catch {
    return false;
  }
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
