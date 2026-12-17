const DEFAULT_TARGET_SPACE_NAME = "SHIP PIC3";
const SELECTED_CHAT_SPACE_KEY = "mailpilotSelectedChatSpaceName";
const SELECTED_CHAT_SPACE_DISPLAY_NAME_KEY = "mailpilotSelectedChatSpaceDisplayName";
const MAX_FOLLOWING_MESSAGES = 5000;
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_IMAGES_PER_WAYBILL = 2;

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "SEND_GMAIL_EMAIL") {
    sendGmailEmail(message.payload || {})
      .then((email) => sendResponse({ email }))
      .catch((error) => sendResponse({ error: error?.message || "Could not send the email." }));
    return true;
  }

  if (message?.type === "CREATE_GMAIL_DRAFT") {
    createGmailDraft(message.payload || {})
      .then((draft) => sendResponse({ draft }))
      .catch((error) => sendResponse({ error: error?.message || "Could not create the Gmail draft." }));
    return true;
  }

  if (message?.type === "OPEN_GMAIL_DRAFT") {
    const draftId = String(message.draftId || "").trim();
    if (!draftId) {
      sendResponse({ error: "A valid Gmail Draft ID is required." });
      return;
    }

    openGmailDraftInComposer(draftId)
      .then((opened) => sendResponse({ opened }))
      .catch((error) => sendResponse({ error: error?.message || "Could not open the Gmail draft." }));
    return true;
  }

  if (message?.type === "LIST_CHAT_SPACES") {
    (async () => {
      const token = await getOfficeAccountToken();
      const spaces = await listAccessibleChatSpaces(token);
      const selectedSpace = await resolveCurrentChatSpace(spaces);
      sendResponse({ spaces, selectedSpace });
    })().catch((error) => {
      sendResponse({ error: error?.message || "Could not load Google Chat groups." });
    });
    return true;
  }

  if (message?.type === "SAVE_CHAT_SPACE") {
    const spaceName = String(message.spaceName || "").trim();
    saveAccessibleChatSpace(spaceName)
      .then((space) => sendResponse({ space }))
      .catch((error) => sendResponse({ error: error?.message || "Could not save the Google Chat group." }));
    return true;
  }

  if (message?.type === "SEARCH_WAYBILL") {
    const waybill = String(message.waybill || "").trim().replace(/^'+/, "");
    if (!/^\d{8,25}$/.test(waybill)) {
      sendResponse({ error: "Please enter a valid waybill number." });
      return;
    }

    lookupShipmentPhoto(waybill)
      .then((result) => sendResponse({ started: true, result }))
      .catch((error) => sendResponse({ error: error?.message || "Google Chat lookup failed." }));
    return true;
  }
});

async function lookupShipmentPhoto(waybill) {
  const lookupStartedAt = Date.now();
  const token = await getOfficeAccountToken();
  const space = await findTargetSpace(token);
  if (!space) {
    throw new Error("No shipment photo group is configured. Open MailPilot Settings, load the accessible Google Chat groups, and select the correct group for this center.");
  }

  const groupLabel = String(space.displayName || "selected Google Chat group").trim();
  const matches = await searchWaybillMessages(token, waybill, space.name);
  if (!matches.length) {
    throw new Error('No message containing this exact waybill was found in "' + groupLabel + '". Check the number and confirm it appears as message text in the selected group.');
  }

  matches.sort((a, b) => new Date(a.createTime || 0) - new Date(b.createTime || 0));

  for (const occurrence of matches) {
    // Keep the existing shipment-to-photo matching rules unchanged.
    const directImages = imageAttachments(occurrence).slice(0, MAX_IMAGES_PER_WAYBILL);
    const candidates = directImages.length >= MAX_IMAGES_PER_WAYBILL
      ? directImages
      : await findFollowingImagesInSpace(token, space.name, occurrence, waybill, directImages);

    if (!candidates.length) continue;

    // Download at most two matched photos in parallel. Keep one successful
    // image even if the second attachment is inaccessible.
    const downloads = await Promise.allSettled(
      candidates.slice(0, MAX_IMAGES_PER_WAYBILL).map((attachment) => downloadMessageImage(token, attachment))
    );
    const imageDataUrls = downloads
      .filter((item) => item.status === "fulfilled")
      .map((item) => item.value);

    if (!imageDataUrls.length) {
      const firstFailure = downloads.find((item) => item.status === "rejected");
      throw new Error(firstFailure?.reason?.message || "The matched shipment photos could not be downloaded.");
    }

    const photoCount = imageDataUrls.length;
    return {
      imageDataUrls,
      imageDataUrl: imageDataUrls[0],
      waybill,
      durationMs: Date.now() - lookupStartedAt,
      message: photoCount === 1
        ? '1 shipment photo retrieved from "' + groupLabel + '".'
        : photoCount + ' shipment photos retrieved from "' + groupLabel + '".'
    };
  }

  throw new Error('Waybill was found in "' + groupLabel + '", but no downloadable image attachment was found before the next different waybill message.');
}

