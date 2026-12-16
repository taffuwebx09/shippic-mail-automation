export function normalizeClientKey(value) {
  return String(value ?? "").trim().replace(/\s+/g, " ").toLocaleLowerCase();
}

export function getClientOptions(rows, clientIndex) {
  if (!Number.isInteger(clientIndex) || clientIndex < 0) return [];

  const clients = new Map();
  for (const row of rows || []) {
    const name = String(row?.[clientIndex] ?? "").trim().replace(/\s+/g, " ");
    if (!name) continue;

    const key = normalizeClientKey(name);
    const current = clients.get(key);
    if (current) {
      current.count += 1;
    } else {
      clients.set(key, { key, name, count: 1 });
    }
  }

  return Array.from(clients.values()).sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
  );
}

export function filterRowsByClients(rows, clientIndex, selectedClientKeys) {
  if (!Array.isArray(rows)) return [];
  if (!Number.isInteger(clientIndex) || clientIndex < 0) return rows;

  const clients = getClientOptions(rows, clientIndex);
  if (clients.length === 0) return rows;

  const selected = selectedClientKeys instanceof Set
    ? selectedClientKeys
    : new Set(selectedClientKeys || []);

  if (clients.every((client) => selected.has(client.key))) return rows;

  return rows.filter((row) => selected.has(normalizeClientKey(row?.[clientIndex])));
}

export function getValidWaybillsForClients(rows, clientIndex, waybillIndex, selectedClientKeys) {
  if (!Number.isInteger(waybillIndex) || waybillIndex < 0) return [];

  const filteredRows = filterRowsByClients(rows, clientIndex, selectedClientKeys);
  const seen = new Set();
  const waybills = [];

  for (const row of filteredRows) {
    const waybill = String(row?.[waybillIndex] ?? "")
      .trim()
      .replace(/^'+/, "")
      .replace(/\\s+/g, "");

    if (/^\\d{8,25}$/.test(waybill) && !seen.has(waybill)) {
      seen.add(waybill);
      waybills.push(waybill);
    }
  }

  return waybills;
}
