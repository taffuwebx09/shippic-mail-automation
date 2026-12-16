import test from "node:test";
import assert from "node:assert/strict";
import { filterRowsByClients, getClientOptions } from "../src/clientFilter.js";

const rows = [
  ["1001", "AMAZONCRETURNS"],
  ["1002", " AJIO SURFACE "],
  ["1003", "amazoncreturns"],
  ["1004", "KARTROCKETSMALL SURFACE"],
  ["1005", ""]
];

test("client options are unique, case-insensitive, sorted, and counted", () => {
  assert.deepEqual(getClientOptions(rows, 1), [
    { key: "ajio surface", name: "AJIO SURFACE", count: 1 },
    { key: "amazoncreturns", name: "AMAZONCRETURNS", count: 2 },
    { key: "kartrocketsmall surface", name: "KARTROCKETSMALL SURFACE", count: 1 }
  ]);
});

test("selecting all clients keeps every row, including rows with a blank client", () => {
  const allKeys = getClientOptions(rows, 1).map((client) => client.key);
  assert.equal(filterRowsByClients(rows, 1, allKeys), rows);
});

test("selecting one or more clients returns only their shipment rows", () => {
  const selected = filterRowsByClients(rows, 1, ["amazoncreturns", "kartrocketsmall surface"]);
  assert.deepEqual(selected.map((row) => row[0]), ["1001", "1003", "1004"]);
});

test("clearing the client selection returns no rows", () => {
  assert.deepEqual(filterRowsByClients(rows, 1, []), []);
});

test("a workbook without a Client column remains unfiltered", () => {
  assert.equal(filterRowsByClients(rows, -1, []), rows);
});
