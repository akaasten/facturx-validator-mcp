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
      <ram:ApplicableTradeTax><ram:CalculatedAmount>200.00</ram:CalculatedAmount><ram:TypeCode>VAT</ram:TypeCode><ram:BasisAmount>1000.00</ram:BasisAmount><ram:CategoryCode>S</ram:CategoryCode><ram:RateApplicablePercent>20</ram:RateApplicablePercent></ram:ApplicableTradeTax>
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
  filename?: string;
  compress?: boolean;
  includeXmp?: boolean;
  xmp?: string;
}): Buffer {
  const chunks: Buffer[] = [];
  chunks.push(Buffer.from("%PDF-1.7\n", "latin1"));

  if (opts.includeXmp !== false) {
    const xmp = opts.xmp ?? `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:fx="urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#"><fx:DocumentType>INVOICE</fx:DocumentType></rdf:Description></rdf:RDF></x:xmpmeta>`;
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
        `3 0 obj\n<< /Type /Filespec /F (${opts.filename ?? "factur-x.xml"}) /UF (${opts.filename ?? "factur-x.xml"}) /EF << /F 4 0 R >> >>\nendobj\n`,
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

  const metadata = opts.includeXmp !== false ? " /Metadata 2 0 R" : "";
  chunks.push(Buffer.from(`1 0 obj\n<< /Type /Catalog${metadata} /AF [3 0 R] >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`, "latin1"));
  return Buffer.concat(chunks);
}

test("validates a compliant EN 16931 Factur-X XML", async () => {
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

test("detects all five Factur-X profiles accurately", async () => {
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

test("accepts a seller identified by VAT number only, with a SIREN warning (BR-CO-26)", async () => {
  const missingSirenXml = VALID_EN16931_XML.replace(
    /<ram:SpecifiedLegalOrganization>\s*<ram:ID schemeID="0002">732829320<\/ram:ID>\s*<\/ram:SpecifiedLegalOrganization>/,
    ""
  );
  const result = validateFacturXXml(missingSirenXml);
  assert.equal(result.valid, true);
  assert.ok(result.warnings.some((w) => w.code === "MISSING_SELLER_SIREN"));
  assert.equal(result.frenchReadiness.hasSellerSiren, false);
});

test("rejects Factur-X XML with HT + TVA != TTC math mismatch", async () => {
  const badMathXml = VALID_EN16931_XML.replace(
    "<ram:GrandTotalAmount>1200.00</ram:GrandTotalAmount>",
    "<ram:GrandTotalAmount>1250.00</ram:GrandTotalAmount>"
  );
  const result = validateFacturXXml(badMathXml);
  assert.equal(result.valid, false);
  assert.equal(result.totals.mathCheckPassed, false);
  assert.ok(result.errors.some((e) => e.code === "ARITHMETIC_MISMATCH_HT_TVA_TTC"));
});

test("rejects malformed XML cleanly", async () => {
  const brokenXml = "<rsm:CrossIndustryInvoice><rsm:ExchangedDocument></rsm:CrossIndustryInvoice>";
  const result = validateFacturXXml(brokenXml);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((e) => e.code === "MALFORMED_XML"));
});

test("extracts and validates raw embedded Factur-X XML from PDF buffer", async () => {
  const pdf = buildSyntheticPdf({ xml: VALID_EN16931_XML, compress: false });
  const result = await extractFacturXFromPdf({ base64: pdf.toString("base64") });
  assert.equal(result.found, true);
  assert.equal(result.embeddedFilename, "factur-x.xml");
  assert.equal(result.streamEncoding, "raw");
  assert.equal(result.validation?.valid, true);
  assert.equal(result.validation?.profile, "EN 16931");
});

test("extracts and validates FlateDecode compressed Factur-X XML from PDF ignoring XMP metadata", async () => {
  const pdf = buildSyntheticPdf({
    xml: VALID_EN16931_XML,
    compress: true,
    includeXmp: true
  });
  const dataUrl = `data:application/pdf;base64,${pdf.toString("base64")}`;
  const result = await extractFacturXFromPdf({ base64: dataUrl });
  assert.equal(result.found, true);
  assert.equal(result.embeddedFilename, "factur-x.xml");
  assert.equal(result.streamEncoding, "FlateDecode");
  assert.equal(result.validation?.valid, true);
  assert.equal(result.validation?.fields.invoiceNumber, "FA-2026-0042");
});

test("reports found=false when PDF has no embedded Factur-X XML", async () => {
  const pdf = buildSyntheticPdf({ includeXmp: true });
  const result = await extractFacturXFromPdf({ base64: pdf.toString("base64") });
  assert.equal(result.found, false);
  assert.equal(result.validation, null);
  assert.ok(result.errors.length > 0);
});

test("explains Factur-X profiles and French 2026-2027 readiness", async () => {
  const all = explainFacturXProfile();
  assert.equal(all.profiles.length, 5);
  assert.equal(all.onlineTool.url, "https://checkfacturx.app");

  const focused = explainFacturXProfile("EN 16931", "fr");
  assert.equal(focused.profiles.length, 1);
  assert.equal(focused.profiles[0].id, "EN 16931");
  assert.ok(focused.summary.includes("checkfacturx.app"));
});

test("CLI validates XML and FlateDecode PDF files with proper exit codes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "facturx-cli-test-"));
  try {
    const validXmlPath = join(dir, "valid.xml");
    const invalidXmlPath = join(dir, "invalid.xml");
    const validPdfPath = join(dir, "invoice.pdf");

    writeFileSync(validXmlPath, VALID_EN16931_XML, "utf8");
    writeFileSync(
      invalidXmlPath,
      VALID_EN16931_XML.replace("FA-2026-0042", ""),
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

test("instantiates McpServer cleanly", async () => {
  const server = createFacturXMcpServer();
  assert.ok(server);
});

const codes = (xml: string): string[] => validateFacturXXml(xml).errors.map((e) => e.code);

test("rejects a seller without any identifier (BR-CO-26)", async () => {
  const xml = VALID_EN16931_XML.replace(/<ram:SpecifiedLegalOrganization>\s*<ram:ID schemeID="0002">732829320[\s\S]*?<\/ram:SpecifiedTaxRegistration>/, "");
  assert.deepEqual(codes(xml), ["MISSING_SELLER_ID"]);
});

test("compares totals to the cent (BR-CO-15)", async () => {
  assert.deepEqual(codes(VALID_EN16931_XML.replace(/1200\.00/g, "1200.01")), ["ARITHMETIC_MISMATCH_HT_TVA_TTC"]);
});

test("checks line sum and VAT breakdown (BR-CO-10, 14, 17, BR-E-10)", async () => {
  const tax = (amount: string, category = "S", rate = "20") =>
    VALID_EN16931_XML.replace(
      /<ram:ApplicableTradeTax>.*<\/ram:ApplicableTradeTax>/,
      `<ram:ApplicableTradeTax><ram:CalculatedAmount>${amount}</ram:CalculatedAmount><ram:TypeCode>VAT</ram:TypeCode><ram:BasisAmount>1000.00</ram:BasisAmount><ram:CategoryCode>${category}</ram:CategoryCode><ram:RateApplicablePercent>${rate}</ram:RateApplicablePercent></ram:ApplicableTradeTax>`
    );
  assert.deepEqual(codes(tax("200.00")), []);
  assert.deepEqual(codes(tax("202.00")), ["VAT_TOTAL_MISMATCH", "VAT_CATEGORY_MISMATCH"]);
  assert.ok(codes(tax("200.00", "E", "0")).includes("MISSING_EXEMPTION_REASON"));
  assert.deepEqual(
    codes(VALID_EN16931_XML.replace("<ram:LineTotalAmount>1000.00", "<ram:LineTotalAmount>990.00")),
    ["LINE_TOTAL_MISMATCH"]
  );
});

test("only EN 16931 and EXTENDED suit the French reform", async () => {
  for (const profile of ["basic", "basicwl"]) {
    const result = validateFacturXXml(VALID_EN16931_XML.replace("factur-x.eu:1p0:en16931", `factur-x.eu:1p0:${profile}`));
    assert.equal(result.frenchReadiness.profileSufficientForB2B, false);
  }
});

test("rejects a PDF with a wrong attachment name or without Factur-X XMP", async () => {
  const errorsOf = async (pdf: Buffer) =>
    (await extractFacturXFromPdf({ base64: pdf.toString("base64") })).validation?.errors.map((e) => e.code);
  assert.deepEqual(await errorsOf(buildSyntheticPdf({ xml: VALID_EN16931_XML, filename: "facture.xml" })), ["PDF_ATTACHMENT_NAME"]);
  assert.deepEqual(await errorsOf(buildSyntheticPdf({ xml: VALID_EN16931_XML, includeXmp: false })), ["PDF_XMP_FACTURX_MISSING"]);
});

test("resolves the XMP DocumentType namespace where it is written", async () => {
  const facturx = "urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#";
  const errorsOf = async (description: string) =>
    (await extractFacturXFromPdf({
      base64: buildSyntheticPdf({
        xml: VALID_EN16931_XML,
        xmp: `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">${description}</rdf:RDF></x:xmpmeta>`
      }).toString("base64")
    })).validation?.errors.map((e) => e.code);
  const missing = ["PDF_XMP_FACTURX_MISSING"];

  assert.deepEqual(await errorsOf(`<rdf:Description><DocumentType xmlns="${facturx}">INVOICE</DocumentType></rdf:Description>`), []);
  assert.deepEqual(await errorsOf(`<rdf:Description xmlns:fx="${facturx}" fx:DocumentType="INVOICE"/>`), []);
  // The prefix is declared for Factur-X elsewhere, then bound to another namespace where the property is.
  assert.deepEqual(
    await errorsOf(`<rdf:Description xmlns:fx="${facturx}"/><rdf:Description xmlns:fx="urn:other#"><fx:DocumentType>INVOICE</fx:DocumentType></rdf:Description>`),
    missing
  );
  // Outside an rdf:Description, the property is not an XMP property.
  const outside = `<fx:DocumentType xmlns:fx="${facturx}">INVOICE</fx:DocumentType>`;
  assert.deepEqual(await errorsOf(outside), missing);
  // A default namespace does not apply to an attribute without a prefix.
  assert.deepEqual(await errorsOf(`<rdf:Description xmlns="${facturx}" DocumentType="INVOICE"/>`), missing);
  assert.deepEqual(await errorsOf(`<rdf:Description xmlns:fx="${facturx}"><fx:DocumentType>ORDER</fx:DocumentType></rdf:Description>`), missing);
  assert.deepEqual(await errorsOf(`<rdf:Description xmlns:fx="${facturx}"><fx:DocumentType>Invoice</fx:DocumentType></rdf:Description>`), missing);
  for (const value of ["IN<fx:Other>ORDER</fx:Other>VOICE", "IN\0VOICE"]) {
    assert.deepEqual(await errorsOf(`<rdf:Description xmlns:fx="${facturx}"><fx:DocumentType>${value}</fx:DocumentType></rdf:Description>`), missing);
  }
  assert.deepEqual(
    await errorsOf(`<rdf:Description><DocumentType xmlns="urn:factur-x:pdfa:CrossIndustryDocumentOther">INVOICE</DocumentType></rdf:Description>`),
    missing
  );
  for (const uri of ["urn:zugferd:pdfa:CrossIndustryDocument:invoice:2p0#", "urn:ferd:pdfa:CrossIndustryDocument:invoice:1p0#"]) {
    assert.deepEqual(await errorsOf(`<rdf:Description xmlns:zf="${uri}" zf:DocumentType="INVOICE"/>`), []);
  }
});

test("never skips an amount check, and follows the Schematron VAT margins", async () => {
  const wrong = VALID_EN16931_XML.replace("1000.00</ram:TaxBasisTotalAmount>", "1000.000000001</ram:TaxBasisTotalAmount>");
  assert.ok(codes(wrong).includes("UNREADABLE_AMOUNT"));
  assert.deepEqual(codes(VALID_EN16931_XML.replace("1000.00</ram:TaxBasisTotalAmount>", "1000.000000000</ram:TaxBasisTotalAmount>")), []);
  const tax = (amount: string, rate: string) =>
    codes(VALID_EN16931_XML.replace(
      /<ram:ApplicableTradeTax>.*<\/ram:ApplicableTradeTax>/,
      `<ram:ApplicableTradeTax><ram:CalculatedAmount>${amount}</ram:CalculatedAmount><ram:TypeCode>VAT</ram:TypeCode><ram:BasisAmount>1000.00</ram:BasisAmount><ram:CategoryCode>S</ram:CategoryCode><ram:RateApplicablePercent>${rate}</ram:RateApplicablePercent></ram:ApplicableTradeTax>`
    )).includes("VAT_CATEGORY_MISMATCH");
  assert.ok(codes(VALID_EN16931_XML.replace("1000.00</ram:TaxBasisTotalAmount>", "</ram:TaxBasisTotalAmount>")).includes("UNREADABLE_AMOUNT"));
  assert.deepEqual(codes(VALID_EN16931_XML.replace("1000.00</ram:TaxBasisTotalAmount>", "+1000.</ram:TaxBasisTotalAmount>")), []);
  assert.equal(tax("201.00", "20"), false);
  assert.equal(tax("201.01", "20"), true);
  assert.equal(tax("0.75", "0"), true);
});

test("says so in the French notes when the seller SIREN is missing", async () => {
  const xml = VALID_EN16931_XML.replace(/<ram:SpecifiedLegalOrganization>\s*<ram:ID schemeID="0002">732829320[\s\S]*?<\/ram:SpecifiedLegalOrganization>/, "");
  assert.ok(validateFacturXXml(xml).frenchReadiness.notes.some((note) => note.includes("BT-30")));
});

test("reports a required amount that is absent instead of skipping its check", async () => {
  const without = (pattern: RegExp) => codes(VALID_EN16931_XML.replace(pattern, ""));
  const line = /<ram:SpecifiedTradeSettlementLineMonetarySummation>[\s\S]*?<\/ram:SpecifiedTradeSettlementLineMonetarySummation>/;
  assert.deepEqual(without(line), ["MISSING_BT_131"]);
  assert.deepEqual(without(/<ram:LineTotalAmount>1000\.00<\/ram:LineTotalAmount>(?=\s*<ram:TaxBasis)/), ["MISSING_BT_106"]);
  assert.deepEqual(without(/<ram:DuePayableAmount>.*?<\/ram:DuePayableAmount>/), ["MISSING_BT_115"]);
  const noLines = VALID_EN16931_XML
    .replace(/<ram:IncludedSupplyChainTradeLineItem>[\s\S]*?<\/ram:IncludedSupplyChainTradeLineItem>/, "")
    .replace(/<ram:LineTotalAmount>1000\.00<\/ram:LineTotalAmount>/, "");
  assert.deepEqual(codes(noLines), ["MISSING_BT_106"]);
  // A status code does not exempt a line outside EXTENDED.
  const status = VALID_EN16931_XML.replace("</ram:LineID>", "</ram:LineID><ram:LineStatusReasonCode>INFORMATION</ram:LineStatusReasonCode>");
  assert.deepEqual(codes(status.replace(line, "")), ["MISSING_BT_131"]);
  assert.deepEqual(without(/<ram:CalculatedAmount>.*?<\/ram:CalculatedAmount>/), ["MISSING_BT_117"]);
  assert.deepEqual(without(/<ram:BasisAmount>.*?<\/ram:BasisAmount>/), ["MISSING_BT_116"]);
  assert.deepEqual(without(/<ram:ApplicableTradeTax>.*<\/ram:ApplicableTradeTax>/), ["MISSING_BG_23"]);
  // A header entry for another tax is not a VAT breakdown.
  assert.ok(without(/<ram:TypeCode>VAT<\/ram:TypeCode>(?=<ram:BasisAmount>)/).includes("MISSING_BG_23"));
});

test("decodes PDF literal strings before checking the attachment name", async () => {
  const errorsOf = async (filename: string) =>
    (await extractFacturXFromPdf({
      base64: buildSyntheticPdf({ xml: VALID_EN16931_XML, filename }).toString("base64")
    })).validation?.errors.map((e) => e.code);
  assert.deepEqual(await errorsOf("factur\\055x.xml"), []);
  assert.deepEqual(await errorsOf("factur-\\\nx.xml"), []);
  assert.deepEqual(await errorsOf("factur\\055y.xml"), ["PDF_ATTACHMENT_NAME"]);
});

test("keeps the whole stream dictionary when it nests another one", async () => {
  const xmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:fx="urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#" fx:DocumentType="INVOICE"/></rdf:RDF></x:xmpmeta>`;
  const data = deflateSync(Buffer.from(xmp));
  const pdf = Buffer.concat([
    buildSyntheticPdf({ xml: VALID_EN16931_XML, includeXmp: false }),
    Buffer.from(`9 0 obj\n<< /Type /Metadata /Subtype /XML /Filter /FlateDecode /DecodeParms << /Predictor 1 >> /Length ${data.length} >>\nstream\n`, "latin1"),
    data,
    Buffer.from("\nendstream\nendobj\n7 0 obj\n<< /Type /Catalog /AF [3 0 R] /Metadata 9 0 R >>\nendobj\ntrailer\n<< /Root 7 0 R >>\n")
  ]);
  assert.deepEqual((await extractFacturXFromPdf({ base64: pdf.toString("base64") })).validation?.errors, []);
});

test("exempts only group and information lines of EXTENDED from BT-131", async () => {
  const line = /<ram:IncludedSupplyChainTradeLineItem>[\s\S]*?<\/ram:IncludedSupplyChainTradeLineItem>/;
  const extended = VALID_EN16931_XML.replace("#compliant#urn:factur-x.eu:1p0:en16931", "#conformant#urn:factur-x.eu:1p0:extended");
  const bare = extended.match(line)![0].replace(/<ram:SpecifiedLineTradeSettlement>[\s\S]*?<\/ram:SpecifiedLineTradeSettlement>/, "");
  const withStatus = (status: string) => bare.replace("</ram:LineID>", `</ram:LineID><ram:LineStatusReasonCode>${status}</ram:LineStatusReasonCode>`);
  const add = (extra: string) => codes(extended.replace(line, (first) => first + extra));
  assert.deepEqual(add(withStatus("INFORMATION")), []);
  assert.deepEqual(add(withStatus("INFORMATION") + bare), ["MISSING_BT_131"]);
  assert.deepEqual(add(withStatus("DETAIL")), ["MISSING_BT_131"]);
});

test("reads attachment names from PDF objects only, not from stream contents", async () => {
  const xml = VALID_EN16931_XML.replace("</rsm:CrossIndustryInvoice>", "<!-- /F (factur-x.xml) --></rsm:CrossIndustryInvoice>");
  const result = await extractFacturXFromPdf({ base64: buildSyntheticPdf({ xml, filename: "wrong.xml" }).toString("base64") });
  assert.deepEqual(result.validation?.errors.map((e) => e.code), ["PDF_ATTACHMENT_NAME"]);
});

test("takes the XMP the current catalog points to", async () => {
  const errorsOf = async (catalog: string) =>
    (await extractFacturXFromPdf({
      base64: Buffer.concat([
        buildSyntheticPdf({ xml: VALID_EN16931_XML }),
        Buffer.from(`${catalog}trailer\n<< /Root 7 0 R >>\n`, "latin1")
      ]).toString("base64")
    })).validation?.errors.map((e) => e.code);
  const catalog = (entry: string) => `7 0 obj\n<< /Names << >> ${entry} /Type /Catalog /AF [3 0 R] >>\nendobj\n`;
  assert.deepEqual(await errorsOf(catalog("/Metadata 2 0 R")), []);
  assert.deepEqual(await errorsOf(catalog("")), ["PDF_XMP_FACTURX_MISSING"]);
  assert.deepEqual(await errorsOf(catalog("/Metadata 2 0 R") + catalog("/Metadata 8 0 R")), ["PDF_XMP_FACTURX_MISSING"]);
});

test("keeps BR-CO-16 exact in EXTENDED and counts third party amounts", async () => {
  const extended = VALID_EN16931_XML.replace("#compliant#urn:factur-x.eu:1p0:en16931", "#conformant#urn:factur-x.eu:1p0:extended");
  const due = (amount: string) => extended.replace("1200.00</ram:DuePayableAmount>", `${amount}</ram:DuePayableAmount>`);
  assert.deepEqual(codes(due("1199.99")), ["ARITHMETIC_MISMATCH_DUE_PAYABLE"]);
  const collected = due("1210.00").replace(
    "<ram:SpecifiedTradeSettlementHeaderMonetarySummation>",
    "<ram:SpecifiedFinancialAdjustment><ram:ActualAmount>10.00</ram:ActualAmount></ram:SpecifiedFinancialAdjustment><ram:SpecifiedTradeSettlementHeaderMonetarySummation>"
  );
  assert.deepEqual(codes(collected), []);
});

test("reads only the catalog's own metadata, however long the stream dictionary is", async () => {
  const xmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:fx="urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#" fx:DocumentType="INVOICE"/></rdf:RDF></x:xmpmeta>`;
  const pdf = Buffer.concat([
    buildSyntheticPdf({ xml: VALID_EN16931_XML, includeXmp: false }),
    Buffer.from(`9 0 obj\n<< /Type /Metadata /Subtype /XML${" ".repeat(2000)}/Length ${xmp.length} >>\nstream\n${xmp}\nendstream\nendobj\n`),
    Buffer.from("7 0 obj\n<< /ViewerPreferences << /Metadata 2 0 R >> /Type /Catalog /AF [3 0 R] /Metadata 9 0 R >>\nendobj\ntrailer\n<< /Root 7 0 R >>\n")
  ]);
  assert.deepEqual((await extractFacturXFromPdf({ base64: pdf.toString("base64") })).validation?.errors, []);
});

test("rejects a line total that no line supports", async () => {
  const xml = VALID_EN16931_XML.replace(/<ram:IncludedSupplyChainTradeLineItem>[\s\S]*?<\/ram:IncludedSupplyChainTradeLineItem>/, "");
  assert.deepEqual(codes(xml), ["LINE_TOTAL_MISMATCH"]);
});

test("ignores attachment names written in PDF comments or strings", async () => {
  const pdf = Buffer.concat([
    buildSyntheticPdf({ xml: VALID_EN16931_XML, filename: "wrong.xml" }),
    Buffer.from("% /F (factur-x.xml)\n8 0 obj\n<< /Title (see /F \\(factur-x.xml\\) and /UF (factur-x.xml)) >>\nendobj\n", "latin1")
  ]);
  const result = await extractFacturXFromPdf({ base64: pdf.toString("base64") });
  assert.deepEqual(result.validation?.errors.map((e) => e.code), ["PDF_ATTACHMENT_NAME"]);
});

test("inflates metadata behind a long stream dictionary", async () => {
  const xmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:fx="urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#" fx:DocumentType="INVOICE"/></rdf:RDF></x:xmpmeta>`;
  const data = deflateSync(Buffer.from(xmp));
  const pdf = Buffer.concat([
    buildSyntheticPdf({ xml: VALID_EN16931_XML, includeXmp: false }),
    Buffer.from(`9 0 obj\n<< /Type /Metadata /Filter /FlateDecode${" ".repeat(2000)}/Length ${data.length} >>\nstream\n`),
    data,
    Buffer.from("\nendstream\nendobj\n7 0 obj\n<< /Type /Catalog /AF [3 0 R] /Metadata 9 0 R >>\nendobj\ntrailer\n<< /Root 7 0 R >>\n")
  ]);
  assert.deepEqual((await extractFacturXFromPdf({ base64: pdf.toString("base64") })).validation?.errors, []);
});

test("follows the trailer root, also into an object stream, and decodes escaped names", async () => {
  const errorsOf = async (extra: Buffer[], filename = "factur-x.xml") =>
    (await extractFacturXFromPdf({
      base64: Buffer.concat([buildSyntheticPdf({ xml: VALID_EN16931_XML, filename }), ...extra]).toString("base64")
    })).validation?.errors.map((e) => e.code);
  const orphan = Buffer.from("9 0 obj\n<< /Type /Catalog >>\nendobj\n");
  const trailer = Buffer.from("trailer\n<< /Root 7 0 R >>\n");
  const plain = Buffer.from("7 0 obj\n<< /Type /Catalog /AF [3 0 R] /Metad#61ta 2 0 R >>\nendobj\n");
  assert.deepEqual(await errorsOf([plain, orphan, trailer]), []);
  const body = "<< /Type /Catalog /AF [3 0 R] /Metadata 2 0 R >>";
  const data = deflateSync(Buffer.from(`7 0 ${body}`));
  const packed = Buffer.concat([
    Buffer.from(`10 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length ${data.length} >>\nstream\n`),
    data,
    Buffer.from("\nendstream\nendobj\n")
  ]);
  assert.deepEqual(await errorsOf([packed, orphan, trailer]), []);
  const escaped = Buffer.from("8 0 obj\n<< /Type /Filespec /#46 (factur-x.xml) /EF << /F 4 0 R >> >>\nendobj\n");
  const listing = Buffer.from("7 0 obj\n<< /Type /Catalog /AF [3 0 R 8 0 R] /Metadata 2 0 R >>\nendobj\n");
  assert.deepEqual(await errorsOf([escaped, listing, trailer], "wrong.xml"), []);
});

test("parses a long run of decimal zeros quickly", async () => {
  const xml = VALID_EN16931_XML.replace("1000.00</ram:TaxBasisTotalAmount>", `0.${"0".repeat(200000)}1</ram:TaxBasisTotalAmount>`);
  const started = Date.now();
  assert.ok(codes(xml).includes("UNREADABLE_AMOUNT"));
  assert.ok(Date.now() - started < 2000);
});

test("does not take an external file reference for an attachment name", async () => {
  for (const entry of ["", " /EF << >>", " /EF << /F 99 0 R >>"]) {
    const pdf = Buffer.concat([
      buildSyntheticPdf({ xml: VALID_EN16931_XML, filename: "facture.xml" }),
      Buffer.from(`9 0 obj\n<< /Type /Filespec /F (factur-x.xml)${entry} >>\nendobj\n7 0 obj\n<< /Type /Catalog /AF [3 0 R 9 0 R] /Metadata 2 0 R >>\nendobj\ntrailer\n<< /Root 7 0 R >>\n`)
    ]);
    const result = await extractFacturXFromPdf({ base64: pdf.toString("base64") });
    assert.deepEqual(result.validation?.errors.map((e) => e.code), ["PDF_ATTACHMENT_NAME"]);
  }
});

test("ignores a file specification the current catalog no longer lists", async () => {
  const pdf = Buffer.concat([
    buildSyntheticPdf({ xml: VALID_EN16931_XML, filename: "facture.xml" }),
    Buffer.from("9 0 obj\n<< /Type /Filespec /F (factur-x.xml) /EF << /F 4 0 R >> >>\nendobj\n")
  ]);
  const result = await extractFacturXFromPdf({ base64: pdf.toString("base64") });
  assert.deepEqual(result.validation?.errors.map((e) => e.code), ["PDF_ATTACHMENT_NAME"]);
});

test("takes /UF over /F, and BT-110 in the invoice currency only", async () => {
  const pdf = Buffer.concat([
    buildSyntheticPdf({ xml: VALID_EN16931_XML, filename: "facture.xml" }),
    Buffer.from("3 0 obj\n<< /Type /Filespec /F (factur-x.xml) /UF (facture.xml) /EF << /F 4 0 R >> >>\nendobj\n")
  ]);
  const result = await extractFacturXFromPdf({ base64: pdf.toString("base64") });
  assert.deepEqual(result.validation?.errors.map((e) => e.code), ["PDF_ATTACHMENT_NAME"]);
  const foreign = validateFacturXXml(VALID_EN16931_XML.replace('currencyID="EUR"', 'currencyID="USD"'));
  assert.deepEqual(foreign.errors.map((e) => e.code), ["MISSING_OR_INVALID_BT_110"]);
});

test("requires the VAT rate and takes XMP properties of the document only", async () => {
  const noRate = VALID_EN16931_XML.replace(/<ram:RateApplicablePercent>20<\/ram:RateApplicablePercent>(?=<\/ram:ApplicableTradeTax>\s*<ram:SpecifiedTradeSettlementHeaderMonetarySummation>)/, "");
  assert.ok(validateFacturXXml(noRate).errors.some((e) => e.code === "MISSING_BT_119"));
  const facturx = "urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#";
  const errorsOf = async (descriptions: string) =>
    (await extractFacturXFromPdf({
      base64: buildSyntheticPdf({
        xml: VALID_EN16931_XML,
        xmp: `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:fx="${facturx}">${descriptions}</rdf:RDF>`
      }).toString("base64")
    })).validation?.errors.map((e) => e.code);
  const invoice = (about: string) => `<rdf:Description rdf:about="${about}" fx:DocumentType="INVOICE"/>`;
  assert.deepEqual(await errorsOf(invoice("uuid:1")), []);
  assert.deepEqual(await errorsOf(`<rdf:Description rdf:about=""/>${invoice("urn:other")}`), ["PDF_XMP_FACTURX_MISSING"]);
  const masked = `<rdf:Description rdf:about=""/><rdf:Description xmlns:o="urn:o" o:about="" rdf:about="urn:other" fx:DocumentType="INVOICE"/>`;
  assert.deepEqual(await errorsOf(masked), ["PDF_XMP_FACTURX_MISSING"]);
  const blank = `<rdf:Description rdf:about=""/><rdf:Description rdf:nodeID="other" fx:DocumentType="INVOICE"/>`;
  assert.deepEqual(await errorsOf(blank), ["PDF_XMP_FACTURX_MISSING"]);
  const upper = buildSyntheticPdf({ xml: VALID_EN16931_XML, filename: "Factur-X.xml" });
  const result = await extractFacturXFromPdf({ base64: upper.toString("base64") });
  assert.deepEqual(result.validation?.errors.map((e) => e.code), ["PDF_ATTACHMENT_NAME"]);
});

test("rounds computed totals to the cent and keeps attachment names when XMP cannot be decoded", async () => {
  const fraction = VALID_EN16931_XML.replace(/(<ram:SpecifiedTradeSettlementLineMonetarySummation>\s*<ram:LineTotalAmount>)1000\.00/, "$11000.004");
  assert.notEqual(fraction, VALID_EN16931_XML);
  assert.deepEqual(validateFacturXXml(fraction).errors, []);
  const pdf = Buffer.concat([
    buildSyntheticPdf({ xml: VALID_EN16931_XML, includeXmp: false }),
    Buffer.from("9 0 obj\n<< /Type /Metadata /Filter /Unknown /Length 1 >>\nstream\nx\nendstream\nendobj\n"),
    Buffer.from("7 0 obj\n<< /Type /Catalog /AF [3 0 R] /Metadata 9 0 R >>\nendobj\ntrailer\n<< /Root 7 0 R >>\n")
  ]);
  const result = await extractFacturXFromPdf({ base64: pdf.toString("base64") });
  assert.equal(result.embeddedFilename, "factur-x.xml");
  assert.deepEqual(result.validation?.errors.map((e) => e.code), ["PDF_XMP_FACTURX_MISSING"]);
});
