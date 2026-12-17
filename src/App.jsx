import { useEffect, useMemo, useRef, useState } from "react";
import * as XLSX from "xlsx";
import {
  buildClientMailStatusStorageKey,
  getClientOptions,
  filterRowsByClients,
  getValidWaybillsForClients,
  mergeSentClientKeys,
  readSentClientKeys
} from "./clientFilter.js";
import { normalizeSignatureHtml } from "./signatureHtml.js";
import { buildDraftSubject, resolveSubjectClientName } from "./subjectTemplate.js";
import {
  SHIPMENT_COLUMNS,
  SHIPMENT_TABLE_PLACEHOLDER,
  SHIPMENT_IMAGES_PLACEHOLDER,
  buildShipmentImagesHtml,
  buildShipmentTableHtml,
  buildShipmentTablePlainText,
  detectShipmentColumnMapping,
  renderEmailBodyHtml
} from "./emailTable.js";
import {
  Package, ShieldCheck, Puzzle, ExternalLink, Sparkles, Mail, FileText,
  Upload, FileSpreadsheet, Save, Play, Square, CheckCircle2, AlertCircle,
  Search, Image as ImageIcon, RefreshCw, X, ChevronDown, Copy, Table,
  Filter, RotateCcw, Eye, Users, Check, Send, PanelTop, Rows3, Settings as SettingsIcon
} from "lucide-react";
import "./lookup.css";

const CHAT_URL = "https://chat.google.com/app/chat/AAAA88R6rOc";
const SUBJECT_KEY = "shippic_subject_format_v1";
const BODY_KEY = "shippic_body_format_v1";
const SIGNATURE_KEY = "mailpilot_default_signature_v1";
const DEFAULT_CC_KEY = "mailpilot_default_cc_v1";
const HEADER_BG_KEY = "mailpilot_table_header_bg_v1";
const HEADER_TEXT_KEY = "mailpilot_table_header_text_v1";
const DEFAULT_HEADER_BG = "#c6d9f1";
const DEFAULT_HEADER_TEXT = "#111111";
const WAYBILL_PATTERN = /^\d{8,25}$/;

function parseCcRecipients(value) {
  const entries = String(value ?? "").split(/[\n,;]+/).map((item) => item.trim()).filter(Boolean);
  const recipients = [];
  const invalid = [];
  for (const entry of entries) {
    const bracketedAddress = entry.match(/<\s*([^<>]+?)\s*>/);
    const email = (bracketedAddress ? bracketedAddress[1] : entry).trim();
    if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)) {
      invalid.push(entry);
    } else if (!recipients.some((existing) => existing.toLowerCase() === email.toLowerCase())) {
      recipients.push(email);
    }
  }
  return { recipients, invalid };
}