async function searchWaybillMessages(token, waybill, spaceName) {
  const results = [];
  let pageToken = "";
  do {
    const response = await fetch("https://chat.googleapis.com/v1/spaces/-/messages:search", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({
        filter: '"' + waybill + '" AND space.name = "' + spaceName + '"',
        pageSize: 25,
        view: "SEARCH_MESSAGES_VIEW_FULL",
        pageToken: pageToken || undefined
      })
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      let detail = body;
      try { detail = JSON.parse(body).error?.message || body; } catch {}
      if (response.status === 401) throw new Error("Google authorization expired. Reload the extension and authorize again.");
      if (response.status === 403) throw new Error("Google Chat message search denied (403). Check the office account's Chat access, OAuth scopes, and Workspace admin restrictions. " + detail);
      throw new Error("Google Chat message search error (" + response.status + "): " + detail);
    }
    const data = await response.json();
    for (const item of (data.results || [])) {
      if (item.message && containsWaybill(item.message, waybill)) results.push(item.message);
    }
    pageToken = data.nextPageToken || "";
  } while (pageToken && results.length < 1000);

  return results;
}

async function findFollowingImagesInSpace(token, spaceName, occurrence, waybill, initialImages = []) {
  if (!occurrence.createTime) throw new Error("Google Chat returned a waybill message without a creation timestamp.");

  const found = [...initialImages].slice(0, MAX_IMAGES_PER_WAYBILL);
  const seen = new Set(found.map(attachmentIdentity));
  if (found.length >= MAX_IMAGES_PER_WAYBILL) return found;

  const occurrenceThread = String(occurrence.thread?.name || "");
  let pageToken = "";
  let scanned = 0;

  do {
    const data = await chatApi(token, spaceName + "/messages", {
      pageSize: "100",
      filter: 'createTime > "' + occurrence.createTime + '"',
      pageToken
    });

    // Google Chat messages.list defaults to createTime ASC. Preserve the
    // server timeline order so same-timestamp messages are not rearranged.
    const messages = data.messages || [];

    scanned += messages.length;
    if (scanned > MAX_FOLLOWING_MESSAGES) {
      if (found.length) return found;
      throw new Error("The waybill was found, but more than " + MAX_FOLLOWING_MESSAGES + " later messages appeared before a photo or next waybill. No potentially wrong photo was selected.");
    }

    for (const message of messages) {
      if (message.name === occurrence.name) continue;

      const messageWaybills = extractWaybills(message);
      // Any different shipment number is a hard boundary. This prevents
      // unlabelled photos after the next shipment from leaking backwards.
      if (messageWaybills.some((value) => value !== waybill)) return found;

      const attachments = imageAttachments(message);
      if (!attachments.length) continue;

      const explicitlyForTarget = messageWaybills.includes(waybill);
      const sameThread = Boolean(
        occurrenceThread &&
        message.thread?.name &&
        message.thread.name === occurrenceThread
      );

      if (explicitlyForTarget || sameThread) {
        for (const attachment of attachments) {
          const identity = attachmentIdentity(attachment);
          if (!seen.has(identity)) {
            found.push(attachment);
            seen.add(identity);
          }
          if (found.length >= MAX_IMAGES_PER_WAYBILL) return found;
        }
        continue;
      }

      // Legacy SHIP PIC3 posting style: the waybill text and its photo are
      // separate top-level messages. Keep only the FIRST following photo
      // message, exactly as the original reliable one-photo matcher did.
      // Do not take a second adjacent unlabelled image: it may belong to the
      // next shipment even when that shipment's text is posted elsewhere.
      if (!found.length) return attachments.slice(0, MAX_IMAGES_PER_WAYBILL);
      return found;
    }

    if (!data.nextPageToken || messages.length === 0) return found;
    pageToken = data.nextPageToken;
  } while (pageToken);

  return found;
}

