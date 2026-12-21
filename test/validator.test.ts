import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { deflateSync } from "node:zlib";
import {
  createFacturXMcpServer,
  detectProfile,
  explainFacturXProfile,
  extractFacturXFromPdf,
  validateFacturXXml
} from "../src/index.js";

const VALID_EN16931_XML = `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100"
  xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100"
  xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">
  <rsm:ExchangedDocumentContext>
    <ram:GuidelineSpecifiedDocumentContextParameter>
      <ram:ID>urn:cen.eu:en16931:2017#compliant#urn:factur-x.eu:1p0:en16931</ram:ID>
    </ram:GuidelineSpecifiedDocumentContextParameter>
  </rsm:ExchangedDocumentContext>
  <rsm:ExchangedDocument>
    <ram:ID>FA-2026-0042</ram:ID>
    <ram:TypeCode>380</ram:TypeCode>
    <ram:IssueDateTime>
      <udt:DateTimeString format="102">20260915</udt:DateTimeString>
    </ram:IssueDateTime>
  </rsm:ExchangedDocument>
  <rsm:SupplyChainTradeTransaction>
    <ram:IncludedSupplyChainTradeLineItem>
      <ram:AssociatedDocumentLineDocument>
        <ram:LineID>1</ram:LineID>
      </ram:AssociatedDocumentLineDocument>
      <ram:SpecifiedTradeProduct>
        <ram:Name>Prestation conseil Factur-X</ram:Name>
      </ram:SpecifiedTradeProduct>
      <ram:SpecifiedLineTradeSettlement>
        <ram:SpecifiedTradeSettlementLineMonetarySummation>
          <ram:LineTotalAmount>1000.00</ram:LineTotalAmount>
        </ram:SpecifiedTradeSettlementLineMonetarySummation>
      </ram:SpecifiedLineTradeSettlement>
    </ram:IncludedSupplyChainTradeLineItem>
    <ram:ApplicableHeaderTradeAgreement>
      <ram:SellerTradeParty>
        <ram:Name>Atelier Numerique SAS</ram:Name>
        <ram:SpecifiedLegalOrganization>
          <ram:ID schemeID="0002">732829320</ram:ID>
        </ram:SpecifiedLegalOrganization>
        <ram:SpecifiedTaxRegistration>
          <ram:ID schemeID="VA">FR44732829320</ram:ID>
        </ram:SpecifiedTaxRegistration>
      </ram:SellerTradeParty>
      <ram:BuyerTradeParty>
        <ram:Name>Client Exemple SARL</ram:Name>
        <ram:SpecifiedLegalOrganization>
          <ram:ID schemeID="0002">552032534</ram:ID>
        </ram:SpecifiedLegalOrganization>
      </ram:BuyerTradeParty>
    </ram:ApplicableHeaderTradeAgreement>
    <ram:ApplicableHeaderTradeDelivery />
    <ram:ApplicableHeaderTradeSettlement>
      <ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>
      <ram:SpecifiedTradeSettlementHeaderMonetarySummation>
        <ram:LineTotalAmount>1000.00</ram:LineTotalAmount>
        <ram:TaxBasisTotalAmount>1000.00</ram:TaxBasisTotalAmount>
        <ram:TaxTotalAmount currencyID="EUR">200.00</ram:TaxTotalAmount>
        <ram:GrandTotalAmount>1200.00</ram:GrandTotalAmount>
        <ram:DuePayableAmount>1200.00</ram:DuePayableAmount>
      </ram:SpecifiedTradeSettlementHeaderMonetarySummation>
    </ram:ApplicableHeaderTradeSettlement>
  </rsm:SupplyChainTradeTransaction>
</rsm:CrossIndustryInvoice>`;

