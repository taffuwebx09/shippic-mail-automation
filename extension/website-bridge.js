window.addEventListener("message", (event) => {
  if (event.source !== window || event.origin !== window.location.origin) return;
  const data = event.data;
  if (!data || data.source !== "shippic-web") return;

  if (data.type === "PING_EXTENSION") {
    window.postMessage({ source: "shippic-extension", type: "EXTENSION_READY", extensionVersion: chrome.runtime.getManifest().version }, window.location.origin);
    return;
  }

  if (data.type === "LIST_CHAT_SPACES") {
    chrome.runtime.sendMessage({ type: "LIST_CHAT_SPACES" }, (response) => {
      if (chrome.runtime.lastError || response?.error) {
        window.postMessage({
          source: "shippic-extension",
          type: "CHAT_SPACES_ERROR",
          message: response?.error || chrome.runtime.lastError?.message || "Could not load accessible Google Chat groups."
        }, window.location.origin);
        return;
      }
      window.postMessage({
        source: "shippic-extension",
        type: "CHAT_SPACES_LIST",
        spaces: response?.spaces || [],
        selectedSpace: response?.selectedSpace || null
      }, window.location.origin);
    });
    return;
  }

  if (data.type === "SAVE_CHAT_SPACE" && typeof data.spaceName === "string") {
    chrome.runtime.sendMessage({ type: "SAVE_CHAT_SPACE", spaceName: data.spaceName }, (response) => {
      if (chrome.runtime.lastError || response?.error || !response?.space?.name) {
        window.postMessage({
          source: "shippic-extension",
          type: "CHAT_SPACE_SAVE_ERROR",
          message: response?.error || chrome.runtime.lastError?.message || "Could not save the selected Google Chat group."
        }, window.location.origin);
        return;
      }
      window.postMessage({
        source: "shippic-extension",
        type: "CHAT_SPACE_SAVED",
        space: response.space
      }, window.location.origin);
    });
    return;
  }

  if (data.type === "OPEN_GMAIL_DRAFT" && typeof data.draftId === "string" && data.draftId.trim()) {
    chrome.runtime.sendMessage({ type: "OPEN_GMAIL_DRAFT", draftId: data.draftId }, (response) => {
      if (chrome.runtime.lastError || response?.error || response?.opened === false) {
        window.postMessage({
          source: "shippic-extension",
          type: "GMAIL_DRAFT_OPEN_ERROR",
          message: response?.error || chrome.runtime.lastError?.message || "Gmail opened the Drafts folder, but could not focus the selected compose window."
        }, window.location.origin);
      } else {
        window.postMessage({ source: "shippic-extension", type: "GMAIL_DRAFT_OPENED" }, window.location.origin);
      }
    });
    return;
  }

  if (data.type === "SEND_GMAIL_EMAIL" && data.payload && typeof data.payload === "object") {
    window.postMessage({ source: "shippic-extension", type: "GMAIL_SEND_STARTED" }, window.location.origin);
    try {
      chrome.runtime.sendMessage({ type: "SEND_GMAIL_EMAIL", payload: data.payload }, (response) => {
        if (chrome.runtime.lastError) {
          window.postMessage({
            source: "shippic-extension",
            type: "GMAIL_SEND_ERROR",
            message: "Extension connection failed: " + chrome.runtime.lastError.message + ". Reload the extension and website."
          }, window.location.origin);
        } else if (response?.email?.id) {
          window.postMessage({
            source: "shippic-extension",
            type: "GMAIL_EMAIL_SENT",
            email: response.email
          }, window.location.origin);
        } else {
          window.postMessage({
            source: "shippic-extension",
            type: "GMAIL_SEND_ERROR",
            message: response?.error || "Gmail did not confirm that the email was sent."
          }, window.location.origin);
        }
      });
    } catch {
      window.postMessage({
        source: "shippic-extension",
        type: "GMAIL_SEND_ERROR",
        message: "The extension context was refreshed. Reload the website tab and try again."
      }, window.location.origin);
    }
    return;
  }

  if (data.type === "CREATE_GMAIL_DRAFT" && data.payload && typeof data.payload === "object") {
    window.postMessage({ source: "shippic-extension", type: "GMAIL_DRAFT_STARTED" }, window.location.origin);
    try {
      chrome.runtime.sendMessage({ type: "CREATE_GMAIL_DRAFT", payload: data.payload }, (response) => {
        if (chrome.runtime.lastError) {
          window.postMessage({
            source: "shippic-extension",
            type: "GMAIL_DRAFT_ERROR",
            message: "Extension connection failed: " + chrome.runtime.lastError.message + ". Reload the extension and website."
          }, window.location.origin);
        } else if (response?.draft?.id) {
          window.postMessage({
            source: "shippic-extension",
            type: "GMAIL_DRAFT_CREATED",
            draft: response.draft
          }, window.location.origin);
        } else {
          window.postMessage({
            source: "shippic-extension",
            type: "GMAIL_DRAFT_ERROR",
            message: response?.error || "Gmail did not return a draft. Check Gmail API and OAuth permissions."
          }, window.location.origin);
        }
      });
    } catch {
      window.postMessage({
        source: "shippic-extension",
        type: "GMAIL_DRAFT_ERROR",
        message: "The extension was refreshed. Reload this website tab and try again."
      }, window.location.origin);
    }
    return;
  }

  if (data.type === "SEARCH_WAYBILL" && /^\d{8,25}$/.test(data.waybill || "")) {
    window.postMessage({ source: "shippic-extension", type: "SEARCH_STARTED", waybill: data.waybill }, window.location.origin);
    try {
      chrome.runtime.sendMessage({
        type: "SEARCH_WAYBILL",
        waybill: data.waybill,
        chatUrl: "https://chat.google.com/app/chat/AAAA88R6rOc"
      }, (response) => {
      if (chrome.runtime.lastError) {
        window.postMessage({ source: "shippic-extension", type: "SEARCH_ERROR", waybill: data.waybill, message: "Extension connection failed: " + chrome.runtime.lastError.message + ". Reload this website tab after reloading the extension." }, window.location.origin);
      } else if (response?.result?.imageDataUrl) {
        const requestedWaybill = String(data.waybill || "").trim();
        const matchedWaybill = String(response.result.waybill || "").trim();
        if (!requestedWaybill || matchedWaybill !== requestedWaybill) {
          window.postMessage({
            source: "shippic-extension",
            type: "SEARCH_ERROR",
            waybill: requestedWaybill,
            message: "Image lookup identity check failed. No photo was attached because the returned Waybill did not match the requested Waybill."
          }, window.location.origin);
          return;
        }
        window.postMessage({
          source: "shippic-extension",
          type: "SEARCH_RESULT",
          waybill: matchedWaybill,
          imageDataUrls: response.result.imageDataUrls || (response.result.imageDataUrl ? [response.result.imageDataUrl] : []),
          imageDataUrl: response.result.imageDataUrl,
          message: response.result.message,
          durationMs: response.result.durationMs
        }, window.location.origin);
      } else if (response?.error) {
        window.postMessage({ source: "shippic-extension", type: "SEARCH_ERROR", waybill: data.waybill, message: response.error }, window.location.origin);
      } else {
        window.postMessage({ source: "shippic-extension", type: "SEARCH_ERROR", waybill: data.waybill, message: "The extension returned an empty response. Inspect the MailPilot service worker in chrome://extensions, then reload this website tab." }, window.location.origin);
      }
      });
    } catch (error) {
      window.postMessage({
        source: "shippic-extension",
        type: "SEARCH_ERROR",
        waybill: data.waybill,
        message: "Extension context was refreshed while this tab was open. Reload this website tab and retry."
      }, window.location.origin);
    }
  }
});

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "SHIP_PIC_RESULT") {
    window.postMessage({ source: "shippic-extension", type: "SEARCH_RESULT", waybill: message.waybill, imageDataUrls: message.imageDataUrls || (message.imageDataUrl ? [message.imageDataUrl] : []), imageDataUrl: message.imageDataUrl, message: message.message }, window.location.origin);
  } else if (message?.type === "SHIP_PIC_ERROR") {
    window.postMessage({ source: "shippic-extension", type: "SEARCH_ERROR", waybill: message.waybill, message: message.message }, window.location.origin);
  }
});
