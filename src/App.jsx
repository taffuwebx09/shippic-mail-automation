import { useEffect, useMemo, useRef, useState } from "react";
import * as XLSX from "xlsx";
import {
  Package, ShieldCheck, Puzzle, ExternalLink, Sparkles, Mail, FileText,
  Upload, FileSpreadsheet, Save, Play, Square, CheckCircle2, AlertCircle,
  Search, Image as ImageIcon, RefreshCw, X, ChevronDown
} from "lucide-react";
import "./lookup.css";

const CHAT_URL = "https://chat.google.com/app/chat/AAAA88R6rOc";
const SUBJECT_KEY = "shippic_subject_format_v1";
const BODY_KEY = "shippic_body_format_v1";
const WAYBILL_PATTERN = /^\d{8,25}$/;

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
  const [configSaved, setConfigSaved] = useState(false);
  const [templateNotice, setTemplateNotice] = useState("");
  const [subjectFileName, setSubjectFileName] = useState("");
  const [bodyFileName, setBodyFileName] = useState("");

  const [connected, setConnected] = useState(false);
  const [extensionVersion, setExtensionVersion] = useState("");
  const [notice, setNotice] = useState({ kind: "info", text: "Configure your email formats, upload the client data Excel file, then fetch shipment images from SHIP PIC3." });

  const [workbook, setWorkbook] = useState(null);
  const [selectedWaybillColumn, setSelectedWaybillColumn] = useState("");
  const [imageResults, setImageResults] = useState([]);
  const [batchRunning, setBatchRunning] = useState(false);
  const [activeWaybill, setActiveWaybill] = useState("");
  const [completedCount, setCompletedCount] = useState(0);

  const subjectFileRef = useRef(null);
  const bodyFileRef = useRef(null);
  const excelFileRef = useRef(null);
  const queueRef = useRef([]);
  const queueIndexRef = useRef(-1);
  const activeWaybillRef = useRef("");
  const stoppedRef = useRef(false);
  const currentDoneRef = useRef(false);
  const timeoutRef = useRef(null);
  const startQueueItemRef = useRef(null);

  const waybillIndex = selectedWaybillColumn === "" ? -1 : Number(selectedWaybillColumn);

  const mappedRows = useMemo(() => {
    if (!workbook || waybillIndex < 0) return [];
    return workbook.rows.map((cells, index) => {
      const waybill = cleanCell(cells[waybillIndex]);
      const client = workbook.clientIndex >= 0 ? String(cells[workbook.clientIndex] ?? "").trim() : "";
      const email = workbook.emailIndex >= 0 ? String(cells[workbook.emailIndex] ?? "").trim() : "";
      return { rowNumber: index + 2, waybill, client, email, valid: WAYBILL_PATTERN.test(waybill) };
    });
  }, [workbook, waybillIndex]);

  const validWaybills = useMemo(() => {
    const seen = new Set();
    return mappedRows.reduce((list, row) => {
      if (row.valid && !seen.has(row.waybill)) {
        seen.add(row.waybill);
        list.push(row.waybill);
      }
      return list;
    }, []);
  }, [mappedRows]);

  const foundCount = imageResults.filter((item) => item.status === "Found").length;
  const failedCount = imageResults.filter((item) => ["Not found", "Failed", "Timed out"].includes(item.status)).length;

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
      setImageResults((previous) => previous.map((item) => item.waybill === waybill ? { ...item, status: "Searching", message: "Searching SHIP PIC3…" } : item));
      setNotice({ kind: "info", text: "Searching SHIP PIC3 for Waybill " + waybill + " (" + (index + 1) + " of " + queue.length + ")." });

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
      if (data.type === "SEARCH_STARTED") return;

      const waybill = data.waybill || activeWaybillRef.current;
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

  const saveMailFormats = () => {
    window.localStorage.setItem(SUBJECT_KEY, subjectTemplate);
    window.localStorage.setItem(BODY_KEY, bodyTemplate);
    setConfigSaved(true);
    setTemplateNotice("Subject and body formats saved in this browser.");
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

      const waybillColumn = detectColumn(headers, ["waybill", "waybillno", "waybillnumber", "awb", "awbno", "awbnumber", "wbn", "wbnno", "shipmentno", "shipmentnumber"]);
      const clientColumn = detectColumn(headers, ["client", "clientname", "customer", "customername"]);
      const emailColumn = detectColumn(headers, ["email", "emailid", "clientemail", "customermail", "recipientemail"]);
      setWorkbook({ fileName: file.name, fileSize: file.size, sheetName, headers, rows, clientIndex: clientColumn, emailIndex: emailColumn });
      setSelectedWaybillColumn(String(waybillColumn >= 0 ? waybillColumn : 0));
      setImageResults([]);
      setCompletedCount(0);
      setNotice({ kind: "success", text: "Excel loaded: " + rows.length + " data rows found. Confirm the Waybill column, then start image processing." });
    } catch (error) {
      setWorkbook(null);
      setSelectedWaybillColumn("");
      setNotice({ kind: "error", text: error?.message || "Could not read the Excel file." });
    }
    event.target.value = "";
  };

  const startImageProcessing = () => {
    if (!connected) {
      setNotice({ kind: "error", text: "Chrome extension is not connected. Load the ShipPic extension and refresh this dashboard." });
      return;
    }
    if (!validWaybills.length) {
      setNotice({ kind: "error", text: "No valid Waybill numbers found. Select the correct Waybill column in your Excel file." });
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
    setSelectedWaybillColumn("");
    setImageResults([]);
    setCompletedCount(0);
    setActiveWaybill("");
    setNotice({ kind: "info", text: "Upload an Excel file to begin." });
  };

  const rowsWithImages = imageResults.filter((item) => item.status === "Found").length;

  return <div className="app-shell lookup-app dashboard-app">
    <header className="topbar">
      <a className="brand" href="/"><span className="brand-mark"><Package size={20}/></span><span className="brand-copy"><b>ShipPic</b><small>MAIL AUTOMATION</small></span></a>
      <div className="topbar-meta">
        <span className="secure"><ShieldCheck size={15}/> Private browser workflow</span>
        <span className={"extension-pill " + (connected ? "ready" : "")}><i/>{connected ? "EXTENSION CONNECTED · v" + extensionVersion : "EXTENSION NEEDED"}</span>
      </div>
    </header>

    <main>
      <section className="hero dashboard-hero">
        <div className="eyebrow"><i/> SHIPMENT EVIDENCE WORKSPACE</div>
        <h1>Prepare the mail.<br/><span>Collect the photos.</span></h1>
        <p>Set your email formats, upload the client data Excel file, and fetch matching shipment photos from SHIP PIC3. Email sending and client-wise grouping will be added in a later phase.</p>
      </section>

      <section className="dashboard-section">
        <div className="section-heading">
          <div><div className="step-label">STEP 01 · MAIL CONFIGURATION</div><h2>Subject &amp; body formats</h2></div>
          <span className="draft-pill"><Mail size={13}/> FORMAT SETUP ONLY</span>
        </div>
        <div className="config-grid">
          <div className="config-card">
            <div className="config-card-heading"><div className="config-icon"><Mail size={17}/></div><div><b>Subject Format</b><small>Set text or upload a TXT file</small></div></div>
            <textarea value={subjectTemplate} onChange={(event) => { setSubjectTemplate(event.target.value); setConfigSaved(false); }} rows={3} placeholder="Enter your email subject format here…"/>
            {subjectFileName && <div className="loaded-file"><FileText size={13}/>{subjectFileName}</div>}
            <div className="config-actions"><button className="secondary-button" onClick={() => subjectFileRef.current?.click()}><Upload size={14}/> Upload format</button><input ref={subjectFileRef} className="hidden-file-input" type="file" accept=".txt,text/plain" onChange={(event) => readTemplateFile(event, setSubjectTemplate, setSubjectFileName, "Subject format")}/></div>
          </div>
          <div className="config-card">
            <div className="config-card-heading"><div className="config-icon"><FileText size={17}/></div><div><b>Email Body Format</b><small>Set text or upload TXT / HTML</small></div></div>
            <textarea value={bodyTemplate} onChange={(event) => { setBodyTemplate(event.target.value); setConfigSaved(false); }} rows={7} placeholder="Enter your email body format here…"/>
            {bodyFileName && <div className="loaded-file"><FileText size={13}/>{bodyFileName}</div>}
            <div className="config-actions"><button className="secondary-button" onClick={() => bodyFileRef.current?.click()}><Upload size={14}/> Upload format</button><input ref={bodyFileRef} className="hidden-file-input" type="file" accept=".txt,.html,.htm,text/plain,text/html" onChange={(event) => readTemplateFile(event, setBodyTemplate, setBodyFileName, "Email body format")}/></div>
          </div>
        </div>
        <div className="config-footer">
          <span className={configSaved ? "saved-label" : "muted-label"}>{configSaved ? <><CheckCircle2 size={14}/> Saved in this browser</> : "Formats are saved only when you click Save formats."}</span>
          <button className="lookup-primary" onClick={saveMailFormats}><Save size={15}/> Save formats</button>
        </div>
        {templateNotice && <div className="subtle-notice">{templateNotice}</div>}
      </section>

      <section className="dashboard-section">
        <div className="section-heading">
          <div><div className="step-label">STEP 02 · EXCEL UPLOAD</div><h2>Client data workbook</h2></div>
          <span className="draft-pill"><FileSpreadsheet size={13}/> EXCEL INPUT</span>
        </div>
        <input ref={excelFileRef} className="hidden-file-input" type="file" accept=".xlsx,.xls,.csv" onChange={handleExcelUpload}/>
        {!workbook ? <button className="excel-dropzone" onClick={() => excelFileRef.current?.click()}>
          <span className="upload-icon"><FileSpreadsheet size={25}/></span>
          <b>Upload client data Excel file</b>
          <small>Supported formats: XLSX, XLS and CSV · First worksheet is read</small>
          <span className="secondary-button"><Upload size={14}/> Choose file</span>
        </button> : <div className="workbook-panel">
          <div className="workbook-file">
            <div className="config-icon green"><FileSpreadsheet size={18}/></div>
            <div className="workbook-file-info"><b>{workbook.fileName}</b><small>{workbook.sheetName} · {formatBytes(workbook.fileSize)} · {workbook.rows.length} data rows</small></div>
            <button className="icon-button" onClick={resetWorkbook} aria-label="Remove Excel file"><X size={16}/></button>
          </div>
          <div className="column-map">
            <label htmlFor="waybill-column">Select Waybill column</label>
            <div className="select-wrap"><select id="waybill-column" value={selectedWaybillColumn} onChange={(event) => { setSelectedWaybillColumn(event.target.value); setImageResults([]); setCompletedCount(0); }}><option value="">Choose column</option>{workbook.headers.map((header, index) => <option value={String(index)} key={index}>{header}</option>)}</select><ChevronDown size={15}/></div>
            <span className="column-detected">{validWaybills.length} unique valid Waybills detected</span>
          </div>
          <div className="excel-note"><AlertCircle size={14}/> Keep Waybill cells formatted as Text in Excel to preserve every digit. This step reads the data but does not group clients yet.</div>
          <div className="table-scroll">
            <table className="data-table">
              <thead><tr><th>Excel row</th><th>Client</th><th>Email</th><th>Waybill</th><th>Validation</th></tr></thead>
              <tbody>{mappedRows.slice(0, 12).map((row) => <tr key={row.rowNumber}><td>{row.rowNumber}</td><td>{row.client || "—"}</td><td>{row.email || "—"}</td><td className="mono-cell">{row.waybill || "—"}</td><td><span className={"status-tag " + (row.valid ? "valid" : "invalid")}>{row.valid ? "Valid" : "Check value"}</span></td></tr>)}</tbody>
            </table>
          </div>
          {mappedRows.length > 12 && <div className="table-caption">Showing first 12 of {mappedRows.length} Excel rows. All valid unique Waybills are included in image processing.</div>}
        </div>}
      </section>

      <section className="dashboard-section">
        <div className="section-heading">
          <div><div className="step-label">STEP 03 · IMAGE PROCESSING</div><h2>Fetch Waybill images</h2></div>
          <span className="draft-pill"><ImageIcon size={13}/> SHIP PIC3 LOOKUP</span>
        </div>
        <div className="processing-intro">
          <div className="chat-source"><span className="lookup-chat-mark">S</span><div><b>SHIP PIC3</b><small>Google Chat · Exact Waybill search · Up to 2 images per Waybill</small></div><a href={CHAT_URL} target="_blank" rel="noreferrer">Open group <ExternalLink size={12}/></a></div>
          <div className="processing-actions">
            <button className="lookup-primary" onClick={startImageProcessing} disabled={batchRunning || !workbook || validWaybills.length === 0}><Play size={14}/> {batchRunning ? "Processing…" : "Fetch images"}</button>
            {batchRunning && <button className="secondary-button stop-button" onClick={stopImageProcessing}><Square size={13}/> Stop</button>}
            {!connected && <span className="extension-required"><Puzzle size={14}/> Extension required</span>}
          </div>
        </div>

        {imageResults.length > 0 && <div className="results-summary">
          <div><small>Unique Waybills</small><b>{imageResults.length}</b></div>
          <div><small>Completed</small><b>{completedCount}</b></div>
          <div><small>Images found</small><b className="green-text">{foundCount}</b></div>
          <div><small>Not found / errors</small><b className="red-text">{failedCount}</b></div>
        </div>}

        {batchRunning && <div className="active-progress"><div className="progress-label"><span>Currently searching <b>{activeWaybill}</b></span><span>{completedCount} / {imageResults.length}</span></div><div className="progress-track"><span style={{ width: (imageResults.length ? (completedCount / imageResults.length) * 100 : 0) + "%" }}/></div><small>Waybills are searched one at a time to avoid overlapping Google Chat requests.</small></div>}

        {imageResults.length > 0 ? <div className="results-list">
          {imageResults.map((item) => <div className="result-row" key={item.waybill}>
            <div className="result-main"><div className="result-waybill"><b>{item.waybill}</b><small>{item.message || (item.status === "Pending" ? "Waiting in queue" : item.status === "Searching" ? "Searching SHIP PIC3…" : "")}</small></div><span className={"status-tag " + item.status.toLowerCase().replace(/\s+/g, "-")}>{item.status}</span></div>
            {item.photos?.length > 0 && <div className="result-photos">{item.photos.map((photo, index) => <a href={photo} target="_blank" rel="noreferrer" key={index}><img src={photo} alt={"Waybill " + item.waybill + " shipment photo " + (index + 1)}/></a>)}</div>}
          </div>)}
          {!batchRunning && <div className="results-footer"><span>{rowsWithImages} Waybills have at least one image.</span><button className="text-button" onClick={() => setImageResults([])}><RefreshCw size={13}/> Clear results</button></div>}
        </div> : <div className="image-empty"><div className="upload-icon"><Search size={22}/></div><b>Shipment images will appear here</b><small>Upload Excel and click Fetch images. Each unique Waybill will be searched in SHIP PIC3.</small></div>}

        <div className={"notice " + notice.kind} role="status"><Sparkles size={16}/><span>{notice.text}</span></div>
        {!connected && <div className="lookup-extension-note"><Puzzle size={19}/><div><b>Chrome Extension required</b><p>ShipPic uses the companion extension to access your signed-in Google Chat session. Load the extension and refresh this website.</p><a href="https://github.com/taffuwebx09/shippic-mail-automation/tree/main/extension" target="_blank" rel="noreferrer">Extension source in GitHub <ExternalLink size={13}/></a></div></div>}
      </section>

      <div className="scope-note"><ShieldCheck size={16}/><span><b>Current phase:</b> Mail formats + Excel reading + image fetching. Client-wise grouping, email generation and sending are intentionally not active yet.</span></div>
    </main>
    <footer><span>ShipPic Mail Automation</span><span>Configure → Upload Excel → Fetch Images</span></footer>
  </div>;
}