// Backward-compatible helper for older callers/tests that expect one photo.
async function findFollowingImageInSpace(token, spaceName, occurrence, waybill) {
  const images = await findFollowingImagesInSpace(token, spaceName, occurrence, waybill);
  return images[0] || null;
}

function attachmentIdentity(attachment) {
  return attachment.attachmentDataRef?.resourceName ||
    attachment.driveDataRef?.driveFileId ||
    attachment.name ||
    attachment.contentName ||
    JSON.stringify(attachment);
}

function getOfficeAccountToken() {
  return new Promise((resolve, reject) => {
    if (!chrome.identity?.getAuthToken) {
      reject(new Error("Chrome Identity API is unavailable. Reload the extension from chrome://extensions and try again."));
      return;
    }
    chrome.identity.getAuthToken({ interactive: true }, (token) => {
      if (chrome.runtime.lastError) {
        reject(new Error("Google authorization failed: " + chrome.runtime.lastError.message));
      } else if (!token) {
        reject(new Error("Google did not return an access token. Check that the office account is signed in to this Chrome profile."));
      } else {
        resolve(token);
      }
    });
  });
}

async function chatApi(token, path, params = {}) {
  const url = new URL("https://chat.googleapis.com/v1/" + path.replace(/^\//, ""));
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, value);
  }
  const response = await fetch(url, {
    headers: { Authorization: "Bearer " + token, Accept: "application/json" }
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    let detail = body;
    try {
      const parsed = JSON.parse(body);
      detail = parsed.error?.message || body;
    } catch {}
    if (response.status === 401) {
      throw new Error("Google authorization expired or belongs to another account. Reload the extension and authorize again with the office account.");
    }
    if (response.status === 403) {
      throw new Error("Google Chat API access denied (403). The office account may lack access, Workspace admin approval may be required, or OAuth scopes may not be granted. Details: " + detail);
    }
    throw new Error("Google Chat API error (" + response.status + "): " + detail);
  }
  return response.json();
}

async function listAccessibleChatSpaces(token) {
  const spacesByName = new Map();
  let pageToken = "";
  let pageCount = 0;

  do {
    const data = await chatApi(token, "spaces", {
      pageSize: "1000",
      filter: 'spaceType = "SPACE" OR spaceType = "GROUP_CHAT"',
      pageToken
    });

    for (const space of data.spaces || []) {
      const name = String(space.name || "").trim();
      const displayName = String(space.displayName || "").trim();
      const spaceType = String(space.spaceType || space.type || "").trim().toUpperCase();
      if (!/^spaces\/[^/]+$/.test(name) || !displayName) continue;
      if (spaceType && !["SPACE", "GROUP_CHAT"].includes(spaceType)) continue;
      spacesByName.set(name, { name, displayName, spaceType: spaceType || "SPACE" });
    }

    pageToken = data.nextPageToken || "";
    pageCount += 1;
    if (pageCount >= 100 && pageToken) {
      throw new Error("Google Chat returned an unusually large group list. Please refresh and try again.");
    }
  } while (pageToken);

  return Array.from(spacesByName.values()).sort((a, b) =>
    a.displayName.localeCompare(b.displayName, undefined, { sensitivity: "base" })
  );
}

async function resolveCurrentChatSpace(spaces) {
  const saved = await getStoredChatSpace();
  if (saved.name) {
    const accessible = spaces.find((space) => space.name === saved.name);
    return accessible || {
      name: saved.name,
      displayName: saved.displayName || "Previously saved Google Chat group",
      spaceType: "",
      unavailable: true
    };
  }

  // Existing MailPilot versions cached only the SHIP PIC3 resource name.
  // Preserve that selection and migrate it to the explicit selected-group keys.
  const legacySpaceName = await getCachedSpaceName();
  if (legacySpaceName) {
    const legacyMatch = spaces.find((space) => space.name === legacySpaceName);
    const legacySpace = legacyMatch || {
      name: legacySpaceName,
      displayName: DEFAULT_TARGET_SPACE_NAME,
      spaceType: "",
      unavailable: true
    };
    await cacheSelectedChatSpace(legacySpace);
    return legacySpace;
  }

  // First-time installs retain the previous SHIP PIC3 default when it exists.
  const defaultSpace = spaces.find((space) =>
    String(space.displayName || "").trim().toLocaleUpperCase() === DEFAULT_TARGET_SPACE_NAME
  );
  if (defaultSpace) await cacheSelectedChatSpace(defaultSpace);
  return defaultSpace || null;
}

async function findTargetSpace(token) {
  const saved = await getStoredChatSpace();
  if (saved.name) {
    return {
      name: saved.name,
      displayName: saved.displayName || "selected Google Chat group"
    };
  }

  const legacySpaceName = await getCachedSpaceName();
  if (legacySpaceName) {
    const legacySpace = { name: legacySpaceName, displayName: DEFAULT_TARGET_SPACE_NAME };
    await cacheSelectedChatSpace(legacySpace);
    return legacySpace;
  }

  // Keep automatic SHIP PIC3 discovery for existing first-run users.
  const spaces = await listAccessibleChatSpaces(token);
  const defaultSpace = spaces.find((space) =>
    String(space.displayName || "").trim().toLocaleUpperCase() === DEFAULT_TARGET_SPACE_NAME
  );
  if (defaultSpace) await cacheSelectedChatSpace(defaultSpace);
  return defaultSpace || null;
}

async function saveAccessibleChatSpace(spaceName) {
  if (!/^spaces\/[^/]+$/.test(spaceName)) {
    throw new Error("Choose a valid Google Chat group from the loaded list.");
  }
  const token = await getOfficeAccountToken();
  const spaces = await listAccessibleChatSpaces(token);
  const selectedSpace = spaces.find((space) => space.name === spaceName);
  if (!selectedSpace) {
    throw new Error("That group is not available to the currently authorized Google account. Refresh the group list and choose an accessible group.");
  }
  await cacheSelectedChatSpace(selectedSpace);
  return selectedSpace;
}

function getStoredChatSpace() {
  return new Promise((resolve) => {
    if (!chrome.storage?.local) return resolve({ name: "", displayName: "" });
    chrome.storage.local.get([
      SELECTED_CHAT_SPACE_KEY,
      SELECTED_CHAT_SPACE_DISPLAY_NAME_KEY
    ], (items) => {
      if (chrome.runtime.lastError) return resolve({ name: "", displayName: "" });
      resolve({
        name: String(items?.[SELECTED_CHAT_SPACE_KEY] || ""),
        displayName: String(items?.[SELECTED_CHAT_SPACE_DISPLAY_NAME_KEY] || "")
      });
    });
  });
}

function getCachedSpaceName() {
  return new Promise((resolve) => {
    if (!chrome.storage?.local) return resolve("");
    chrome.storage.local.get(["shippicTargetSpaceName"], (items) => {
      if (chrome.runtime.lastError) return resolve("");
      resolve(String(items?.shippicTargetSpaceName || ""));
    });
  });
}

function cacheSelectedChatSpace(space) {
  return new Promise((resolve, reject) => {
    if (!chrome.storage?.local) {
      reject(new Error("Chrome extension storage is unavailable. Reload MailPilot and try again."));
      return;
    }
    chrome.storage.local.set({
      [SELECTED_CHAT_SPACE_KEY]: space.name,
      [SELECTED_CHAT_SPACE_DISPLAY_NAME_KEY]: space.displayName || "",
      // Keep the previous key in sync so older extension code can still read it.
      shippicTargetSpaceName: space.name
    }, () => {
      if (chrome.runtime.lastError) {
        reject(new Error("Could not save the selected Google Chat group: " + chrome.runtime.lastError.message));
      } else {
        resolve();
      }
    });
  });
}


function messageText(message) {
  return Array.from(new Set([
    message?.text,
    message?.formattedText,
    message?.argumentText
  ].map((value) => String(value || "").trim()).filter(Boolean))).join(" ")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function containsWaybill(message, waybill) {
  const text = messageText(message);
  return text.split(/\D+/).includes(waybill);
}

function extractWaybills(message) {
  const values = [];
  const pattern = /(?:^|\D)(\d{8,25})(?=\D|$)/g;
  const text = messageText(message);
  let match;
  while ((match = pattern.exec(text)) !== null) values.push(match[1]);
  return values;
}

function hasDifferentWaybill(message, targetWaybill) {
  return extractWaybills(message).some((value) => value !== targetWaybill);
}

function hasAnyWaybill(message) {
  return extractWaybills(message).length > 0;
}

function imageAttachments(message) {
  // Google Chat REST Message schema uses "attachment" (singular array).
  // Accept "attachments" too for compatibility with older/mock payloads.
  const attachments = [
    ...(Array.isArray(message.attachment) ? message.attachment : []),
    ...(Array.isArray(message.attachments) ? message.attachments : [])
  ];

  return attachments.filter((item) => {
    const contentType = String(item.contentType || "").toLowerCase();
    const fileName = String(item.contentName || "").toLowerCase();
    const looksLikeImage = contentType.startsWith("image/") ||
      /\.(jpe?g|png|gif|webp|bmp|heic|heif)$/i.test(fileName);

    return looksLikeImage && Boolean(
      item.attachmentDataRef?.resourceName ||
      item.driveDataRef?.driveFileId
    );
  });
}

// Backward-compatible singular helper.
function imageAttachment(message) {
  return imageAttachments(message)[0] || null;
}

async function downloadMessageImage(token, attachment) {
  let response;
  const chatResourceName = attachment.attachmentDataRef?.resourceName;
  const driveFileId = attachment.driveDataRef?.driveFileId;

  if (chatResourceName) {
    // Google Chat media.download accepts /v1/media/{+resourceName}?alt=media.
    const encodedResourceName = chatResourceName.split("/").map(encodeURIComponent).join("/");
    response = await fetch("https://chat.googleapis.com/v1/media/" + encodedResourceName + "?alt=media", {
      headers: { Authorization: "Bearer " + token, Accept: "*/*" }
    });
  } else if (driveFileId) {
    // Drive attachments are not downloadable through Chat media.download.
    const driveUrl = new URL("https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(driveFileId));
    driveUrl.searchParams.set("alt", "media");
    driveUrl.searchParams.set("supportsAllDrives", "true");
    response = await fetch(driveUrl, {
      headers: { Authorization: "Bearer " + token, Accept: "*/*" }
    });
  } else {
    throw new Error("The image attachment has no downloadable Chat or Drive file reference. Attachment: " + (attachment.name || "unknown"));
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    if (response.status === 401) throw new Error("Google authorization expired while downloading the photo. Reload the extension and authorize again.");
    if (response.status === 403 && driveFileId) throw new Error("Google Drive denied access to the photo (403). Confirm the office account can open the file, Google Drive API is enabled, and the extension was re-authorized with drive.readonly scope.");
    throw new Error("Google could not download the matched image (" + response.status + "). " + detail.slice(0, 300));
  }

  const blob = await response.blob();
  const contentType = (blob.type && blob.type !== "application/octet-stream")
    ? blob.type
    : (attachment.contentType || "application/octet-stream");

  if (!contentType.toLowerCase().startsWith("image/")) {
    throw new Error("The matched attachment is not an image (" + contentType + ").");
  }
  if (!blob.size) throw new Error("Google returned an empty image file.");
  if (blob.size > MAX_IMAGE_BYTES) {
    throw new Error("Shipment photo exceeds the 12 MB website transfer limit.");
  }
  return blobToDataUrl(blob, contentType);
}

async function blobToDataUrl(blob, contentType) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const chunkSize = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return "data:" + contentType + ";base64," + btoa(binary);
}


const MAX_DRAFT_IMAGE_BYTES = 15 * 1024 * 1024;

async function createGmailDraft(payload) {
  const subject = String(payload.subject || "").replace(/[\r\n]+/g, " ").trim();
  const htmlBody = String(payload.htmlBody || "");
  if (!subject) throw new Error("Email subject is empty. Set a Subject Format before generating the draft.");
  if (!htmlBody || !htmlBody.includes("<html")) throw new Error("Email body is empty or invalid. Check the saved Email Body Format.");
  if (/\{\{\s*(SHIPMENT_TABLE|SHIPMENT_IMAGES)\s*\}\}/i.test(htmlBody)) {
    throw new Error("The email body still contains an unfilled shipment placeholder. Add the Excel workbook and fetch shipment images first.");
  }

  const ccRecipients = normalizeCcRecipients(payload.cc);
  const rawMessage = buildGmailMimeMessage(subject, htmlBody, ccRecipients);
  const token = await getOfficeAccountToken();
  const response = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/drafts", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: JSON.stringify({ message: { raw: rawMessage } })
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    let detail = body;
    try { detail = JSON.parse(body).error?.message || body; } catch {}
    if (response.status === 401) {
      throw new Error("Gmail authorization expired. Reload the MailPilot extension and authorize Gmail Compose permission again.");
    }
    if (response.status === 403) {
      throw new Error("Gmail permission denied (403). Enable Gmail API and add https://www.googleapis.com/auth/gmail.compose in Google Auth Platform → Data Access. Then reload and re-authorize the extension. " + detail);
    }
    if (response.status === 400 && /recipient|address|to:/i.test(detail)) {
      throw new Error("Gmail rejected the draft because it needs a recipient. The recipient field must be supplied or added before draft creation in this account.");
    }
    throw new Error("Gmail draft creation failed (" + response.status + "): " + detail);
  }

  const draft = await response.json();
  if (!draft.id) throw new Error("Gmail returned success but did not provide a Draft ID.");

  // Confirm Gmail retained CC in the parsed draft, instead of assuming that
  // the MIME header alone was sufficient.
  const savedCcRecipients = await readDraftCcRecipients(token, draft.id);
  const ccVerified = savedCcRecipients === null
    ? null
    : ccRecipients.length === savedCcRecipients.length &&
      ccRecipients.every((email) => savedCcRecipients.some((saved) => saved.toLowerCase() === email.toLowerCase()));

  // Keep a stable fallback URL for the dashboard link. The extension first
  // loads Gmail, then navigates to the draft inside the already-running Gmail app.
  const draftUrl = "https://mail.google.com/mail/u/0/#drafts/" + encodeURIComponent(draft.id);
  let composerOpened = false;
  try {
    composerOpened = await openGmailDraftInComposer(draft.id);
  } catch {
    try {
      await chrome.tabs.create({ url: draftUrl, active: true });
    } catch {
      // The draft is already saved and remains available in Gmail Drafts.
    }
  }

  return {
    id: draft.id,
    messageId: draft.message?.id || "",
    threadId: draft.message?.threadId || "",
    url: draftUrl,
    subject,
    ccRecipients,
    ccVerified,
    composerOpened
  };
}

async function openGmailDraftInComposer(draftId) {
  const draftsUrl = "https://mail.google.com/mail/u/0/#drafts";
  const directDraftUrl = "https://mail.google.com/mail/u/0/#drafts/" + encodeURIComponent(draftId);
  const tab = await chrome.tabs.create({ url: draftsUrl, active: true });
  if (!tab?.id) throw new Error("Gmail tab could not be opened.");

  try {
    await waitForTabComplete(tab.id);
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: "MAIN",
      func: (id) => {
        // Changing the hash after Gmail has loaded triggers its in-app draft
        // composer handler; a direct external deep link only opens the list.
        window.setTimeout(() => {
          window.location.hash = "drafts/" + encodeURIComponent(id);
        }, 800);
      },
      args: [String(draftId)]
    });
    return true;
  } catch {
    // Preserve access to the saved draft if Gmail changes its internal route.
    try {
      await chrome.tabs.update(tab.id, { url: directDraftUrl });
    } catch {}
    return false;
  }
}