function cleanCell(value) {
  return String(value ?? "").trim().replace(/^'+/, "").replace(/\s+/g, "");
}

function detectColumn(headers, patterns) {
  return headers.findIndex((header) => {
    const normalized = String(header).toLowerCase().replace(/[^a-z0-9]/g, "");
    return patterns.includes(normalized);
  });
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + " KB";
  return (bytes / (1024 * 1024)).toFixed(2) + " MB";
}

export default function App() {
  const [subjectTemplate, setSubjectTemplate] = useState(() => window.localStorage.getItem(SUBJECT_KEY) || "");
  const [bodyTemplate, setBodyTemplate] = useState(() => window.localStorage.getItem(BODY_KEY) || "");
  const [configSaved, setConfigSaved] = useState(() => Boolean(
    window.localStorage.getItem(SUBJECT_KEY)?.trim() && window.localStorage.getItem(BODY_KEY)?.trim()
  ));
  const [subjectSaved, setSubjectSaved] = useState(() => Boolean(window.localStorage.getItem(SUBJECT_KEY)?.trim()));
  const [templateNotice, setTemplateNotice] = useState("");
  const [subjectFileName, setSubjectFileName] = useState("");
  const [bodyFileName, setBodyFileName] = useState("");

  const [connected, setConnected] = useState(false);
  const [extensionVersion, setExtensionVersion] = useState("");
  const [notice, setNotice] = useState({ kind: "info", text: "Configure your email formats, upload the client data Excel file, then fetch shipment images from your selected Google Chat group." });

  const [workbook, setWorkbook] = useState(null);
  const [selectedWaybillColumn, setSelectedWaybillColumn] = useState("");
  const [fieldMapping, setFieldMapping] = useState({});
  const [imageResults, setImageResults] = useState([]);
  const [batchRunning, setBatchRunning] = useState(false);
  const [activeWaybill, setActiveWaybill] = useState("");
  const [completedCount, setCompletedCount] = useState(0);
  const [workbookSearch, setWorkbookSearch] = useState("");
  const [selectedClientKeys, setSelectedClientKeys] = useState([]);
  const [sentClientKeys, setSentClientKeys] = useState([]);
  const [previewMode, setPreviewMode] = useState("full");
  const [emailSending, setEmailSending] = useState(false);
  const [sendModalOpen, setSendModalOpen] = useState(false);
  const [sendPayload, setSendPayload] = useState(null);
  const [sendRecipientText, setSendRecipientText] = useState("");
  const [sendSubject, setSendSubject] = useState("");
  const [sendCopyClientName, setSendCopyClientName] = useState("");
  const [sendModalError, setSendModalError] = useState("");
  const [sendModalFeedback, setSendModalFeedback] = useState("");

  const [defaultSignature, setDefaultSignature] = useState(() => window.localStorage.getItem(SIGNATURE_KEY) || "");
  const [defaultCcText, setDefaultCcText] = useState(() => window.localStorage.getItem(DEFAULT_CC_KEY) || "");
  const [headerBackgroundColor, setHeaderBackgroundColor] = useState(() => window.localStorage.getItem(HEADER_BG_KEY) || DEFAULT_HEADER_BG);
  const [headerTextColor, setHeaderTextColor] = useState(() => window.localStorage.getItem(HEADER_TEXT_KEY) || DEFAULT_HEADER_TEXT);
  const [settingsSaved, setSettingsSaved] = useState(true);
  const [settingsNotice, setSettingsNotice] = useState("");
  const [chatSpaces, setChatSpaces] = useState([]);
  const [selectedChatSpaceName, setSelectedChatSpaceName] = useState("");
  const [savedChatSpace, setSavedChatSpace] = useState(null);
  const [chatSpacesLoading, setChatSpacesLoading] = useState(false);
  const [chatSpaceSaving, setChatSpaceSaving] = useState(false);
  const [chatSpaceNotice, setChatSpaceNotice] = useState("");

  const subjectFileRef = useRef(null);
  const bodyFileRef = useRef(null);
  const bodyTextareaRef = useRef(null);
  const signatureEditorRef = useRef(null);
  const signatureEditorInitialized = useRef(false);
  const excelFileRef = useRef(null);
  const queueRef = useRef([]);
  const queueIndexRef = useRef(-1);
  const activeWaybillRef = useRef("");
  const stoppedRef = useRef(false);
  const currentDoneRef = useRef(false);
  const timeoutRef = useRef(null);
  const startQueueItemRef = useRef(null);
  const sendPayloadRef = useRef(null);

  const clientOptions = useMemo(
    () => getClientOptions(workbook?.rows || [], workbook?.clientIndex ?? -1),
    [workbook]
  );
  const selectedClientKeySet = useMemo(() => new Set(selectedClientKeys), [selectedClientKeys]);
  const sentClientKeySet = useMemo(() => new Set(sentClientKeys), [sentClientKeys]);
  const allClientsSelected = clientOptions.length === 0 ||
    clientOptions.every((client) => selectedClientKeySet.has(client.key));
  const clientFilterLabel = clientOptions.length === 0
    ? "Unavailable"
    : allClientsSelected
      ? "All clients"
      : selectedClientKeys.length === 0
        ? "None selected"
        : selectedClientKeys.length + " selected";
  const selectedClientNames = useMemo(
    () => clientOptions.filter((client) => selectedClientKeySet.has(client.key)).map((client) => client.name),
    [clientOptions, selectedClientKeySet]
  );
  const subjectClientName = resolveSubjectClientName(selectedClientNames, allClientsSelected);
  const filteredWorkbookRows = useMemo(
    () => workbook
      ? filterRowsByClients(workbook.rows, workbook.clientIndex, selectedClientKeys)
      : [],
    [workbook, selectedClientKeys]
  );

  const waybillIndex = selectedWaybillColumn === "" ? -1 : Number(selectedWaybillColumn);

  // Derive the image queue from the same current client-filtered workbook rows
  // used by the visible table and email shipment table.
  const validWaybills = useMemo(
    () => workbook
      ? getValidWaybillsForClients(workbook.rows, workbook.clientIndex, waybillIndex, selectedClientKeys)
      : [],
    [workbook, waybillIndex, selectedClientKeys]
  );

  const foundCount = imageResults.filter((item) => item.status === "Found").length;
  const failedCount = imageResults.filter((item) => ["Not found", "Failed", "Timed out"].includes(item.status)).length;

  const shipmentTableHtml = useMemo(
    () => workbook
      ? buildShipmentTableHtml(filteredWorkbookRows, fieldMapping, {
          background: headerBackgroundColor,
          text: headerTextColor
        })
      : "",
    [workbook, filteredWorkbookRows, fieldMapping, headerBackgroundColor, headerTextColor]
  );
  const shipmentTableText = useMemo(
    () => workbook ? buildShipmentTablePlainText(filteredWorkbookRows, fieldMapping) : "",
    [workbook, filteredWorkbookRows, fieldMapping]
  );
  const shipmentImagesHtml = useMemo(
    () => buildShipmentImagesHtml(imageResults),
    [imageResults]
  );
  const foundImageCount = imageResults
    .filter((result) => result.status === "Found")
    .reduce((count, result) => count + (result.photos?.length || 0), 0);
  const emailPreviewDocument = useMemo(() => {
    if (previewMode === "table") return renderEmailBodyHtml(SHIPMENT_TABLE_PLACEHOLDER, shipmentTableHtml, true);
    if (previewMode === "images") return renderEmailBodyHtml(SHIPMENT_IMAGES_PLACEHOLDER, "", true, shipmentImagesHtml);
    const isHtml = /\.(html?|xhtml)$/i.test(bodyFileName) ||
      /<(?:html|body|p|div|br|table|span|strong|b|h[1-6])(?:\s|>|\/)/i.test(bodyTemplate);
    return renderEmailBodyHtml(bodyTemplate, shipmentTableHtml, isHtml, shipmentImagesHtml, defaultSignature);
  }, [previewMode, bodyTemplate, bodyFileName, shipmentTableHtml, shipmentImagesHtml, defaultSignature]);

  const visibleWorkbookRows = useMemo(() => {
    if (!workbook) return [];
    const query = workbookSearch.trim().toLowerCase();
    return filteredWorkbookRows.map((cells, index) => ({ cells, rowNumber: index + 2 }))
      .filter(({ cells }) => !query || cells.some((cell) => String(cell ?? "").toLowerCase().includes(query)))
      .slice(0, 100);
  }, [workbook, filteredWorkbookRows, workbookSearch]);

  const clientCount = clientOptions.length;

  const processingFinished = !batchRunning && imageResults.length > 0 && completedCount >= imageResults.length;
  const progressPercent = imageResults.length ? Math.round((completedCount / imageResults.length) * 100) : 0;
  const sendDisabledReasons = [
    !connected ? "Connect or reload the MailPilot Chrome extension" : "",
    !workbook ? "Upload the client workbook" : "",
    workbook && workbook.clientIndex >= 0 && selectedClientKeys.length === 0 ? "Select at least one client" : "",
    !processingFinished ? "Finish fetching images for all selected-client Waybills" : "",
    foundImageCount === 0 ? "Fetch at least one shipment image" : "",
    !subjectTemplate.trim() ? "Enter a Subject Format" : "",
    !bodyTemplate.trim() ? "Enter an Email Body Format" : ""
  ].filter(Boolean);
  const sendReady = sendDisabledReasons.length === 0 && !emailSending && !sendModalOpen;
  const nextSendRequirement = sendDisabledReasons[0] || "";
  const missingTableColumns = SHIPMENT_COLUMNS.filter((column) =>
    !Number.isInteger(Number(fieldMapping[column.key])) || Number(fieldMapping[column.key]) < 0
  );
  const mappedTableColumns = SHIPMENT_COLUMNS.length - missingTableColumns.length;

  useEffect(() => {
    const startQueueItem = (index) => {
      const queue = queueRef.current;
      if (stoppedRef.current) {
        setBatchRunning(false);
        return;
      }
      if (index >= queue.length) {
        setBatchRunning(false);
        setActiveWaybill("");
        activeWaybillRef.current = "";
        setNotice({ kind: "success", text: "Image processing finished. Review the found photos and failed Waybills below." });
        return;
      }

      queueIndexRef.current = index;
      const waybill = queue[index];
      activeWaybillRef.current = waybill;
      currentDoneRef.current = false;
      setActiveWaybill(waybill);
      setImageResults((previous) => previous.map((item) => item.waybill === waybill ? { ...item, status: "Searching", message: "Searching selected Google Chat group…" } : item));
      setNotice({ kind: "info", text: "Searching the selected photo group for Waybill " + waybill + " (" + (index + 1) + " of " + queue.length + ")." });

      clearTimeout(timeoutRef.current);
      timeoutRef.current = window.setTimeout(() => {
        finishCurrent("Timed out", [], "No response received within 90 seconds.");
      }, 90000);

      window.postMessage({ source: "shippic-web", type: "SEARCH_WAYBILL", waybill }, window.location.origin);
    };

    const finishCurrent = (status, photos, message, durationMs) => {
      if (currentDoneRef.current) return;
      currentDoneRef.current = true;
      clearTimeout(timeoutRef.current);
      const waybill = activeWaybillRef.current;
      if (!waybill) return;

      setImageResults((previous) => previous.map((item) => item.waybill === waybill
        ? { ...item, status, photos: photos || [], message: message || "", durationMs: durationMs || null }
        : item));
      setCompletedCount((count) => count + 1);

      if (status === "Found") {
        setNotice({ kind: "success", text: "Found " + (photos.length === 1 ? "1 image" : photos.length + " images") + " for " + waybill + "." });
      } else {
        setNotice({ kind: "error", text: waybill + ": " + (message || status) });
      }

      if (stoppedRef.current) {
        setBatchRunning(false);
        return;
      }
      startQueueItem(queueIndexRef.current + 1);
    };

    startQueueItemRef.current = startQueueItem;

    const onMessage = (event) => {
      if (event.source !== window || event.origin !== window.location.origin || event.data?.source !== "shippic-extension") return;
      const data = event.data;

      if (data.type === "EXTENSION_READY") {
        setConnected(true);
        setExtensionVersion(data.extensionVersion || "unknown");
        return;
      }
      if (data.type === "CHAT_SPACES_LIST") {
        const spaces = Array.isArray(data.spaces) ? data.spaces : [];
        const saved = data.selectedSpace || null;
        setChatSpaces(spaces);
        setSavedChatSpace(saved);
        setSelectedChatSpaceName(saved?.name || "");
        setChatSpacesLoading(false);
        setChatSpaceNotice(spaces.length
          ? (saved?.name
            ? 'Loaded ' + spaces.length + ' accessible groups. Current selection: ' + (saved.displayName || saved.name) + '.'
            : 'Loaded ' + spaces.length + ' accessible groups. Select the shipment photo group for this center.')
          : "No named Google Chat groups were found for this account.");
        return;
      }
      if (data.type === "CHAT_SPACES_ERROR") {
        setChatSpacesLoading(false);
        setChatSpaceNotice(data.message || "Could not load Google Chat groups.");
        return;
      }
      if (data.type === "CHAT_SPACE_SAVED") {
        const saved = data.space || null;
        setChatSpaceSaving(false);
        setSavedChatSpace(saved);
        setSelectedChatSpaceName(saved?.name || "");
        setChatSpaceNotice('Saved "' + (saved?.displayName || "Google Chat group") + '" for this Chrome profile.');
        return;
      }
      if (data.type === "CHAT_SPACE_SAVE_ERROR") {
        setChatSpaceSaving(false);
        setChatSpaceNotice(data.message || "Could not save the selected Google Chat group.");
        return;
      }
      if (data.type === "SEARCH_STARTED") return;

      if (data.type === "GMAIL_SEND_STARTED") {
        setEmailSending(true);
        setSendModalError("");
        return;
      }
      if (data.type === "GMAIL_EMAIL_SENT") {
        setEmailSending(false);
        setSendModalOpen(false);
        setSendPayload(null);
        setSendRecipientText("");
        setSendModalError("");
        const completedSend = sendPayloadRef.current;
        sendPayloadRef.current = null;
        if (completedSend?.statusStorageKey && completedSend.clientKeys?.length) {
          setSentClientKeys((current) => {
            const next = mergeSentClientKeys(current, completedSend.clientKeys);
            try {
              window.localStorage.setItem(completedSend.statusStorageKey, JSON.stringify(next));
            } catch {}
            return next;
          });
        }
        const recipients = Array.isArray(data.email?.toRecipients) ? data.email.toRecipients : [];
        const ccCount = Array.isArray(data.email?.ccRecipients) ? data.email.ccRecipients.length : 0;
        setNotice({
          kind: "success",
          text: "Email sent successfully to " + recipients.length + " recipient(s)." +
            (ccCount ? " " + ccCount + " CC recipient(s) included." : "") +
            " Subject: " + (data.email?.subject || "Email sent")
        });
        return;
      }
      if (data.type === "GMAIL_SEND_ERROR") {
        setEmailSending(false);
        setSendModalError(data.message || "Gmail could not send the email.");
        setNotice({ kind: "error", text: data.message || "Gmail could not send the email." });
        return;
      }

      const waybill = String(data.waybill || "").trim();
      // Ignore unlabelled/stale extension responses. Never guess the active
      // waybill for a photo whose request identity is missing.
      if (!waybill || waybill !== activeWaybillRef.current) return;

      if (data.type === "SEARCH_RESULT") {
        const photos = Array.isArray(data.imageDataUrls)
          ? data.imageDataUrls.filter((url) => typeof url === "string" && url.startsWith("data:image/")).slice(0, 2)
          : (data.imageDataUrl ? [data.imageDataUrl] : []);
        if (photos.length) {
          finishCurrent("Found", photos, data.message || "Shipment image retrieved.", data.durationMs);
        } else {
          finishCurrent("Not found", [], data.message || "No image was returned for this Waybill.");
        }
      } else if (data.type === "SEARCH_ERROR") {
        finishCurrent("Not found", [], data.message || "No matching image was found.");
      }
    };

    window.addEventListener("message", onMessage);
    window.postMessage({ source: "shippic-web", type: "PING_EXTENSION" }, window.location.origin);
    return () => {
      window.removeEventListener("message", onMessage);
      clearTimeout(timeoutRef.current);
      startQueueItemRef.current = null;
    };
  }, []);

  const closeSendMailModal = () => {
    if (emailSending) return;
    setSendModalOpen(false);
    setSendPayload(null);
    sendPayloadRef.current = null;
    setSendModalError("");
    setSendModalFeedback("");
  };

  const copyModalClientName = async () => {
    const value = String(sendCopyClientName || selectedClientNames[0] || "").trim();
    if (!value) {
      setSendModalError("No client name is available to copy. Check the workbook's Client column.");
      return;
    }
    try {
      await navigator.clipboard.writeText(value);
      setSendModalFeedback("Client name copied.");
      setSendModalError("");
    } catch {
      setSendModalError("Clipboard access was blocked. Select and copy the client name manually.");
    }
  };

  const openSendMailModal = () => {
    if (!connected) {
      setNotice({ kind: "error", text: "MailPilot extension is not connected. Reload the extension and refresh this dashboard." });
      return;
    }
    if (!workbook) {
      setNotice({ kind: "error", text: "Upload the client workbook before generating an email." });
      return;
    }
    if (!processingFinished) {
      setNotice({ kind: "error", text: "Complete image fetching for the workbook before generating the email." });
      return;
    }
    if (!foundImageCount) {
      setNotice({ kind: "error", text: "No shipment images were found. Fetch at least one image before generating the email." });
      return;
    }
    if (!subjectTemplate.trim() || !bodyTemplate.trim()) {
      setNotice({ kind: "error", text: "Set both Subject Format and Email Body Format before generating the email." });
      return;
    }

    const ccResult = parseCcRecipients(defaultCcText);
    if (ccResult.invalid.length) {
      setNotice({ kind: "error", text: "Fix invalid default CC email address(es) in Settings: " + ccResult.invalid.join(", ") });
      return;
    }

    const subject = buildDraftSubject(subjectTemplate, subjectClientName);
    const isHtml = /\.(html?|xhtml)$/i.test(bodyFileName) ||
      /<(?:html|body|p|div|br|table|span|strong|b|h[1-6])(?:\s|>|\/)/i.test(bodyTemplate);
    const htmlBody = renderEmailBodyHtml(bodyTemplate, shipmentTableHtml, isHtml, shipmentImagesHtml, defaultSignature);

    const nextSendPayload = {
      htmlBody,
      cc: ccResult.recipients,
      clientKeys: [...selectedClientKeys],
      statusStorageKey: buildClientMailStatusStorageKey(workbook)
    };
    setSendPayload(nextSendPayload);
    sendPayloadRef.current = nextSendPayload;
    setSendRecipientText("");
    setSendSubject(subject);
    setSendCopyClientName(selectedClientNames[0] || "");
    setSendModalError("");
    setSendModalFeedback("");
    setSendModalOpen(true);
  };

  const sendPreparedEmail = () => {
    if (emailSending) return;
    const toResult = parseCcRecipients(sendRecipientText);
    if (!toResult.recipients.length || toResult.invalid.length) {
      setSendModalError(toResult.invalid.length
        ? "Check the recipient email address(es): " + toResult.invalid.join(", ")
        : "Enter at least one recipient email address in the To field.");
      return;
    }
    if (!sendSubject.trim()) {
      setSendModalError("Email subject cannot be empty.");
      return;
    }
    if (!sendPayload?.htmlBody) {
      setSendModalError("Email content is missing. Close this window and generate the email again.");
      return;
    }
    if (!connected) {
      setSendModalError("MailPilot extension is disconnected. Reload the extension and refresh this page.");
      return;
    }

    setEmailSending(true);
    setSendModalError("");
    setNotice({ kind: "info", text: "Sending the reviewed email through Gmail…" });
    window.postMessage({
      source: "shippic-web",
      type: "SEND_GMAIL_EMAIL",
      payload: {
        to: toResult.recipients,
        subject: sendSubject.trim(),
        htmlBody: sendPayload.htmlBody,
        cc: sendPayload.cc || []
      }
    }, window.location.origin);
  };

  const loadChatSpaces = () => {
    if (!connected) {
      setChatSpaceNotice("Connect or reload the MailPilot Chrome extension, then refresh this page.");
      return;
    }
    setChatSpacesLoading(true);
    setChatSpaceNotice("Loading groups accessible to the authorized Google account…");
    window.postMessage({ source: "shippic-web", type: "LIST_CHAT_SPACES" }, window.location.origin);
  };

  const saveChatSpace = () => {
    const selected = chatSpaces.find((space) => space.name === selectedChatSpaceName);
    if (!selected) {
      setChatSpaceNotice("Load the groups and select an available shipment photo group first.");
      return;
    }
    if (!connected) {
      setChatSpaceNotice("MailPilot extension is disconnected. Reload the extension and refresh this page.");
      return;
    }
    setChatSpaceSaving(true);
    setChatSpaceNotice("Verifying group access and saving this Chrome profile's selection…");
    window.postMessage({
      source: "shippic-web",
      type: "SAVE_CHAT_SPACE",
      spaceName: selected.name
    }, window.location.origin);
  };

  const saveAppSettings = () => {
    const ccResult = parseCcRecipients(defaultCcText);
    if (ccResult.invalid.length) {
      setSettingsSaved(false);
      setSettingsNotice("Please correct these email address(es): " + ccResult.invalid.join(", "));
      return;
    }

    const signatureHtml = normalizeSignatureHtml(defaultSignature);
    window.localStorage.setItem(SIGNATURE_KEY, signatureHtml);
    setDefaultSignature(signatureHtml);
    if (signatureEditorRef.current) signatureEditorRef.current.innerHTML = signatureHtml;
    window.localStorage.setItem(DEFAULT_CC_KEY, ccResult.recipients.join(", "));
    window.localStorage.setItem(HEADER_BG_KEY, headerBackgroundColor);
    window.localStorage.setItem(HEADER_TEXT_KEY, headerTextColor);
    setDefaultCcText(ccResult.recipients.join(", "));
    setSettingsSaved(true);
    setSettingsNotice("Rich-text signature, default CC and table header colors saved in this browser.");
  };

  const markSettingsChanged = () => {
    setSettingsSaved(false);
    setSettingsNotice("");
  };

  const saveSubjectFormat = () => {
    if (!subjectTemplate.trim()) {
      setTemplateNotice("Enter a Subject Format before saving it.");
      setSubjectSaved(false);
      return;
    }
    window.localStorage.setItem(SUBJECT_KEY, subjectTemplate);
    setSubjectSaved(true);
    setTemplateNotice("Subject line saved in this browser. Client and date will update automatically in each new draft.");
  };

  const saveMailFormats = () => {
    window.localStorage.setItem(SUBJECT_KEY, subjectTemplate);
    window.localStorage.setItem(BODY_KEY, bodyTemplate);
    setSubjectSaved(Boolean(subjectTemplate.trim()));
    setConfigSaved(true);
    setTemplateNotice("Subject and body formats saved in this browser.");
  };

  const resetMailFormats = () => {
    setSubjectTemplate("");
    setBodyTemplate("");
    window.localStorage.removeItem(SUBJECT_KEY);
    window.localStorage.removeItem(BODY_KEY);
    setConfigSaved(false);
    setSubjectSaved(false);
    setSubjectFileName("");
    setBodyFileName("");
    setTemplateNotice("Mail formats reset in this browser.");
  };

  const insertPlaceholder = (placeholder, label) => {
    const textarea = bodyTextareaRef.current;
    const start = textarea?.selectionStart ?? bodyTemplate.length;
    const end = textarea?.selectionEnd ?? bodyTemplate.length;
    const updated = bodyTemplate.slice(0, start) + placeholder + bodyTemplate.slice(end);
    setBodyTemplate(updated);
    setConfigSaved(false);
    setTemplateNotice(label + " placeholder inserted. Save formats to keep this change.");
    window.requestAnimationFrame(() => {
      if (!textarea) return;
      const cursor = start + placeholder.length;
      textarea.focus();
      textarea.setSelectionRange(cursor, cursor);
    });
  };

  const insertShipmentTablePlaceholder = () =>
    insertPlaceholder(SHIPMENT_TABLE_PLACEHOLDER, "Shipment table");

  const insertShipmentImagesPlaceholder = () =>
    insertPlaceholder(SHIPMENT_IMAGES_PLACEHOLDER, "Shipment images");

  const insertSampleMailLayout = () => {
    setBodyTemplate(
      "Hi CS Team,\n\n" +
      "We would like to inform you that the below-mentioned shipments have been rejected by the client due to content mismatch/missing. Some shipments have the package intact, while some are in tampered condition.\n\n" +
      "Kindly check with the client and advise us on the further action.\n\n" +
      SHIPMENT_TABLE_PLACEHOLDER + "\n\nFYI,\n" + SHIPMENT_IMAGES_PLACEHOLDER
    );
    setConfigSaved(false);
    setTemplateNotice("Sample CS email layout inserted. Edit the wording as needed, then save formats.");
  };

  const copyShipmentTable = async () => {
    if (!shipmentTableHtml) return;
    try {
      if (navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
        await navigator.clipboard.write([new ClipboardItem({
          "text/html": new Blob([shipmentTableHtml], { type: "text/html" }),
          "text/plain": new Blob([shipmentTableText], { type: "text/plain" })
        })]);
        setTemplateNotice("Styled shipment table copied. Paste it into a rich-text email editor.");
      } else {
        await navigator.clipboard.writeText(shipmentTableText);
        setTemplateNotice("Table text copied. Rich HTML clipboard is not available in this browser.");
      }
    } catch {
      setTemplateNotice("Clipboard access was blocked. Use the email body preview to verify the generated table.");
    }
  };

  const updateClientSelection = (nextKeys) => {
    if (batchRunning) return;
    const allowedKeys = new Set(clientOptions.map((client) => client.key));
    const nextSelection = Array.from(new Set(nextKeys)).filter((key) => allowedKeys.has(key));
    setSelectedClientKeys(nextSelection);
    setImageResults([]);
    setCompletedCount(0);
    setNotice({
      kind: "info",
      text: nextSelection.length
        ? "Client filter updated. Only selected clients will be included in the shipment table and image fetch. Fetch images again to refresh the preview."
        : "No clients selected. Select at least one client to build the shipment table and fetch images."
    });
  };

  const readTemplateFile = async (event, setter, fileSetter, label) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const content = await file.text();
      setter(content);
      fileSetter(file.name);
      setConfigSaved(false);
      setTemplateNotice(label + " loaded. Click Save formats to keep it.");
    } catch {
      setTemplateNotice("Could not read " + file.name + ". Try a TXT or HTML file.");
    }
    event.target.value = "";
  };

  const handleExcelUpload = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const buffer = await file.arrayBuffer();
      const parsed = XLSX.read(buffer, { type: "array", cellDates: false });
      const sheetName = parsed.SheetNames[0];
      if (!sheetName) throw new Error("No worksheet was found in this file.");
      const matrix = XLSX.utils.sheet_to_json(parsed.Sheets[sheetName], { header: 1, defval: "", raw: false });
      if (!matrix.length || !matrix[0]?.length) throw new Error("The first worksheet is empty.");
      const headers = matrix[0].map((value, index) => String(value ?? "").trim() || ("Column " + (index + 1)));
      const rows = matrix.slice(1).filter((row) => row.some((cell) => String(cell ?? "").trim() !== ""));
      if (!rows.length) throw new Error("No data rows were found below the header row.");

      const detectedMapping = detectShipmentColumnMapping(headers);
      const waybillColumn = detectedMapping.waybill;
      const clientColumn = detectColumn(headers, ["client", "clientname", "customer", "customername"]);
      const emailColumn = detectColumn(headers, ["email", "emailid", "clientemail", "customermail", "recipientemail"]);
      const nextWorkbook = {
        fileName: file.name,
        fileSize: file.size,
        fileLastModified: file.lastModified || 0,
        sheetName,
        headers,
        rows,
        clientIndex: clientColumn,
        emailIndex: emailColumn
      };
      setWorkbook(nextWorkbook);
      setSentClientKeys(readSentClientKeys(window.localStorage, buildClientMailStatusStorageKey(nextWorkbook)));
      const detectedClients = getClientOptions(rows, clientColumn);
      setSelectedClientKeys(detectedClients.map((client) => client.key));
      const effectiveMapping = { ...detectedMapping, waybill: waybillColumn >= 0 ? waybillColumn : 0 };
      setFieldMapping(effectiveMapping);
      setSelectedWaybillColumn(String(effectiveMapping.waybill));
      setImageResults([]);
      setCompletedCount(0);
      setNotice({ kind: "success", text: "Excel loaded: " + rows.length + " data rows found. Confirm the Waybill column, then start image processing." });
    } catch (error) {
      setWorkbook(null);
      setSentClientKeys([]);
      setSelectedClientKeys([]);
      setSelectedWaybillColumn("");
      setFieldMapping({});
      setNotice({ kind: "error", text: error?.message || "Could not read the Excel file." });
    }
    event.target.value = "";
  };

  const startImageProcessing = () => {
    if (!connected) {
      setNotice({ kind: "error", text: "Chrome extension is not connected. Load the MailPilot extension and refresh this dashboard." });
      return;
    }
    if (workbook?.clientIndex >= 0 && selectedClientKeys.length === 0) {
      setNotice({ kind: "error", text: "Select at least one client before fetching shipment images." });
      return;
    }
    if (!validWaybills.length) {
      setNotice({ kind: "error", text: "No valid Waybill numbers found for the selected clients. Check the client filter and Waybill column." });
      return;
    }
    queueRef.current = validWaybills;
    queueIndexRef.current = -1;
    activeWaybillRef.current = "";
    stoppedRef.current = false;
    currentDoneRef.current = true;
    setCompletedCount(0);
    setImageResults(validWaybills.map((waybill) => ({ waybill, status: "Pending", photos: [], message: "" })));
    setBatchRunning(true);
    setNotice({ kind: "info", text: "Starting image processing for " + validWaybills.length + " unique Waybills." });
    startQueueItemRef.current?.(0);
  };

  const stopImageProcessing = () => {
    stoppedRef.current = true;
    clearTimeout(timeoutRef.current);
    activeWaybillRef.current = "";
    setActiveWaybill("");
    setBatchRunning(false);
    setNotice({ kind: "info", text: "Processing stopped. Completed results are kept; pending Waybills were not searched." });
  };

  const resetWorkbook = () => {
    if (batchRunning) stopImageProcessing();
    setWorkbook(null);
    setSelectedClientKeys([]);
    setSelectedWaybillColumn("");
    setFieldMapping({});
    setImageResults([]);
    setCompletedCount(0);
    setActiveWaybill("");
    setNotice({ kind: "info", text: "Upload an Excel file to begin." });
  };

  const rowsWithImages = imageResults.filter((item) => item.status === "Found").length;

  return <div className="app-shell lookup-app dashboard-app light-dashboard" id="dashboard">
    <header className="ship-header">
      <a className="ship-brand" href="/" aria-label="MailPilot Dashboard">
        <span className="ship-brand-mark"><img src="/mailpilot-icon.png" alt="" width="42" height="42" /></span>
        <span className="ship-brand-copy"><b>MailPilot</b></span>
      </a>
      <nav className="ship-nav" aria-label="Main navigation">
        <a className={window.location.pathname.replace(/\/+$/, "") === "/settings" ? "" : "ship-nav-active"} href="/"><PanelTop size={16}/> Dashboard</a>
        <a href="/#email-configuration"><FileText size={16}/> Templates</a>
        <a className={window.location.pathname.replace(/\/+$/, "") === "/settings" ? "ship-nav-active" : ""} href="/settings"><SettingsIcon size={16}/> Settings</a>
      </nav>
      <div className="ship-header-status">
        <span className={"connection-status " + (connected ? "connected" : "disconnected")}><i/>{connected ? "Google Chat Connected" : "Extension Not Connected"}</span>
        <span className="extension-version">{connected ? "v" + extensionVersion : "Setup required"}</span>
      </div>
    </header>

    {window.location.pathname.replace(/\/+$/, "") === "/settings" ? (
      <main className="ship-main settings-page-main">
        <section className="light-panel settings-panel" id="mail-settings">
          <div className="light-panel-heading">
            <span className="panel-heading-icon"><SettingsIcon size={20}/></span>
            <div><h2>Mail &amp; Chat Settings</h2><small>Choose the shipment photo source and set defaults for every email</small></div>
            <span className="panel-step">03</span>
          </div>
          <div className="light-panel-content settings-content">
            <div className="settings-grid">
              <div className="settings-card settings-chat-space-card">
                <div className="settings-card-title"><Users size={16}/><b>Google Chat Shipment Photo Group</b></div>
                <p>Choose the group where this center posts shipment photos. MailPilot will search only the saved group; the selected group is stored in this Chrome profile.</p>
                <div className="chat-space-controls">
                  <button className="light-button" type="button" onClick={loadChatSpaces} disabled={!connected || chatSpacesLoading}>
                    <RefreshCw size={14} className={chatSpacesLoading ? "spin-icon" : ""}/>
                    {chatSpacesLoading ? "Loading Groups…" : "Load Accessible Groups"}
                  </button>
                  <select
                    className="settings-select"
                    value={selectedChatSpaceName}
                    onChange={(event) => setSelectedChatSpaceName(event.target.value)}
                    disabled={!chatSpaces.length || chatSpaceSaving}
                    aria-label="Select Google Chat shipment photo group"
                  >
                    <option value="">Select this center's photo group…</option>
                    {savedChatSpace?.name && !chatSpaces.some((space) => space.name === savedChatSpace.name) && (
                      <option value={savedChatSpace.name}>{savedChatSpace.displayName || "Previously saved group"} — not currently accessible</option>
                    )}
                    {chatSpaces.map((space) => (
                      <option key={space.name} value={space.name}>{space.displayName}{space.spaceType ? " · " + space.spaceType.replace("_", " ") : ""}</option>
                    ))}
                  </select>
                  <button
                    className="light-button light-button-primary"
                    type="button"
                    onClick={saveChatSpace}
                    disabled={!connected || !selectedChatSpaceName || chatSpaceSaving || !chatSpaces.some((space) => space.name === selectedChatSpaceName)}
                  >
                    {chatSpaceSaving ? <><RefreshCw size={14} className="spin-icon"/> Saving…</> : <><Save size={14}/> Save Photo Group</>}
                  </button>
                </div>
                {savedChatSpace?.name && <div className="settings-count">Saved group: {savedChatSpace.displayName || savedChatSpace.name}{savedChatSpace.unavailable ? " · access needs refresh" : ""}</div>}
                {!connected && <small className="settings-hint">MailPilot extension is not connected. Load/reload the extension and refresh this page.</small>}
                {chatSpaceNotice && <div className="chat-space-notice" role="status">{chatSpaceNotice}</div>}
                <small className="settings-hint">Each center can use a different group name. Existing SHIP PIC3 selections are preserved; other centers can select their own group.</small>
              </div>

              <div className="settings-card settings-signature-card">
                <div className="settings-card-title"><Mail size={16}/><b>Default Email Signature</b></div>
                <p>Paste your complete formatted signature here. It will be added to every generated email after the shipment table and photos.</p>
                <div
                  className="settings-signature-editor"
                  ref={(element) => {
                    signatureEditorRef.current = element;
                    if (element && !signatureEditorInitialized.current) {
                      element.innerHTML = normalizeSignatureHtml(defaultSignature);
                      signatureEditorInitialized.current = true;
                    }
                  }}
                  contentEditable
                  suppressContentEditableWarning
                  role="textbox"
                  aria-label="Default rich text email signature"
                  aria-multiline="true"
                  data-placeholder="Click here and press Ctrl + V to paste your full signature, including logo..."
                  spellCheck
                  onInput={(event) => { setDefaultSignature(event.currentTarget.innerHTML); markSettingsChanged(); }}
                />
                <small className="settings-hint">Copy the signature from an existing sent email and paste it here with Ctrl + V. Formatting, colours, links and pasted logo images are supported.</small>
              </div>
  
              <div className="settings-card">
                <div className="settings-card-title"><Users size={16}/><b>Default CC Team Emails</b></div>
                <p>These addresses will be added to the Gmail draft's actual CC field every time.</p>
                <textarea
                  className="settings-textarea"
                  rows={5}
                  value={defaultCcText}
                  onChange={(event) => { setDefaultCcText(event.target.value); markSettingsChanged(); }}
                  placeholder={"team@example.com\\nlead@example.com"}
                />
                <small className="settings-hint">Paste one or more addresses separated by commas, semicolons or new lines.</small>
                {parseCcRecipients(defaultCcText).invalid.length > 0 && <div className="settings-validation">{parseCcRecipients(defaultCcText).invalid.join(", ")} — invalid email address</div>}
                <div className="settings-count">{parseCcRecipients(defaultCcText).recipients.length} valid CC recipient(s)</div>
              </div>
  
              <div className="settings-card">
                <div className="settings-card-title"><Table size={16}/><b>Shipment Table Header Colors</b></div>
                <p>Choose the same header background and text color for all shipment columns in the email table.</p>
                <div className="settings-color-controls">
                  <label className="settings-color-field">
                    <span>Header background</span>
                    <div><input type="color" value={headerBackgroundColor} onChange={(event) => { setHeaderBackgroundColor(event.target.value); markSettingsChanged(); }}/><code>{headerBackgroundColor.toUpperCase()}</code></div>
                  </label>
                  <label className="settings-color-field">
                    <span>Header text</span>
                    <div><input type="color" value={headerTextColor} onChange={(event) => { setHeaderTextColor(event.target.value); markSettingsChanged(); }}/><code>{headerTextColor.toUpperCase()}</code></div>
                  </label>
                </div>
                <div className="settings-header-preview" aria-label="Shipment table header color preview">
                  {SHIPMENT_COLUMNS.map((column) => <span key={column.key} style={{ backgroundColor: headerBackgroundColor, color: headerTextColor }}>{column.label}</span>)}
                </div>
                <small className="settings-hint">Changes are shown in the email preview and included in every generated draft after saving.</small>
              </div>
            </div>
  
            <div className="settings-save-row">
              <span className={"format-save-state " + (settingsSaved ? "saved" : "")}>
                {settingsSaved ? <><CheckCircle2 size={14}/> Settings saved in this browser</> : "Unsaved settings changes"}
              </span>
              <button className="light-button light-button-primary" onClick={saveAppSettings}><Save size={15}/> Save Settings</button>
            </div>
            {settingsNotice && <div className="light-inline-notice" role="status">{settingsNotice}</div>}
          </div>
        </section>
      </main>
    ) : (
      <main className="ship-main">
      <div className="dashboard-grid">
        <section className="light-panel email-config-panel" id="email-configuration">
          <div className="light-panel-heading">
            <span className="panel-heading-icon"><Mail size={20}/></span>
            <div><h2>Email Configuration</h2><small>Prepare your subject and email body</small></div>
            <span className="panel-step">01</span>
          </div>
          <div className="light-panel-content">
            <div className="field-block">
              <label className="light-field-label" htmlFor="subject-format">Subject Format</label>
              <textarea id="subject-format" className="subject-editor" value={subjectTemplate} onChange={(event) => { setSubjectTemplate(event.target.value); setSubjectSaved(false); setConfigSaved(false); }} rows={2} placeholder="Enter your email subject format…"/>
              <div className="subject-date-hint">Use <code>{"{{CLIENT}}"}</code> for the selected client and <code>{"{{DATE}}"}</code> for today's date (DD-MM-YYYY, India time). If multiple clients are selected, the subject will show <b>MULTIPLE CLIENTS</b>; selecting all shows <b>ALL CLIENTS</b>.</div>
              {subjectFileName && <div className="light-file-name"><FileText size={13}/>{subjectFileName}</div>}
              <div className="field-actions">
                <button className="light-button light-button-primary light-button-small" onClick={saveSubjectFormat}><Save size={14}/> Save Subject</button>
                <button className="light-button light-button-secondary light-button-small" onClick={() => subjectFileRef.current?.click()}><Upload size={14}/> Upload subject</button>
                {subjectSaved && <span className="format-save-state saved"><CheckCircle2 size={13}/> Subject saved in this browser</span>}
                <input ref={subjectFileRef} className="hidden-file-input" type="file" accept=".txt,text/plain" onChange={(event) => readTemplateFile(event, (value) => { setSubjectTemplate(value); setSubjectSaved(false); }, setSubjectFileName, "Subject format")}/>
              </div>
            </div>
            <div className="field-block body-field-block">
              <label className="light-field-label" htmlFor="body-format">Email Body Format</label>
              <textarea ref={bodyTextareaRef} id="body-format" className="body-editor" value={bodyTemplate} onChange={(event) => { setBodyTemplate(event.target.value); setConfigSaved(false); }} rows={10} placeholder="Write or upload your email body format…"/>
              {bodyFileName && <div className="light-file-name"><FileText size={13}/>{bodyFileName}</div>}
              <div className="body-tool-row">
                <button className="light-button light-button-secondary light-button-small" onClick={() => bodyFileRef.current?.click()}><Upload size={14}/> Upload format</button>
                <button className="light-button light-button-secondary light-button-small" onClick={insertSampleMailLayout}><FileText size={14}/> Load sample</button>
                <input ref={bodyFileRef} className="hidden-file-input" type="file" accept=".txt,.html,.htm,text/plain,text/html" onChange={(event) => readTemplateFile(event, setBodyTemplate, setBodyFileName, "Email body format")}/>
              </div>
              <div className="placeholder-help">
                <span>Table: <code>{SHIPMENT_TABLE_PLACEHOLDER}</code></span>
                <span>Photos: <code>{SHIPMENT_IMAGES_PLACEHOLDER}</code></span>
              </div>
              <div className="body-insert-row">
                <button className="light-text-button" onClick={insertShipmentTablePlaceholder}><Table size={14}/> Insert table placeholder</button>
                <button className="light-text-button" onClick={insertShipmentImagesPlaceholder}><ImageIcon size={14}/> Insert images placeholder</button>
              </div>
            </div>
            <div className="config-save-row">
              <span className={"format-save-state " + (configSaved ? "saved" : "")}>{configSaved ? <><CheckCircle2 size={14}/> Saved in this browser</> : "Unsaved format changes"}</span>
              <div className="config-save-actions">
                <button className="light-button light-button-secondary" onClick={resetMailFormats}><RotateCcw size={14}/> Reset</button>
                <button className="light-button light-button-primary" onClick={saveMailFormats}><Save size={15}/> Save Formats</button>
              </div>
            </div>
            {templateNotice && <div className="light-inline-notice" role="status">{templateNotice}</div>}
          </div>
        </section>

        <section className="light-panel workbook-panel-main" id="client-workbook">
          <div className="light-panel-heading">
            <span className="panel-heading-icon"><FileSpreadsheet size={20}/></span>
            <div><h2>Client Data (Workbook)</h2><small>{workbook ? workbook.fileName : "Upload an Excel workbook to begin"}</small></div>
            {workbook && <div className="workbook-file-chip"><FileSpreadsheet size={15}/><span>{workbook.fileName}</span><button aria-label="Remove workbook" onClick={resetWorkbook}><X size={15}/></button></div>}
            <input ref={excelFileRef} className="hidden-file-input" type="file" accept=".xlsx,.xls,.csv" onChange={handleExcelUpload}/>
          </div>
          <div className="light-panel-content workbook-content">
            {!workbook ? <button className="light-upload-empty" onClick={() => excelFileRef.current?.click()}>
              <span className="upload-empty-icon"><FileSpreadsheet size={26}/></span>
              <b>Upload Client Data Workbook</b>
              <small>Excel (.xlsx, .xls) or CSV · First worksheet is read</small>
              <span className="light-button light-button-primary"><Upload size={14}/> Choose Workbook</span>
            </button> : <>
              <div className="workbook-toolbar">
                <div className="workbook-toolbar-left">
                  <span className="workbook-meta-pill"><Users size={14}/> {clientCount} clients in file</span>
                  <span className="workbook-meta-pill"><Rows3 size={14}/> {filteredWorkbookRows.length.toLocaleString()} / {workbook.rows.length.toLocaleString()} rows</span>
                  {clientOptions.length > 0 && <details className="client-filter-dropdown">
                    <summary className="client-filter-trigger" title="Choose which clients appear in the shipment table and image fetch">
                      <Filter size={14}/><span>Filter</span><b>{clientFilterLabel}</b><ChevronDown size={13}/>
                    </summary>
                    <div className="client-filter-menu">
                      <div className="client-filter-menu-head">
                        <div><strong>Select clients</strong><small>Only selected clients will be included in the sheet and image search.</small></div>
                        <div className="client-filter-menu-actions">
                          <button type="button" disabled={batchRunning} onClick={() => updateClientSelection(clientOptions.map((client) => client.key))}>Select all</button>
                          <button type="button" disabled={batchRunning} onClick={() => updateClientSelection([])}>Clear</button>
                        </div>
                      </div>
                      <div className="client-filter-list">
                        {clientOptions.map((client) => <label className="client-filter-option" key={client.key}>
                          <input
                            type="checkbox"
                            checked={selectedClientKeySet.has(client.key)}
                            disabled={batchRunning}
                            onChange={(event) => updateClientSelection(
                              event.target.checked
                                ? [...selectedClientKeys, client.key]
                                : selectedClientKeys.filter((key) => key !== client.key)
                            )}
                          />
                          <span>{client.name}</span>
                          <small
                            className={sentClientKeySet.has(client.key) ? "client-mail-count sent" : "client-mail-count pending"}
                            title={sentClientKeySet.has(client.key) ? "Email sent successfully" : "Email pending"}
                            aria-label={sentClientKeySet.has(client.key) ? "Email sent successfully" : "Email pending"}
                          >{client.count}</small>
                        </label>)}
                      </div>
                      <div className="client-filter-menu-footer">
                        <span>{selectedClientKeys.length} of {clientOptions.length} clients selected</span>
                        <small><i className="client-mail-legend sent"/> Email sent <i className="client-mail-legend pending"/> Email pending · Changing selection clears previous image results.</small>
                      </div>
                    </div>
                  </details>}
                  {workbook.clientIndex < 0 && <span className="workbook-meta-pill" title="This workbook has no Client column">Client column not found</span>}
                </div>
                <label className="workbook-search">
                  <Search size={16}/>
                  <input value={workbookSearch} onChange={(event) => setWorkbookSearch(event.target.value)} placeholder="Search Waybill / Client…"/>
                  {workbookSearch && <button type="button" aria-label="Clear search" onClick={() => setWorkbookSearch("")}><X size={13}/></button>}
                </label>
              </div>
              <div className="workbook-table-wrap">
                <table className="workbook-data-table">
                  <thead><tr>{SHIPMENT_COLUMNS.map((column) => <th key={column.key} style={{ backgroundColor: headerBackgroundColor, color: headerTextColor }}>{column.label}</th>)}</tr></thead>
                  <tbody>
                    {visibleWorkbookRows.slice(0, 25).map(({ cells, rowNumber }) => (
                      <tr key={rowNumber}>
                        {SHIPMENT_COLUMNS.map((column) => {
                          const index = Number(fieldMapping[column.key]);
                          const value = Number.isInteger(index) && index >= 0 ? cells[index] : "";
                          return <td key={column.key} title={String(value ?? "")}>{String(value ?? "") || "—"}</td>;
                        })}
                      </tr>
                    ))}
                    {visibleWorkbookRows.length === 0 && <tr><td colSpan={SHIPMENT_COLUMNS.length} className="empty-table-cell">{clientOptions.length > 0 && selectedClientKeys.length === 0 ? "No clients selected. Select at least one client above." : "No matching rows found."}</td></tr>}
                  </tbody>
                </table>
              </div>
              <div className="workbook-table-footer">
                <span>Showing {Math.min(visibleWorkbookRows.length, 25)} of {visibleWorkbookRows.length} matching rows</span>
                <span>{filteredWorkbookRows.length.toLocaleString()} selected rows · {validWaybills.length.toLocaleString()} unique valid Waybills</span>
              </div>
              <details className="column-mapping-details">
                <summary><span><Filter size={14}/> Shipment column mapping</span><b>{mappedTableColumns}/10 matched</b></summary>
                <div className="field-mapping-grid">
                  {SHIPMENT_COLUMNS.map((column) => (
                    <label className="field-map-item" key={column.key}>
                      <span>{column.label}</span>
                      <div className="select-wrap">
                        <select value={Number.isInteger(Number(fieldMapping[column.key])) && Number(fieldMapping[column.key]) >= 0 ? String(fieldMapping[column.key]) : ""} onChange={(event) => {
                          const value = event.target.value === "" ? -1 : Number(event.target.value);
                          setFieldMapping((current) => ({ ...current, [column.key]: value }));
                          if (column.key === "waybill") {
                            setSelectedWaybillColumn(value < 0 ? "" : String(value));
                            setImageResults([]);
                            setCompletedCount(0);
                          }
                        }}>
                          <option value="">Not present / leave blank</option>
                          {workbook.headers.map((header, index) => <option value={String(index)} key={index}>{header}</option>)}
                        </select>
                        <ChevronDown size={14}/>
                      </div>
                    </label>
                  ))}
                </div>
                {missingTableColumns.length > 0 && <div className="mapping-warning"><AlertCircle size={14}/> Unmapped fields will remain blank: {missingTableColumns.map((column) => column.label).join(", ")}.</div>}
              </details>
            </>}
          </div>
        </section>
      </div>



      <section className="light-panel email-preview-panel" id="email-preview">
        <div className="light-panel-heading preview-panel-heading">
          <span className="panel-heading-icon"><Eye size={20}/></span>
          <div><h2>Email Preview — WPS-style Shipment Table</h2><small>{workbook ? filteredWorkbookRows.length.toLocaleString() + " selected rows · " + mappedTableColumns + "/10 columns mapped · " + foundImageCount + " images fetched" : "Upload a workbook to generate the formatted shipment preview"}</small></div>
          <div className="preview-mode-switch" role="group" aria-label="Preview type">
            <button className={previewMode === "full" ? "active" : ""} onClick={() => setPreviewMode("full")}><PanelTop size={14}/> Full Email</button>
            <button className={previewMode === "table" ? "active" : ""} onClick={() => setPreviewMode("table")}><Table size={14}/> Table Only</button>
            <button className={previewMode === "images" ? "active" : ""} onClick={() => setPreviewMode("images")}><ImageIcon size={14}/> Images Only</button>
          </div>
        </div>
        <div className="light-panel-content preview-content">
          {workbook ? <>
            <div className="preview-meta-row">
              <span><CheckCircle2 size={14}/> {rowsWithImages} Waybills have images</span>
              <button className="light-text-button" onClick={copyShipmentTable}><Copy size={14}/> Copy Table</button>
            </div>
            <div className="email-preview-frame-wrap"><iframe title="Email layout preview" className="email-preview-frame" sandbox="" srcDoc={emailPreviewDocument}/></div>
            {foundImageCount === 0 && <div className="preview-guidance"><ImageIcon size={15}/> Shipment photos will appear below FYI after image fetching.</div>}
          </> : <div className="preview-no-workbook"><Eye size={25}/><b>Email preview will appear here</b><span>Upload the client workbook to preview its shipment table and fetched photos.</span></div>}
        </div>
      </section>

      <section className="action-dock" aria-label="Workbook and email generation actions">
        <div className="dock-upload">
          <button className="dock-upload-button" onClick={() => excelFileRef.current?.click()} aria-label="Upload or change workbook"><Upload size={18}/></button>
          <div><b>{workbook ? "Change Workbook" : "Upload Workbook"}</b><small>Excel (.xlsx, .xls, .csv)</small></div>
        </div>
        <div className="dock-metric dock-total">
          <span className="dock-metric-icon metric-green"><CheckCircle2 size={19}/></span>
          <div><b>{workbook ? filteredWorkbookRows.length.toLocaleString() : "—"}</b><small>Selected Shipments</small></div>
        </div>
        <div className="dock-metric dock-valid">
          <span className="dock-metric-icon metric-purple"><Check size={19}/></span>
          <div><b>{workbook ? validWaybills.length.toLocaleString() : "—"}</b><small>Valid Waybills</small></div>
        </div>
        <div className="dock-metric dock-images">
          <span className="dock-metric-icon metric-blue"><ImageIcon size={19}/></span>
          <div className="dock-image-copy">
            <b>{workbook ? foundImageCount.toLocaleString() : "—"}</b>
            <small>Images Fetched</small>
            {batchRunning
              ? <button className="dock-fetch-link dock-fetch-stop" onClick={stopImageProcessing}><Square size={10}/> Stop Fetch</button>
              : <button className="dock-fetch-link" onClick={startImageProcessing} disabled={!connected || !workbook || validWaybills.length === 0}>
                  <RefreshCw size={10}/> {processingFinished ? "Fetch Again" : "Fetch Images"}
                </button>}
          </div>
        </div>
        <div className="dock-status">
          {batchRunning ? <>
            <span className="dock-status-dot running"/>
            <b>Fetching {progressPercent}%</b>
            <small>{activeWaybill || "Processing Waybills"}</small>
          </> : sendReady ? <>
            <span className="dock-status-dot done"/>
            <b>Ready to Send</b>
            <small>Review details · Direct Gmail send</small>
          </> : <>
            <span className="dock-status-dot waiting"/>
            <b>{!connected ? "Extension Not Connected" : "Setup Required"}</b>
            <small>{nextSendRequirement || "Complete email setup"}</small>
          </>}
        </div>
        <div className="dock-actions">
          <button
            className="light-button light-button-generate dock-generate-button"
            onClick={openSendMailModal}
            disabled={!sendReady}
            title={sendReady ? "Review the final email details before sending directly through Gmail." : "Next step: " + (nextSendRequirement || "Complete the required setup.")}
          >
            {emailSending ? <><RefreshCw size={17} className="spin-icon"/> Sending Email…</> : <><Send size={17}/><span>Generate Email</span><ChevronDown size={16}/></>}
          </button>
        </div>
      </section>

      {sendModalOpen && (
        <div
          className="send-mail-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeSendMailModal();
          }}
        >
          <section
            className="send-mail-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="send-mail-title"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header className="send-mail-modal-header">
              <div className="send-mail-brand-mark"><Mail size={25}/></div>
              <div className="send-mail-brand-copy">
                <b>MailPilot</b>
                <small>SHIPMENT MAIL AUTOMATION</small>
              </div>
              <span className="send-mail-header-divider"/>
              <div className="send-mail-heading">
                <Send size={25}/>
                <div>
                  <h2 id="send-mail-title">Send Mail</h2>
                  <p>Review details and send email directly to the client</p>
                </div>
              </div>
              <button className="send-mail-close" type="button" onClick={closeSendMailModal} disabled={emailSending} aria-label="Close send mail popup"><X size={22}/></button>
            </header>

            <div className="send-mail-modal-body">
              <div className="send-mail-field-row">
                <div className="send-mail-field-label"><Users size={21}/> <span>Client</span></div>
                <div className="send-mail-client-controls">
                  {selectedClientNames.length > 1 ? (
                    <select
                      className="send-mail-input send-mail-client-select"
                      value={sendCopyClientName}
                      onChange={(event) => { setSendCopyClientName(event.target.value); setSendModalFeedback(""); }}
                    >
                      {selectedClientNames.map((name) => <option value={name} key={name}>{name}</option>)}
                    </select>
                  ) : (
                    <div className="send-mail-client-name">{selectedClientNames[0] || "Client column not detected"}</div>
                  )}
                  <button className="send-mail-copy-button" type="button" onClick={copyModalClientName} disabled={!sendCopyClientName && !selectedClientNames.length}>
                    <Copy size={16}/> Copy Client Name
                  </button>
                </div>
              </div>
              {selectedClientNames.length > 1 && (
                <p className="send-mail-client-note">
                  This email includes all {selectedClientNames.length} selected clients and their shipment details. Choose any client above to copy its name.
                </p>
              )}

              <div className="send-mail-field-row">
                <label className="send-mail-field-label" htmlFor="send-mail-to"><Mail size={21}/> <span>To</span></label>
                <div className="send-mail-field-control">
                  <input
                    id="send-mail-to"
                    className="send-mail-input send-mail-to-input"
                    type="text"
                    value={sendRecipientText}
                    onChange={(event) => { setSendRecipientText(event.target.value); setSendModalError(""); }}
                    placeholder="Enter recipient email(s)"
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <small>Paste one or more email IDs, separated by commas or new lines.</small>
                </div>
              </div>

              <div className="send-mail-field-row">
                <label className="send-mail-field-label" htmlFor="send-mail-subject"><FileText size={21}/> <span>Subject</span></label>
                <div className="send-mail-field-control">
                  <input
                    id="send-mail-subject"
                    className="send-mail-input"
                    type="text"
                    value={sendSubject}
                    onChange={(event) => { setSendSubject(event.target.value); setSendModalError(""); }}
                    placeholder="Email subject"
                  />
                </div>
              </div>

              <div className="send-mail-details-row">
                <div className="send-mail-field-label"><Rows3 size={21}/> <span>CC</span></div>
                <div className="send-mail-cc-value" title={(sendPayload?.cc || []).join(", ")}>
                  {(sendPayload?.cc || []).length} saved email(s)
                </div>
                <div className="send-mail-signature-label">
                  <FileText size={21}/> <b>Signature</b>
                </div>
                <div className={"send-mail-signature-status " + (defaultSignature.trim() ? "included" : "missing")}>
                  {defaultSignature.trim() ? <><CheckCircle2 size={15}/> Included</> : "Not configured"}
                </div>
              </div>

              <div className="send-mail-summary">
                <div className="send-mail-summary-item">
                  <Package size={27}/>
                  <div><span>Shipments</span><b>{filteredWorkbookRows.length.toLocaleString()}</b></div>
                </div>
                <div className="send-mail-summary-item">
                  <ImageIcon size={27}/>
                  <div><span>Inline Photos</span><b>{foundImageCount.toLocaleString()}</b></div>
                </div>
                <div className="send-mail-summary-item">
                  <Users size={27}/>
                  <div><span>Clients</span><b>{Math.max(selectedClientNames.length, 1)}</b></div>
                </div>
              </div>

              {sendModalFeedback && <div className="send-mail-feedback"><CheckCircle2 size={14}/>{sendModalFeedback}</div>}
              {sendModalError && <div className="send-mail-error" role="alert"><AlertCircle size={15}/>{sendModalError}</div>}
            </div>

            <footer className="send-mail-modal-footer">
              <button className="send-mail-cancel-button" type="button" onClick={closeSendMailModal} disabled={emailSending}>Cancel</button>
              <button className="send-mail-submit-button" type="button" onClick={sendPreparedEmail} disabled={emailSending || !sendPayload}>
                {emailSending ? <><RefreshCw size={18} className="spin-icon"/> Sending Email…</> : <><Send size={19}/> Send Email</>}
              </button>
            </footer>
          </section>
        </div>
      )}

      {notice.text && <div className={"light-global-notice " + notice.kind} role="status"><Sparkles size={15}/><span>{notice.text}</span></div>}
      {!connected && <div className="light-extension-note"><Puzzle size={17}/><span><b>Chrome Extension required.</b> Load the stable MailPilot extension in Chrome and refresh this dashboard to enable Google Chat image fetching.</span><a href="https://github.com/taffuwebx09/shippic-mail-automation/tree/main/extension" target="_blank" rel="noreferrer">Extension source <ExternalLink size={13}/></a></div>}
    </main>
    )}
    <footer className="light-dashboard-footer">
      <span>MailPilot <small>© {new Date().getFullYear()}</small></span>
      <span>Configure → Upload Workbook → Fetch Images → Preview</span>
      <strong>Designed &amp; Developed by Tafajjul Ansari · All rights reserved.</strong>
    </footer>
  </div>;
}
