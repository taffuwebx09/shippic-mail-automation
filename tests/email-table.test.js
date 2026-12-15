import test from "node:test";
import assert from "node:assert/strict";
import {
  SHIPMENT_COLUMNS,
  SHIPMENT_TABLE_PLACEHOLDER,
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