function waitForTabComplete(tabId) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timeoutId;

    const finish = (error) => {
      if (settled) return;
      settled = true;
      if (timeoutId) clearTimeout(timeoutId);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      if (error) reject(error);
      else resolve();
    };

    const onUpdated = (updatedTabId, changeInfo) => {
      if (updatedTabId === tabId && changeInfo.status === "complete") finish();
    };

    chrome.tabs.onUpdated.addListener(onUpdated);
    timeoutId = setTimeout(
      () => finish(new Error("Gmail did not finish loading before the draft could be opened.")),
      20000
    );

    chrome.tabs.get(tabId, (currentTab) => {
      if (chrome.runtime.lastError) {
        finish(new Error("Could not check Gmail tab status: " + chrome.runtime.lastError.message));
      } else if (currentTab?.status === "complete") {
        finish();
      }
    });
  });
}

async function readDraftCcRecipients(token, draftId) {
  try {
    const response = await fetch(
      "https://gmail.googleapis.com/gmail/v1/users/me/drafts/" + encodeURIComponent(draftId) + "?format=full",
      {
        headers: {
          Authorization: "Bearer " + token,
          Accept: "application/json"
        }
      }
    );
    if (!response.ok) return null;

    const savedDraft = await response.json();
    const headers = savedDraft.message?.payload?.headers || [];
    const ccHeader = headers.find((header) => String(header.name || "").toLowerCase() === "cc");
    if (!ccHeader?.value) return [];

    const addresses = String(ccHeader.value).match(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || [];
    return normalizeCcRecipients(addresses);
  } catch {
    // Draft creation should still succeed if Gmail's follow-up verification is unavailable.
    return null;
  }
}

function normalizeCcRecipients(value) {
  const recipients = Array.isArray(value) ? value : value == null || value === "" ? [] : [value];
  const unique = [];

  for (const recipient of recipients) {
    const enteredValue = String(recipient ?? "").trim();
    if (!enteredValue) continue;
    // Accept plain addresses and contacts copied as Name <email>.
    const bracketedAddress = enteredValue.match(/<\s*([^<>]+?)\s*>/);
    const email = (bracketedAddress ? bracketedAddress[1] : enteredValue).trim();
    if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)) {
      throw new Error("Invalid default CC email address: " + enteredValue);
    }
    if (!unique.some((existing) => existing.toLowerCase() === email.toLowerCase())) {
      unique.push(email);
    }
  }

  return unique;
}

