import test from "node:test";
import assert from "node:assert/strict";
import {
  SHIPMENT_COLUMNS,
  SHIPMENT_COLUMN_WIDTHS,
  SHIPMENT_TABLE_WIDTH_PX,
  SHIPMENT_TABLE_PLACEHOLDER,
  SHIPMENT_IMAGES_PLACEHOLDER,
  buildShipmentImagesHtml,
  buildShipmentTableHtml,
  buildShipmentTablePlainText,
  detectShipmentColumnMapping,
  renderEmailBodyHtml
} from "../src/emailTable.js";

test("detects all ten shipment columns from the WPS header labels", () => {
  const headers = ["Waybill","Client","Amount","Status Type","Remarks","Shipment Condition","Weight captured at RPC","FM Time","Security Remark","Lost Location"];
  const mapping = detectShipmentColumnMapping(headers);
  assert.deepEqual(Object.values(mapping), [0,1,2,3,4,5,6,7,8,9]);
});

test("builds the WPS-style HTML table with ten ordered headers and row values", () => {
  const mapping = Object.fromEntries(SHIPMENT_COLUMNS.map((column, index) => [column.key, index]));
  const values = ["14931319597062","AMAZONCRETURNS","1140.95","Picked Up","Reject but package intact","INTACT","1.174","10:30","Security checked","Surat DC"];
  const html = buildShipmentTableHtml([values], mapping);
  const positions = SHIPMENT_COLUMNS.map((column) => html.indexOf(">" + column.label + "</th>"));
  assert.ok(positions.every((position) => position >= 0));
  assert.deepEqual(positions, [...positions].sort((a,b) => a-b));
  for (const value of values) assert.ok(html.includes(">" + value + "</td>"));
  assert.match(html, /background-color:#c6d9f1/);
  assert.match(html, /background-color:#e7e7e7/);
  assert.match(html, /border:1px solid #111111/);
});

test("escapes cell contents and leaves unmapped columns blank", () => {
  const mapping = detectShipmentColumnMapping(["Waybill","Client"]);
  const html = buildShipmentTableHtml([["123456789012","<script>alert(1)</script>"]], mapping);
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.equal(html.includes("<script>alert(1)</script>"), false);
  assert.equal((html.match(/<td /g) || []).length, 10);
});

test("renders the shipment table where the body placeholder appears", () => {
  const table = "<table><tbody><tr><td>shipment</td></tr></tbody></table>";
  const rendered = renderEmailBodyHtml("Dear Team,<br>{{SHIPMENT_TABLE}}<br>Regards", table, true);
  assert.ok(rendered.indexOf("Dear Team") < rendered.indexOf("<table>"));
  assert.ok(rendered.indexOf("<table>") < rendered.indexOf("Regards"));
  assert.equal(rendered.split("<table>").length - 1, 1);
});

test("appends the shipment table when the placeholder has not been inserted", () => {
  const rendered = renderEmailBodyHtml("Dear Team,\nPlease check.", "<table>data</table>", false);
  assert.ok(rendered.includes("Dear Team,<br>Please check.<br><br><table>data</table>"));
});

test("exposes the configured placeholder token", () => {
  assert.equal(SHIPMENT_TABLE_PLACEHOLDER, "{{SHIPMENT_TABLE}}");
});

test("exports tab-separated text that can be pasted into a spreadsheet", () => {
  const mapping = detectShipmentColumnMapping(["Waybill","Client"]);
  const text = buildShipmentTablePlainText([["123456789012","Client A"]], mapping);
  assert.ok(text.startsWith("Waybill\tClient\tAmount"));
  assert.ok(text.includes("123456789012\tClient A\t"));
});


test("creates FYI image blocks under each Waybill and limits each to two images", () => {
  const results = [{
    waybill: "12345678901234",
    status: "Found",
    photos: [
      "data:image/jpeg;base64,AAAA",
      "data:image/png;base64,BBBB",
      "data:image/jpeg;base64,CCCC"
    ]
  }];
  const html = buildShipmentImagesHtml(results);
  assert.ok(html.indexOf("12345678901234") < html.indexOf("<img"));
  assert.equal((html.match(/<img /g) || []).length, 2);
  assert.ok(html.includes("width:355px"));
});

test("ignores unsuccessful image lookups when building the FYI section", () => {
  assert.equal(buildShipmentImagesHtml([{ waybill: "12345678901234", status: "Not found", photos: [] }]), "");
});

test("replaces both shipment table and shipment image placeholders in order", () => {
  const body = "Hi CS Team,\n{{SHIPMENT_TABLE}}\nFYI,\n{{SHIPMENT_IMAGES}}\nRegards";
  const table = "<table>rows</table>";
  const images = "<p>12345678901234</p><img src='data:image/jpeg;base64,AAAA'>";
  const rendered = renderEmailBodyHtml(body, table, false, images);
  assert.ok(rendered.indexOf("<table>") < rendered.indexOf("FYI,"));
  assert.ok(rendered.indexOf("FYI,") < rendered.indexOf("12345678901234"));
  assert.ok(rendered.indexOf("12345678901234") < rendered.indexOf("<img"));
  assert.ok(rendered.indexOf("<img") < rendered.indexOf("Regards"));
  assert.equal(rendered.includes("{{SHIPMENT_IMAGES}}"), false);
});

test("exposes the shipment images placeholder", () => {
  assert.equal(SHIPMENT_IMAGES_PLACEHOLDER, "{{SHIPMENT_IMAGES}}");
});


test("locks each WPS table column to its own explicit width", () => {
  const mapping = Object.fromEntries(SHIPMENT_COLUMNS.map((column, index) => [column.key, index]));
  const html = buildShipmentTableHtml([["12345678901234","CLIENT","100","Picked Up","A remark","INTACT","1.2","120gm","Security note","Surat DC"]], mapping);
  assert.ok(html.includes('width="' + SHIPMENT_TABLE_WIDTH_PX + '"'));
  assert.ok(html.includes("table-layout:fixed"));
  assert.equal(Object.keys(SHIPMENT_COLUMN_WIDTHS).length, 10);
  assert.equal(Object.values(SHIPMENT_COLUMN_WIDTHS).reduce((sum,width) => sum + width, 0), SHIPMENT_TABLE_WIDTH_PX);
  assert.equal((html.match(/<col width="/g) || []).length, 10);
  assert.match(html, /overflow-wrap:anywhere/);
  assert.match(html, /white-space:nowrap;overflow-wrap:normal/);
});


test("applies user-selected shipment table header background and text colors", () => {
  const mapping = detectShipmentColumnMapping(["Waybill", "Client"]);
  const html = buildShipmentTableHtml([["123456789012", "Client A"]], mapping, {
    background: "#193b63",
    text: "#ffffff"
  });
  assert.match(html, /background-color:#193b63/);
  assert.match(html, /color:#ffffff/);
});

test("appends the default email signature after shipment content and keeps plain text escaped", () => {
  const rendered = renderEmailBodyHtml(
    "Hi Team,\\n{{SHIPMENT_TABLE}}\\n{{SHIPMENT_IMAGES}}",
    "<table>rows</table>",
    false,
    "<img alt='shipment photo'>",
    "Regards,\\nTaffu <Operations>"
  );
  assert.ok(rendered.indexOf("<img") < rendered.indexOf("Regards,"));
  assert.ok(rendered.includes("Taffu &lt;Operations&gt;"));
  assert.equal(rendered.includes("<Operations>"), false);
});

test("appends a pasted rich-text signature with its formatting and logo image", () => {
  const signature = '<p><strong style="color:#d84836">Best Regards,</strong></p>' +
    '<p><em>Ansari Tafajjul</em></p><img src="https://example.com/logo.png" width="300" alt="Company logo">';
  const rendered = renderEmailBodyHtml("Hi Team", "", false, "", signature);
  assert.ok(rendered.includes('<strong style="color:#d84836">Best Regards,</strong>'));
  assert.ok(rendered.includes('<img src="https://example.com/logo.png" width="300" alt="Company logo">'));
});