function buildSyntheticPdf(opts: {
  xml?: string;
  compress?: boolean;
  includeXmp?: boolean;
}): Buffer {
  const chunks: Buffer[] = [];
  chunks.push(Buffer.from("%PDF-1.7\n", "latin1"));

  if (opts.includeXmp) {
    const xmp = `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"></rdf:RDF></x:xmpmeta>`;
    chunks.push(
      Buffer.from(
        `2 0 obj\n<< /Type /Metadata /Subtype /XML /Length ${xmp.length} >>\nstream\n${xmp}\nendstream\nendobj\n`,
        "latin1"
      )
    );
  }

  if (opts.xml !== undefined) {
    const xmlBuf = Buffer.from(opts.xml, "utf8");
    chunks.push(
      Buffer.from(
        `3 0 obj\n<< /Type /Filespec /F (factur-x.xml) /UF (factur-x.xml) >>\nendobj\n`,
        "latin1"
      )
    );
    if (opts.compress) {
      const deflated = deflateSync(xmlBuf);
      chunks.push(
        Buffer.from(
          `4 0 obj\n<< /Type /EmbeddedFile /Subtype /text#2Fxml /Filter /FlateDecode /Length ${deflated.length} >>\nstream\n`,
          "latin1"
        )
      );
      chunks.push(deflated);
      chunks.push(Buffer.from("\nendstream\nendobj\n", "latin1"));
    } else {
      chunks.push(
        Buffer.from(
          `4 0 obj\n<< /Type /EmbeddedFile /Subtype /text#2Fxml /Length ${xmlBuf.length} >>\nstream\n`,
          "latin1"
        )
      );
      chunks.push(xmlBuf);
      chunks.push(Buffer.from("\nendstream\nendobj\n", "latin1"));
    }
  }

  chunks.push(Buffer.from("%%EOF\n", "latin1"));
  return Buffer.concat(chunks);
}

test("validates a compliant EN 16931 Factur-X XML", () => {
  const result = validateFacturXXml(VALID_EN16931_XML);
  assert.equal(result.valid, true);
  assert.equal(result.profile, "EN 16931");
  assert.equal(result.errors.length, 0);
  assert.equal(result.fields.invoiceNumber, "FA-2026-0042");
  assert.equal(result.fields.issueDate, "20260915");
  assert.equal(result.fields.typeCode, "380");
  assert.equal(result.fields.currencyCode, "EUR");
  assert.equal(result.fields.sellerName, "Atelier Numerique SAS");
  assert.equal(result.fields.sellerLegalId, "732829320");
  assert.equal(result.fields.buyerName, "Client Exemple SARL");
  assert.equal(result.fields.lineItemCount, 1);
  assert.equal(result.totals.taxBasisTotalAmount, 1000);
  assert.equal(result.totals.taxTotalAmount, 200);
  assert.equal(result.totals.grandTotalAmount, 1200);
  assert.equal(result.totals.mathCheckPassed, true);
  assert.equal(result.frenchReadiness.profileSufficientForB2B, true);
  assert.equal(result.frenchReadiness.hasSellerSiren, true);
  assert.equal(result.frenchReadiness.sellerSirenValidFormat, true);
  assert.equal(result.frenchReadiness.hasBuyerSiren, true);
});

test("detects all five Factur-X profiles accurately", () => {
  assert.equal(detectProfile("urn:factur-x.eu:1p0:minimum"), "MINIMUM");
  assert.equal(detectProfile("urn:factur-x.eu:1p0:basicwl"), "BASIC WL");
  assert.equal(
    detectProfile("urn:cen.eu:en16931:2017#compliant#urn:factur-x.eu:1p0:basic"),
    "BASIC"
  );
  assert.equal(detectProfile("urn:cen.eu:en16931:2017"), "EN 16931");
  assert.equal(
    detectProfile("urn:cen.eu:en16931:2017#conformant#urn:factur-x.eu:1p0:extended"),
    "EXTENDED"
  );
});

test("rejects Factur-X XML missing seller SIREN (BT-30)", () => {
  const missingSirenXml = VALID_EN16931_XML.replace(
    /<ram:SpecifiedLegalOrganization>\s*<ram:ID schemeID="0002">732829320<\/ram:ID>\s*<\/ram:SpecifiedLegalOrganization>/,
    ""
  );
  const result = validateFacturXXml(missingSirenXml);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((e) => e.code === "MISSING_BT_30"));
  assert.equal(result.frenchReadiness.hasSellerSiren, false);
});

test("rejects Factur-X XML with HT + TVA != TTC math mismatch", () => {
  const badMathXml = VALID_EN16931_XML.replace(
    "<ram:GrandTotalAmount>1200.00</ram:GrandTotalAmount>",
    "<ram:GrandTotalAmount>1250.00</ram:GrandTotalAmount>"
  );
  const result = validateFacturXXml(badMathXml);
  assert.equal(result.valid, false);
  assert.equal(result.totals.mathCheckPassed, false);
  assert.ok(result.errors.some((e) => e.code === "ARITHMETIC_MISMATCH_HT_TVA_TTC"));
});