async function sendGmailEmail(payload) {
  const subject = String(payload.subject || "").replace(/[\r\n]+/g, " ").trim();
  const htmlBody = String(payload.htmlBody || "");
  if (!subject) throw new Error("Email subject is empty.");
  if (!htmlBody || !/<html[\s>]/i.test(htmlBody)) throw new Error("Email body is empty or invalid.");
  if (/\{\{\s*(SHIPMENT_TABLE|SHIPMENT_IMAGES)\s*\}\}/i.test(htmlBody)) {
    throw new Error("The email still contains an unfilled shipment placeholder. Complete the shipment preview before sending.");
  }

  const toRecipients = normalizeEmailRecipients(payload.to, "To");
  if (!toRecipients.length) throw new Error("Enter at least one valid To email address.");
  const ccRecipients = normalizeCcRecipients(payload.cc)
    .filter((email) => !toRecipients.some((to) => to.toLowerCase() === email.toLowerCase()));

  const rawMessage = buildGmailMimeMessage(subject, htmlBody, ccRecipients, toRecipients);
  const token = await getOfficeAccountToken();
  const response = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: JSON.stringify({ raw: rawMessage })
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    let detail = body;
    try { detail = JSON.parse(body).error?.message || body; } catch {}
    if (response.status === 401) {
      throw new Error("Gmail authorization expired. Reload the MailPilot extension and authorize Gmail Compose permission again.");
    }
    if (response.status === 403) {
      throw new Error("Gmail denied direct sending (403). Confirm Gmail API is enabled and the extension has the gmail.compose permission. " + detail);
    }
    if (response.status === 400 && /recipient|address|to:/i.test(detail)) {
      throw new Error("Gmail rejected the recipient address. Check the To email ID and try again. " + detail);
    }
    throw new Error("Gmail could not send this email (" + response.status + "): " + detail);
  }

  const sentMessage = await response.json();
  if (!sentMessage?.id) {
    throw new Error("Gmail did not confirm that the message was sent. Check the Gmail Sent folder before retrying.");
  }

  return {
    id: sentMessage.id,
    threadId: sentMessage.threadId || "",
    subject,
    toRecipients,
    ccRecipients,
    sentUrl: "https://mail.google.com/mail/u/0/#sent/" + encodeURIComponent(sentMessage.id)
  };
}

