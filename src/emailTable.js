export const SHIPMENT_TABLE_PLACEHOLDER = "{{SHIPMENT_TABLE}}";
export const SHIPMENT_IMAGES_PLACEHOLDER = "{{SHIPMENT_IMAGES}}";

export const SHIPMENT_COLUMNS = [
  { key: "waybill", label: "Waybill", aliases: ["waybill","waybillno","waybillnumber","awb","awbno","awbnumber","wbn","wbnno","shipmentno","shipmentnumber"] },
  { key: "client", label: "Client", aliases: ["client","clientname","customer","customername"] },
  { key: "amount", label: "Amount", aliases: ["amount","orderamount","shipmentamount","codamount","declaredvalue"] },
  { key: "statusType", label: "Status Type", aliases: ["statustype","status","shipmentstatus"] },
  { key: "remarks", label: "Remarks", aliases: ["remarks","remark","comments","comment"] },
  { key: "shipmentCondition", label: "Shipment Condition", aliases: ["shipmentcondition","condition","packagecondition"] },
  { key: "weightCapturedAtRpc", label: "Weight captured at RPC", aliases: ["weightcapturedatrpc","weightatrpc","rpcweight","capturedweight"] },
  { key: "fmTime", label: "FM Time", aliases: ["fmtime","fmdate","fieldmanagertime","fieldmanagerdate"] },
  { key: "securityRemark", label: "Security Remark", aliases: ["securityremark","securityremarks","securitycomment"] },
  { key: "lostLocation", label: "Lost Location", aliases: ["lostlocation","locationlost","stolenlocation","lostat"] }
];

