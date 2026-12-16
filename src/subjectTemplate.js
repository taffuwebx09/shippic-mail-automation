export function formatIndiaDate(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "2-digit",
    year: "numeric"
  }).formatToParts(date);
  const day = parts.find((part) => part.type === "day")?.value || "";
  const month = parts.find((part) => part.type === "month")?.value || "";
  const year = parts.find((part) => part.type === "year")?.value || "";
  return [day, month, year].join("-");
}

export function resolveSubjectClientName(selectedClientNames = [], allClientsSelected = false) {
  const names = Array.from(new Set(
    (Array.isArray(selectedClientNames) ? selectedClientNames : [])
      .map((name) => String(name ?? "").trim())
      .filter(Boolean)
  ));
  if (names.length === 1) return names[0];
  if (names.length > 1) return allClientsSelected ? "ALL CLIENTS" : "MULTIPLE CLIENTS";
  return "CLIENT";
}

export function buildDraftSubject(template, clientName = "CLIENT", date = formatIndiaDate()) {
  return String(template || "")
    .replace(/\{\{\s*CLIENT\s*\}\}/gi, String(clientName || "CLIENT"))
    .replace(/\{\{\s*DATE\s*\}\}/gi, String(date))
    .replace(/\{\{\s*CURRENT_DATE\s*\}\}/gi, String(date))
    .replace(/[\r\n]+/g, " ")
    .trim();
}