function normalizeEmailRecipients(value, fieldLabel = "recipient") {
  const entries = Array.isArray(value)
    ? value
    : String(value ?? "").split(/[\n,;]+/);
  const unique = [];

  for (const entry of entries) {
    const enteredValue = String(entry ?? "").trim();
    if (!enteredValue) continue;
    const bracketedAddress = enteredValue.match(/<\s*([^<>]+?)\s*>/);
    const email = (bracketedAddress ? bracketedAddress[1] : enteredValue).trim();
    if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)) {
      throw new Error("Invalid " + fieldLabel + " email address: " + enteredValue);
    }
    if (!unique.some((existing) => existing.toLowerCase() === email.toLowerCase())) {
      unique.push(email);
    }
  }

  return unique;
}

function buildGmailMimeMessage(subject, htmlBody, ccRecipients = [], toRecipients = []) {
  const cc = normalizeCcRecipients(ccRecipients);
  const to = normalizeEmailRecipients(toRecipients, "To");
  let html = htmlBody;
  const inlineImages = [];
  let totalImageBytes = 0;
  let imageNumber = 0;

  html = html.replace(/src=(["'])data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=]+)\1/gi,
    (_match, quote, mimeType, base64) => {
      const padding = (base64.match(/=*$/) || [""])[0].length;
      const byteLength = Math.floor(base64.length * 3 / 4) - padding;
      totalImageBytes += byteLength;
      if (totalImageBytes > MAX_DRAFT_IMAGE_BYTES) {
        throw new Error("The selected shipment photos exceed the safe Gmail draft limit (18 MB before MIME encoding). Split the workbook into smaller batches and generate separate drafts.");
      }

      imageNumber += 1;
      const contentId = "shippic-image-" + imageNumber + "@mail-automation";
      const extension = mimeType.toLowerCase() === "image/png" ? "png"
        : mimeType.toLowerCase() === "image/webp" ? "webp"
        : mimeType.toLowerCase() === "image/gif" ? "gif"
        : "jpg";
      const filename = "shipment-photo-" + imageNumber + "." + extension;

      inlineImages.push({ contentId, mimeType: mimeType.toLowerCase(), base64, filename });
      return "src=" + quote + "cid:" + contentId + quote;
    });

  const relatedBoundary = "shippic_related_" + Date.now() + "_" + Math.random().toString(36).slice(2);
  const alternativeBoundary = "shippic_alternative_" + Date.now() + "_" + Math.random().toString(36).slice(2);
  const plainText = htmlToPlainText(html);
  const parts = [
    "MIME-Version: 1.0",
    "Subject: " + encodeMimeHeader(subject),
    ...(to.length ? ["To: " + to.map((email) => "<" + email + ">").join(", ")] : []),
    ...(cc.length ? ["Cc: " + cc.map((email) => "<" + email + ">").join(", ")] : []),
    "Content-Type: multipart/related; boundary=\"" + relatedBoundary + "\"",
    "",
    "--" + relatedBoundary,
    "Content-Type: multipart/alternative; boundary=\"" + alternativeBoundary + "\"",
    "",
    "--" + alternativeBoundary,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    wrapBase64(encodeUtf8Base64(plainText)),
    "--" + alternativeBoundary,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    wrapBase64(encodeUtf8Base64(html)),
    "--" + alternativeBoundary + "--"
  ];

  for (const image of inlineImages) {
    parts.push(
      "--" + relatedBoundary,
      "Content-Type: " + image.mimeType + "; name=\"" + image.filename + "\"",
      "Content-Transfer-Encoding: base64",
      "Content-ID: <" + image.contentId + ">",
      "Content-Disposition: inline; filename=\"" + image.filename + "\"",
      "",
      wrapBase64(image.base64)
    );
  }
  parts.push("--" + relatedBoundary + "--", "");

  return encodeUtf8Base64(parts.join("\r\n"))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function htmlToPlainText(html) {
  return String(html)
    .replace(/<img\b[^>]*alt=(["'])(.*?)\1[^>]*>/gi, "\n[$2]\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|h[1-6]|li|table)>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function encodeMimeHeader(value) {
  return "=?UTF-8?B?" + encodeUtf8Base64(String(value)) + "?=";
}

function encodeUtf8Base64(value) {
  const bytes = new TextEncoder().encode(String(value));
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function wrapBase64(value) {
  return String(value).match(/.{1,76}/g)?.join("\r\n") || "";
}
