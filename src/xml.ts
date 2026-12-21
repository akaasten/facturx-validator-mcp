/**
 * Lightweight, zero-dependency, namespace-aware XML parser for Factur-X CII documents.
 */

export interface XmlNode {
  name: string;
  localName: string;
  attributes: Record<string, string>;
  children: XmlNode[];
  text: string;
}

export class XmlParseError extends Error {
  readonly offset: number;

  constructor(message: string, offset: number) {
    super(message);
    this.name = "XmlParseError";
    this.offset = offset;
  }
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'"
};

function decodeEntities(raw: string): string {
  if (!raw.includes("&")) {
    return raw;
  }
  return raw.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (full, entity: string) => {
    if (entity.startsWith("#x")) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    if (entity.startsWith("#")) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    return NAMED_ENTITIES[entity] ?? full;
  });
}

function getLocalName(qualifiedName: string): string {
  const colonIdx = qualifiedName.indexOf(":");
  return colonIdx === -1 ? qualifiedName : qualifiedName.slice(colonIdx + 1);
}

function isWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r";
}

export function parseXml(input: string): XmlNode {
  let src = input;
  if (src.charCodeAt(0) === 0xfeff) {
    src = src.slice(1);
  }

  let pos = 0;
  const len = src.length;

  function skipWs(): void {
    while (pos < len && isWhitespace(src[pos])) {
      pos++;
    }
  }

  function skipMisc(): void {
    while (pos < len) {
      skipWs();
      if (src.startsWith("<!--", pos)) {
        const end = src.indexOf("-->", pos + 4);
        if (end === -1) {
          throw new XmlParseError("Unclosed XML comment", pos);
        }
        pos = end + 3;
      } else if (src.startsWith("<?", pos)) {
        const end = src.indexOf("?>", pos + 2);
        if (end === -1) {
          throw new XmlParseError("Unclosed XML processing instruction", pos);
        }
        pos = end + 2;
      } else if (src.startsWith("<!DOCTYPE", pos)) {
        pos += 9;
        let depth = 1;
        let inQuote: string | null = null;
        while (pos < len && depth > 0) {
          const ch = src[pos];
          if (inQuote) {
            if (ch === inQuote) inQuote = null;
          } else {
            if (ch === '"' || ch === "'") inQuote = ch;
            else if (ch === "<") depth++;
            else if (ch === ">") depth--;
          }
          pos++;
        }
        if (depth !== 0) {
          throw new XmlParseError("Unclosed DOCTYPE declaration", pos);
        }
      } else {
        break;
      }
    }
  }

  function readName(): string {
    const start = pos;
    while (pos < len) {
      const ch = src[pos];
      if (isWhitespace(ch) || ch === ">" || ch === "/" || ch === "=" || ch === "<") {
        break;
      }
      pos++;
    }
    if (pos === start) {
      throw new XmlParseError(`Expected XML name at offset ${pos}`, pos);
    }
    return src.slice(start, pos);
  }

  function parseAttributes(): { attributes: Record<string, string>; selfClosing: boolean } {
    const attributes: Record<string, string> = {};
    while (pos < len) {
      skipWs();
      if (src.startsWith("/>", pos)) {
        pos += 2;
        return { attributes, selfClosing: true };
      }
      if (src[pos] === ">") {
        pos += 1;
        return { attributes, selfClosing: false };
      }

      const attrName = readName();
      skipWs();
      if (src[pos] !== "=") {
        throw new XmlParseError(`Expected '=' after attribute '${attrName}' at offset ${pos}`, pos);
      }
      pos++;
      skipWs();

      const quote = src[pos];
      if (quote !== '"' && quote !== "'") {
        throw new XmlParseError(`Expected quote for attribute '${attrName}' at offset ${pos}`, pos);
      }
      pos++;
      const valStart = pos;
      const closeQuote = src.indexOf(quote, pos);
      if (closeQuote === -1) {
        throw new XmlParseError(`Unclosed attribute value for '${attrName}'`, valStart);
      }
      const rawVal = src.slice(valStart, closeQuote);
      pos = closeQuote + 1;

      attributes[attrName] = decodeEntities(rawVal);
      const localAttr = getLocalName(attrName);
      if (localAttr !== attrName && !(localAttr in attributes)) {
        attributes[localAttr] = attributes[attrName];
      }
    }
    throw new XmlParseError("Unexpected end of XML inside opening tag", pos);
  }

  function parseElement(): XmlNode {
    if (src[pos] !== "<") {
      throw new XmlParseError(`Expected '<' at offset ${pos}`, pos);
    }
    pos++;
    const name = readName();
    const { attributes, selfClosing } = parseAttributes();
    const node: XmlNode = {
      name,
      localName: getLocalName(name),
      attributes,
      children: [],
      text: ""
    };

    if (selfClosing) {
      return node;
    }

    const textParts: string[] = [];
    while (pos < len) {
      if (src.startsWith("</", pos)) {
        pos += 2;
        const closeName = readName();
        skipWs();
        if (src[pos] !== ">") {
          throw new XmlParseError(`Expected '>' after closing tag '</${closeName}'`, pos);
        }
        pos++;
        if (closeName !== name) {
          throw new XmlParseError(
            `Mismatched closing tag: expected '</${name}>' but found '</${closeName}>'`,
            pos
          );
        }
        node.text = textParts.join("");
        return node;
      }

      if (src.startsWith("<!--", pos)) {
        const end = src.indexOf("-->", pos + 4);
        if (end === -1) {
          throw new XmlParseError("Unclosed XML comment", pos);
        }
        pos = end + 3;
        continue;
      }

      if (src.startsWith("<![CDATA[", pos)) {
        const end = src.indexOf("]]>", pos + 9);
        if (end === -1) {
          throw new XmlParseError("Unclosed CDATA section", pos);
        }
        textParts.push(src.slice(pos + 9, end));
        pos = end + 3;
        continue;
      }

      if (src.startsWith("<?", pos)) {
        const end = src.indexOf("?>", pos + 2);
        if (end === -1) {
          throw new XmlParseError("Unclosed processing instruction", pos);
        }
        pos = end + 2;
        continue;
      }

      if (src[pos] === "<") {
        node.children.push(parseElement());
        continue;
      }

      const nextTag = src.indexOf("<", pos);
      if (nextTag === -1) {
        throw new XmlParseError(`Unclosed element '<${name}>' before end of document`, pos);
      }
      textParts.push(decodeEntities(src.slice(pos, nextTag)));
      pos = nextTag;
    }

    throw new XmlParseError(`Unclosed element '<${name}>' at end of document`, pos);
  }

  skipMisc();
  if (pos >= len) {
    throw new XmlParseError("XML document is empty", pos);
  }
  const root = parseElement();
  skipMisc();
  if (pos < len) {
    throw new XmlParseError(`Unexpected trailing content after root element at offset ${pos}`, pos);
  }
  return root;
}

export function findChild(node: XmlNode | undefined, localName: string): XmlNode | undefined {
  if (!node) return undefined;
  return node.children.find((child) => child.localName === localName);
}

export function findChildren(node: XmlNode | undefined, localName: string): XmlNode[] {
  if (!node) return [];
  return node.children.filter((child) => child.localName === localName);
}

export function findByPath(node: XmlNode | undefined, ...path: string[]): XmlNode | undefined {
  let current = node;
  for (const segment of path) {
    current = findChild(current, segment);
    if (!current) return undefined;
  }
  return current;
}

export function findAllByPath(node: XmlNode | undefined, ...path: string[]): XmlNode[] {
  if (!node) return [];
  let current: XmlNode[] = [node];
  for (const segment of path) {
    const next: XmlNode[] = [];
    for (const item of current) {
      next.push(...findChildren(item, segment));
    }
    current = next;
  }
  return current;
}

export function getText(node: XmlNode | undefined): string | undefined {
  if (!node) return undefined;
  const trimmed = node.text.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}
