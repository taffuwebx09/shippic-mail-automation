import test from "node:test";
import assert from "node:assert/strict";
import { normalizeSignatureHtml, sanitizeSignatureHtml } from "../src/signatureHtml.js";

test("normalizes existing plain-text signatures and preserves line breaks", () => {
  assert.equal(normalizeSignatureHtml("Regards,\nTaffu <Operations>"), "Regards,<br>Taffu &lt;Operations&gt;");
});

test("keeps pasted signature formatting, links, and safe logo image attributes", () => {
  const signature = '<p><strong style="color:#d84836;font-weight:700">Best Regards,</strong></p>' +
    '<a href="https://example.com"><img src="https://example.com/logo.png" width="300" alt="Company logo"></a>';
  const result = sanitizeSignatureHtml(signature);
  assert.ok(result.includes('<strong style="color:#d84836;font-weight:700">'));
  assert.ok(result.includes('href="https://example.com"'));
  assert.ok(result.includes('src="https://example.com/logo.png"'));
  assert.ok(result.includes('alt="Company logo"'));
});

test("removes executable markup and unsafe attributes from pasted signatures", () => {
  const signature = '<p onclick="alert(1)" style="color:#222;background-image:url(javascript:bad)">Safe</p>' +
    '<script>alert(1)</script><img src="javascript:alert(1)" onerror="alert(1)">' +
    '<a href="javascript:alert(1)">Unsafe link</a>';
  const result = sanitizeSignatureHtml(signature);
  assert.ok(result.includes("<p"));
  assert.ok(result.includes("Safe"));
  assert.equal(result.includes("onclick"), false);
  assert.equal(result.includes("<script"), false);
  assert.equal(result.includes("javascript:"), false);
  assert.equal(result.includes("<img"), false);
});