export function normalizeHeader(value) {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function detectShipmentColumnMapping(headers = []) {
  const normalizedHeaders = headers.map(normalizeHeader);
  return Object.fromEntries(SHIPMENT_COLUMNS.map((column) => {
    const index = normalizedHeaders.findIndex((header) => column.aliases.includes(header));
    return [column.key, index >= 0 ? index : -1];
  }));
}

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function cellValue(row, columnIndex) {
  const index = Number(columnIndex);
  if (!Number.isInteger(index) || index < 0 || !Array.isArray(row)) return "";
  return row[index] == null ? "" : String(row[index]).trim();
}

export const SHIPMENT_TABLE_WIDTH_PX = 1170;

export const SHIPMENT_COLUMN_WIDTHS = {
  waybill: 110,
  client: 150,
  amount: 55,
  statusType: 78,
  remarks: 205,
  shipmentCondition: 110,
  weightCapturedAtRpc: 120,
  fmTime: 70,
  securityRemark: 170,
  lostLocation: 102
};

export function buildShipmentTableHtml(rows = [], mapping = {}, headerColors = {}) {
  const border = "1px solid #111111";
  const headerBackgroundColor = /^#[0-9a-f]{6}$/i.test(String(headerColors.background || ""))
    ? String(headerColors.background)
    : "#c6d9f1";
  const headerTextColor = /^#[0-9a-f]{6}$/i.test(String(headerColors.text || ""))
    ? String(headerColors.text)
    : "#111111";
  const headerStyle = [
    "background-color:" + headerBackgroundColor,"color:" + headerTextColor,"font-family:Arial,Helvetica,sans-serif",
    "font-size:11px","font-weight:700","line-height:1.25","text-align:center","vertical-align:middle",
    "padding:7px 6px","border:" + border,"white-space:normal","word-break:normal",
    "overflow-wrap:anywhere"
  ].join(";");
  const cellStyle = [
    "background-color:#e7e7e7","color:#111111","font-family:Arial,Helvetica,sans-serif",
    "font-size:11px","font-weight:400","line-height:1.3","text-align:center","vertical-align:middle",
    "padding:6px 6px","border:" + border,"white-space:normal","word-break:normal",
    "overflow-wrap:anywhere"
  ].join(";");

  const columnGroup = SHIPMENT_COLUMNS.map((column) => {
    const width = SHIPMENT_COLUMN_WIDTHS[column.key];
    return '<col width="' + width + '" style="width:' + width + 'px;">';
  }).join("");

  const headerCells = SHIPMENT_COLUMNS
    .map((column) => '<th scope="col" style="' + headerStyle + '">' + escapeHtml(column.label) + "</th>")
    .join("");
  const bodyRows = rows.map((row) => {
    const cells = SHIPMENT_COLUMNS.map((column) => {
      const value = cellValue(row, mapping[column.key]);
      const keepTogether = column.key === "waybill" || column.key === "amount";
      const style = keepTogether ? cellStyle + ";white-space:nowrap;overflow-wrap:normal" : cellStyle;
      return '<td style="' + style + '">' + escapeHtml(value) + "</td>";
    }).join("");
    return "<tr>" + cells + "</tr>";
  }).join("");

  return '<table role="table" border="1" cellpadding="0" cellspacing="0" width="' + SHIPMENT_TABLE_WIDTH_PX + '" ' +
    'style="width:' + SHIPMENT_TABLE_WIDTH_PX + 'px;min-width:' + SHIPMENT_TABLE_WIDTH_PX + 'px;' +
    'max-width:' + SHIPMENT_TABLE_WIDTH_PX + 'px;border-collapse:collapse;border-spacing:0;' +
    'table-layout:fixed;border:1px solid #111111;margin:0;font-family:Arial,Helvetica,sans-serif;">' +
    "<colgroup>" + columnGroup + "</colgroup>" +
    "<thead><tr>" + headerCells + "</tr></thead>" +
    "<tbody>" + bodyRows + "</tbody></table>";
}

export function buildShipmentTablePlainText(rows = [], mapping = {}) {
  const headers = SHIPMENT_COLUMNS.map((column) => column.label).join("\t");
  const lines = rows.map((row) =>
    SHIPMENT_COLUMNS.map((column) => cellValue(row, mapping[column.key])).join("\t")
  );
  return [headers, ...lines].join("\n");
}

export function buildShipmentImagesHtml(imageResults = []) {
  const found = imageResults.filter((result) =>
    result?.status === "Found" &&
    Array.isArray(result.photos) &&
    result.photos.some((photo) => typeof photo === "string" && /^data:image\/[a-z0-9.+-]+;base64,/i.test(photo))
  );

  if (!found.length) return "";

  return found.map((result) => {
    const waybill = escapeHtml(result.waybill || "");
    const photos = result.photos
      .filter((photo) => typeof photo === "string" && /^data:image\/[a-z0-9.+-]+;base64,/i.test(photo))
      .slice(0, 2)
      .map((photo, index) =>
        '<img src="' + photo + '" alt="Shipment image ' + (index + 1) + ' for Waybill ' + waybill + '" ' +
        'style="display:block;width:355px;max-width:100%;height:auto;margin:0 0 16px 0;border:0;outline:none;text-decoration:none;">'
      ).join("");

    return '<div style="margin:0 0 18px 0;">' +
      '<p style="margin:0 0 8px 0;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#111111;">' +
      waybill + "</p>" + photos + "</div>";
  }).join("");
}

export function renderEmailBodyHtml(bodyTemplate = "", tableHtml = "", isHtml = false, imagesHtml = "", signature = "") {
  const source = String(bodyTemplate ?? "");
  const tablePattern = /\{\{\s*SHIPMENT_TABLE\s*\}\}/gi;
  const imagePattern = /\{\{\s*SHIPMENT_IMAGES\s*\}\}/gi;
  const hasTablePlaceholder = tablePattern.test(source);
  const hasImagePlaceholder = imagePattern.test(source);
  tablePattern.lastIndex = 0;
  imagePattern.lastIndex = 0;

  let body = isHtml ? source : escapeHtml(source).replace(/\r\n|\r|\n/g, "<br>");

  if (hasTablePlaceholder) {
    body = body.replace(tablePattern, tableHtml);
  } else if (tableHtml) {
    body += (body ? "<br><br>" : "") + tableHtml;
  }

  if (hasImagePlaceholder) {
    body = body.replace(imagePattern, imagesHtml);
  } else if (imagesHtml) {
    body += (body ? "<br><br>" : "") + imagesHtml;
  }

  const signatureText = String(signature ?? "").trim();
  if (signatureText) {
    const signatureHtml = escapeHtml(signatureText).replace(/\r\n|\r|\n/g, "<br>");
    body += (body ? "<br><br>" : "") +
      '<div style="margin-top:14px;color:#46566d;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:1.5;">' +
      signatureHtml + "</div>";
  }

  return '<!doctype html><html><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"></head>' +
    '<body style="margin:0;padding:16px;background:#ffffff;color:#111111;' +
    'font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:1.45;">' +
    body + "</body></html>";
}