test("rejects malformed XML cleanly", () => {
  const brokenXml = "<rsm:CrossIndustryInvoice><rsm:ExchangedDocument></rsm:CrossIndustryInvoice>";
  const result = validateFacturXXml(brokenXml);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((e) => e.code === "MALFORMED_XML"));
});

test("extracts and validates raw embedded Factur-X XML from PDF buffer", () => {
  const pdf = buildSyntheticPdf({ xml: VALID_EN16931_XML, compress: false });
  const result = extractFacturXFromPdf({ base64: pdf.toString("base64") });
  assert.equal(result.found, true);
  assert.equal(result.embeddedFilename, "factur-x.xml");
  assert.equal(result.streamEncoding, "raw");
  assert.equal(result.validation?.valid, true);
  assert.equal(result.validation?.profile, "EN 16931");
});

test("extracts and validates FlateDecode compressed Factur-X XML from PDF ignoring XMP metadata", () => {
  const pdf = buildSyntheticPdf({
    xml: VALID_EN16931_XML,
    compress: true,
    includeXmp: true
  });
  const dataUrl = `data:application/pdf;base64,${pdf.toString("base64")}`;
  const result = extractFacturXFromPdf({ base64: dataUrl });
  assert.equal(result.found, true);
  assert.equal(result.embeddedFilename, "factur-x.xml");
  assert.equal(result.streamEncoding, "FlateDecode");
  assert.equal(result.validation?.valid, true);
  assert.equal(result.validation?.fields.invoiceNumber, "FA-2026-0042");
});

test("reports found=false when PDF has no embedded Factur-X XML", () => {
  const pdf = buildSyntheticPdf({ includeXmp: true });
  const result = extractFacturXFromPdf({ base64: pdf.toString("base64") });
  assert.equal(result.found, false);
  assert.equal(result.validation, null);
  assert.ok(result.errors.length > 0);
});

test("explains Factur-X profiles and French 2026-2027 readiness", () => {
  const all = explainFacturXProfile();
  assert.equal(all.profiles.length, 5);
  assert.equal(all.onlineTool.url, "https://checkfacturx.app");

  const focused = explainFacturXProfile("EN 16931", "fr");
  assert.equal(focused.profiles.length, 1);
  assert.equal(focused.profiles[0].id, "EN 16931");
  assert.ok(focused.summary.includes("checkfacturx.app"));
});

test("CLI validates XML and FlateDecode PDF files with proper exit codes", () => {
  const dir = mkdtempSync(join(tmpdir(), "facturx-cli-test-"));
  try {
    const validXmlPath = join(dir, "valid.xml");
    const invalidXmlPath = join(dir, "invalid.xml");
    const validPdfPath = join(dir, "invoice.pdf");

    writeFileSync(validXmlPath, VALID_EN16931_XML, "utf8");
    writeFileSync(
      invalidXmlPath,
      VALID_EN16931_XML.replace("732829320", ""),
      "utf8"
    );
    writeFileSync(
      validPdfPath,
      buildSyntheticPdf({ xml: VALID_EN16931_XML, compress: true })
    );

    const cliEntry = join(process.cwd(), "dist", "src", "cli.js");

    const xmlStdout = execFileSync(process.execPath, [cliEntry, validXmlPath, "--json"], {
      encoding: "utf8"
    });
    const xmlJson = JSON.parse(xmlStdout) as { valid: boolean; profile: string };
    assert.equal(xmlJson.valid, true);
    assert.equal(xmlJson.profile, "EN 16931");

    const pdfStdout = execFileSync(process.execPath, [cliEntry, validPdfPath, "--json"], {
      encoding: "utf8"
    });
    const pdfJson = JSON.parse(pdfStdout) as {
      found: boolean;
      validation: { valid: boolean };
    };
    assert.equal(pdfJson.found, true);
    assert.equal(pdfJson.validation.valid, true);

    let failedExit = false;
    try {
      execFileSync(process.execPath, [cliEntry, invalidXmlPath, "--json"], {
        encoding: "utf8"
      });
    } catch (err) {
      failedExit = true;
      const execErr = err as { status?: number };
      assert.equal(execErr.status, 1);
    }
    assert.equal(failedExit, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("instantiates McpServer cleanly", () => {
  const server = createFacturXMcpServer();
  assert.ok(server);
});
