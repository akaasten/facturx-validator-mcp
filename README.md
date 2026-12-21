# facturx-validator-mcp

Open-source **MCP server** (Model Context Protocol) and standalone **CLI** to validate **Factur-X / ZUGFeRD** CII XML invoices, verify **EN 16931** mandatory business terms, check `HT + TVA = TTC` arithmetic, and extract embedded XML from Factur-X PDFs.

Need a quick visual check or PDF-to-Factur-X conversion without installing anything? Try the free browser-based validator and converter at **[checkfacturx.app](https://checkfacturx.app)**.

---

## Resume en francais

`facturx-validator-mcp` est un serveur MCP (pour Claude Desktop, Cursor et agents IA) ainsi qu'un outil en ligne de commande (`facturx-validate`) permettant de :

- Detecter le profil Factur-X (`MINIMUM`, `BASIC WL`, `BASIC`, `EN 16931`, `EXTENDED`) a partir d'un XML CII (`CrossIndustryInvoice`).
- Verifier les champs obligatoires EN 16931 (numero de facture BT-1, date BT-2, type BT-3, devise BT-5, vendeur BT-27, SIREN vendeur BT-30, acheteur BT-44, totaux BT-109, BT-110, BT-112).
- Controler la coherence arithmetique `HT + TVA = TTC` (ainsi que `LineTotal` et `DuePayable`).
- Extraire le fichier `factur-x.xml` (ou `zugferd-invoice.xml`) embarque dans un PDF (flux brut ou compresse `FlateDecode`) et le valider automatiquement.
- Evaluer la conformite pour la reforme francaise de facturation electronique 2026-2027.

Pour valider ou convertir un PDF en Factur-X directement dans votre navigateur : **[https://checkfacturx.app](https://checkfacturx.app)**.

---

## Features

- **3 MCP Tools** via stdio transport (`@modelcontextprotocol/sdk` + `zod`):
  - `validate_facturx_xml`: Parses a Factur-X CII XML string (`CrossIndustryInvoice`), detects the profile (`MINIMUM`, `BASIC WL`, `BASIC`, `EN 16931`, `EXTENDED`), validates mandatory EN 16931 business terms (`BT-1`, `BT-2`, `BT-3`, `BT-5`, `BT-27`, `BT-30`, `BT-44`, `BT-109`, `BT-110`, `BT-112`), verifies `HT + TVA = TTC` arithmetic, and checks French 2026-2027 readiness (including SIREN Luhn validation).
  - `extract_facturx_from_pdf`: Accepts a local `filePath` or `base64`-encoded PDF, scans for embedded `factur-x.xml` / `zugferd-invoice.xml` / `CrossIndustryInvoice` streams (both raw and `FlateDecode` zlib streams), extracts the XML, and runs `validate_facturx_xml` on it.
  - `explain_facturx_profile`: Explains all 5 Factur-X profiles (`MINIMUM`, `BASIC WL`, `BASIC`, `EN 16931`, `EXTENDED`) and French 2026-2027 e-invoicing readiness in English or French.
- **Standalone CLI** (`facturx-validate`): Validate `.xml` or `.pdf` files from the terminal with human-readable or `--json` output and standard exit codes (`0` valid, `1` errors).
- **Zero external XML or PDF runtime bloat**: Built on Node.js built-ins (`node:zlib`, `node:fs`) plus `@modelcontextprotocol/sdk` and `zod`.

---

## Installation

```bash
npm install -g facturx-validator-mcp
```

Or build from source:

```bash
git clone https://github.com/akaasten/facturx-validator-mcp.git
cd facturx-validator-mcp
npm install
npm run build
```

---

## MCP Configuration

### Claude Desktop

Add this to your `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "facturx-validator": {
      "command": "npx",
      "args": ["-y", "facturx-validator-mcp"]
    }
  }
}
```

If running from a local clone after `npm run build`:

```json
{
  "mcpServers": {
    "facturx-validator": {
      "command": "node",
      "args": ["/absolute/path/to/facturx-validator-mcp/dist/src/index.js"]
    }
  }
}
```

### Cursor

Add the same configuration in `.cursor/mcp.json` (project) or `~/.cursor/mcp.json` (global):

```json
{
  "mcpServers": {
    "facturx-validator": {
      "command": "npx",
      "args": ["-y", "facturx-validator-mcp"]
    }
  }
}
```

---

## CLI Usage (`facturx-validate`)

Validate an XML invoice (human-readable report):

```bash
facturx-validate ./invoice-facturx.xml
```

Validate a Factur-X PDF invoice and output JSON:

```bash
facturx-validate ./invoice-facturx.pdf --json
```

If running from source without global install:

```bash
node dist/src/cli.js ./invoice-facturx.pdf
```

Exit codes:
- `0`: Valid Factur-X invoice
- `1`: Validation errors, missing embedded XML, or invalid arguments

---

## MCP Tool Reference

### 1. `validate_facturx_xml`

Input:
- `xml` (`string`, required): Raw Factur-X / ZUGFeRD `CrossIndustryInvoice` XML string.

Checks performed:
- Well-formed XML parsing and `CrossIndustryInvoice` root verification
- Profile detection (`MINIMUM`, `BASIC WL`, `BASIC`, `EN 16931`, `EXTENDED`) from `BT-24` (`GuidelineSpecifiedDocumentContextParameter/ID`)
- Mandatory EN 16931 fields:
  - `BT-1`: Invoice number (`ExchangedDocument/ID`)
  - `BT-2`: Issue date (`ExchangedDocument/IssueDateTime/DateTimeString`)
  - `BT-3`: Type code (`ExchangedDocument/TypeCode`)
  - `BT-5`: Currency (`InvoiceCurrencyCode`)
  - `BT-27`: Seller name (`SellerTradeParty/Name`)
  - `BT-30`: Seller legal ID / SIREN (`SellerTradeParty/SpecifiedLegalOrganization/ID`)
  - `BT-44`: Buyer name (`BuyerTradeParty/Name`)
  - `BT-109`: Tax basis total HT (`TaxBasisTotalAmount`)
  - `BT-110`: Tax total TVA (`TaxTotalAmount`)
  - `BT-112`: Grand total TTC (`GrandTotalAmount`)
- Arithmetic checks: `BT-109 + BT-110 = BT-112` (`HT + TVA = TTC`), plus `LineTotalAmount` and `DuePayableAmount` consistency when present.
- French 2026-2027 readiness signals (9-digit SIREN Luhn validation when applicable, buyer SIREN `BT-47` check, profile sufficiency).

### 2. `extract_facturx_from_pdf`

Input:
- `filePath` (`string`, optional): Local path to a PDF file.
- `base64` (`string`, optional): Base64-encoded PDF content (supports `data:application/pdf;base64,...` prefix).

Provide at least one of `filePath` or `base64`. Automatically decompresses `/FlateDecode` streams using Node's built-in `node:zlib`, skips XMP metadata streams, extracts the embedded `CrossIndustryInvoice` XML, and runs `validate_facturx_xml`.

### 3. `explain_facturx_profile`

Input:
- `profile` (`string`, optional): Focus on `MINIMUM`, `BASIC WL`, `BASIC`, `EN 16931`, or `EXTENDED`.
- `language` (`"en" | "fr"`, optional): Summary language (`"en"` by default).

Returns profile URN identifiers, EN 16931 compliance details, French 2026-2027 mandate milestones (September 2026 and September 2027), and a link to **[https://checkfacturx.app](https://checkfacturx.app)**.

---

## Development & Tests

```bash
npm run build
npm test
```

Tests use Node's built-in `node:test` runner and cover valid EN 16931 XML, all 5 profile detections, missing SIREN (`BT-30`), `HT + TVA != TTC` arithmetic errors, malformed XML, raw and `FlateDecode` PDF extraction, and CLI exit codes.

---

## License

MIT License (2026). See [LICENSE](./LICENSE).
