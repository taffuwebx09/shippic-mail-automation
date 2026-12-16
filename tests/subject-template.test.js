import test from "node:test";
import assert from "node:assert/strict";
import { buildDraftSubject, formatIndiaDate, resolveSubjectClientName } from "../src/subjectTemplate.js";

test("replaces client and date placeholders in the saved subject template", () => {
  const subject = buildDraftSubject(
    "CS Call :: {{CLIENT}} :: Surat_Brpc (Gujarat) :: {{DATE}}",
    "SNAPDEAL SURFACE",
    "05-11-2026"
  );
  assert.equal(subject, "CS Call :: SNAPDEAL SURFACE :: Surat_Brpc (Gujarat) :: 05-11-2026");
});

test("supports date aliases and replaces repeated client placeholders", () => {
  const subject = buildDraftSubject("{{CLIENT}} :: {{CURRENT_DATE}} :: {{CLIENT}}", "AJIO", "15-12-2026");
  assert.equal(subject, "AJIO :: 15-12-2026 :: AJIO");
});

test("uses the selected client name for a single selected client even if it is the only client", () => {
  assert.equal(resolveSubjectClientName(["SNAPDEAL SURFACE"], true), "SNAPDEAL SURFACE");
});

test("labels multiple selected clients clearly and all-client selection explicitly", () => {
  assert.equal(resolveSubjectClientName(["AMAZONCRETURNS", "AJIO SURFACE"], false), "MULTIPLE CLIENTS");
  assert.equal(resolveSubjectClientName(["AMAZONCRETURNS", "AJIO SURFACE"], true), "ALL CLIENTS");
});

test("uses a safe placeholder when no client is selected", () => {
  assert.equal(resolveSubjectClientName([], false), "CLIENT");
});

test("formats the date in DD-MM-YYYY using India time", () => {
  assert.equal(formatIndiaDate(new Date("2026-11-05T18:30:00.000Z")), "06-11-2026");
});
