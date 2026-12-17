import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { URL } from "node:url";
import { Blob } from "node:buffer";

const source = readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");

function loadBackground(fetchImpl = async () => { throw new Error("Unexpected fetch"); }, initialStorage = {}) {
  const storageData = { ...initialStorage };
  const context = {
    chrome: {
      runtime: { onMessage: { addListener() {} }, lastError: null },
      identity: { getAuthToken: (_options, callback) => callback("test-token") },
      storage: {
        local: {
          get: (keys, callback) => {
            const requested = Array.isArray(keys) ? keys : [keys];
            const result = {};
            for (const key of requested) {
              if (Object.hasOwn(storageData, key)) result[key] = storageData[key];
            }
            callback(result);
          },
          set: (values, callback) => {
            Object.assign(storageData, values);
            callback?.();
          }
        }
      }
    },
    URL,
    Blob,
    Uint8Array,
    btoa,
    TextEncoder,
    tabs: { create: async () => ({ id: 1 }) },
    fetch: fetchImpl
  };
  vm.createContext(context);
  vm.runInContext(source + `
    globalThis.__test = {
      imageAttachment,
      imageAttachments,
      findFollowingImagesInSpace,
      containsWaybill,
      findFollowingImageInSpace,
      hasDifferentWaybill,
      hasAnyWaybill,
      blobToDataUrl,
      downloadMessageImage,
      lookupShipmentPhoto,
      findTargetSpace,
      listAccessibleChatSpaces,
      resolveCurrentChatSpace,
      saveAccessibleChatSpace,
      buildGmailMimeMessage,
      htmlToPlainText,
      createGmailDraft,
      sendGmailEmail,
      normalizeEmailRecipients
    };
  `, context);
  return { ...context.__test, storageData };
}

const targetWaybill = "14931338241691";
const uploadedImage = {
  name: "spaces/ship-pic3/messages/photo-1/attachments/abc",
  contentType: "image/jpeg",
  contentName: "shipment.jpg",
  source: "UPLOADED_CONTENT",
  attachmentDataRef: { resourceName: "spaces/ship-pic3/messages/photo-1/attachments/abc" }
};

test("detects Google Chat's singular attachment array", () => {
  const api = loadBackground();
  const message = { attachment: [uploadedImage] };
  assert.equal(api.imageAttachment(message).name, uploadedImage.name);
});

test("accepts legacy plural attachment payload too", () => {
  const api = loadBackground();
  const message = { attachments: [uploadedImage] };
  assert.equal(api.imageAttachment(message).name, uploadedImage.name);
});

test("does not treat non-image files as shipment photos", () => {
  const api = loadBackground();
  const file = { contentType: "application/pdf", contentName: "proof.pdf",
    attachmentDataRef: { resourceName: "spaces/test/messages/a/attachments/b" } };
  assert.equal(api.imageAttachment({ attachment: [file] }), null);
});

test("matches the exact waybill across Google Chat text fields, not a longer digit string", () => {
  const api = loadBackground();
  assert.equal(api.containsWaybill({ text: "Shipment " + targetWaybill }, targetWaybill), true);
  assert.equal(api.containsWaybill({ text: "Shipment 1" + targetWaybill }, targetWaybill), false);
  assert.equal(api.containsWaybill({ text: "Photo attached", formattedText: "Shipment " + targetWaybill }, targetWaybill), true);
  assert.equal(api.hasAnyWaybill({ formattedText: "Next shipment 98765432101234" }), true);
});

test("finds an image in a later message that repeats the same waybill", async () => {
  const urls = [];
  const api = loadBackground(async (input) => {
    urls.push(new URL(input));
    return { ok: true, json: async () => ({
      messages: [{ name: "photo-message", createTime: "2026-11-10T01:00:01Z",
        text: "Photo for " + targetWaybill, attachment: [uploadedImage] }]
    }) };
  });
  const result = await api.findFollowingImageInSpace("token", "spaces/test",
    { name: "waybill-message", createTime: "2026-11-10T01:00:00Z" }, targetWaybill);
  assert.equal(result.name, uploadedImage.name);
  assert.equal(urls.length, 1);
  assert.equal(urls[0].searchParams.has("orderBy"), false);
  assert.equal(urls[0].searchParams.get("filter"), 'createTime > "2026-11-10T01:00:00Z"');
  assert.equal(urls[0].searchParams.get("pageSize"), "100");
});

test("stops before a different waybill, even if that message has an image", async () => {
  const api = loadBackground(async () => ({ ok: true, json: async () => ({
    messages: [
      { name: "next-waybill", createTime: "2026-11-10T01:00:01Z", text: "Shipment 98765432101234", attachment: [uploadedImage] },
      { name: "later-photo", createTime: "2026-11-10T01:00:02Z", text: "", attachment: [uploadedImage] }
    ]
  }) }));
  const result = await api.findFollowingImageInSpace("token", "spaces/test",
    { name: "waybill-message", createTime: "2026-11-10T01:00:00Z" }, targetWaybill);
  assert.equal(result, null);
});

test("converts downloaded image bytes to a data URL without FileReader", async () => {
  const api = loadBackground();
  const dataUrl = await api.blobToDataUrl(new Blob([new Uint8Array([0, 1, 2, 3])]), "image/jpeg");
  assert.equal(dataUrl, "data:image/jpeg;base64,AAECAw==");
});

test("downloads an uploaded Chat image through the Chat media endpoint", async () => {
  let requestUrl = "";
  const api = loadBackground(async (input) => {
    requestUrl = String(input);
    return { ok: true, blob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: "image/jpeg" }) };
  });
  const result = await api.downloadMessageImage("token", uploadedImage);
  assert.ok(requestUrl.startsWith("https://chat.googleapis.com/v1/media/"));
  assert.equal(result, "data:image/jpeg;base64,AQID");
});

test("background no longer sends the rejected ASC orderBy argument", () => {
  assert.equal(source.includes('orderBy: "ASC"'), false);
});


test("runs the complete lookup and returns the downloaded Chat photo", async () => {
  const requests = [];
  const api = loadBackground(async (input, options = {}) => {
    const url = new URL(input);
    requests.push({ url, method: options.method || "GET", body: options.body });

    if (url.pathname === "/v1/spaces") {
      return { ok: true, json: async () => ({ spaces: [{ name: "spaces/ship-pic3", displayName: "SHIP PIC3" }] }) };
    }
    if (url.pathname === "/v1/spaces/-/messages:search") {
      return { ok: true, json: async () => ({ results: [{
        message: { name: "spaces/ship-pic3/messages/waybill-1", createTime: "2026-11-10T01:00:00.123456Z", text: targetWaybill }
      }] }) };
    }
    if (url.pathname === "/v1/spaces/ship-pic3/messages/waybill-1") {
      return { ok: true, json: async () => ({
        name: "spaces/ship-pic3/messages/waybill-1",
        createTime: "2026-11-10T01:00:00.123456Z",
        text: targetWaybill,
        attachment: []
      }) };
    }
    if (url.pathname === "/v1/spaces/ship-pic3/messages") {
      return { ok: true, json: async () => ({ messages: [{
        name: "spaces/ship-pic3/messages/photo-1",
        createTime: "2026-11-10T01:00:01.123456Z",
        text: "",
        attachment: [uploadedImage]
      }] }) };
    }
    if (url.pathname.startsWith("/v1/media/")) {
      return { ok: true, blob: async () => new Blob([new Uint8Array([9, 8, 7])], { type: "image/jpeg" }) };
    }
    throw new Error("Unexpected request: " + url.toString());
  });

  const result = await api.lookupShipmentPhoto(targetWaybill);
  assert.equal(result.waybill, targetWaybill);
  assert.equal(result.imageDataUrl, "data:image/jpeg;base64,CQgH");
  assert.equal(requests.some((r) => r.url.searchParams.has("orderBy")), false);
  assert.ok(requests.some((r) => r.url.pathname === "/v1/spaces/-/messages:search"));
  assert.equal(requests.some((r) => r.url.pathname.endsWith("/messages/waybill-1")), false, "full search result must avoid a redundant message GET");
  assert.ok(requests.some((r) => r.url.pathname === "/v1/media/spaces/ship-pic3/messages/photo-1/attachments/abc"));
});

test("stops when a message contains the target and a different waybill", async () => {
  const api = loadBackground();
  assert.equal(api.hasDifferentWaybill({ text: targetWaybill + " and 98765432101234" }, targetWaybill), true);
});


test("space lookup uses a cached SHIP PIC3 resource without another API request", async () => {
  let calls = 0;
  const context = {
    chrome: {
      runtime: { onMessage: { addListener() {} }, lastError: null },
      storage: { local: {
        get: (_keys, callback) => callback({ shippicTargetSpaceName: "spaces/cached-space" }),
        set: (_values, callback) => callback?.()
      } }
    },
    URL,
    fetch: async () => { calls++; throw new Error("Should not call API when cache exists"); },
    Blob, Uint8Array, btoa
  };
  vm.createContext(context);
  vm.runInContext(source + `
    globalThis.__cachedSpaceTest = findTargetSpace;
  `, context);
  const cached = await context.__cachedSpaceTest("test-token");
  assert.equal(cached.name, "spaces/cached-space");
  assert.equal(calls, 0);
});


test("collects at most two photos when one Chat message has four image attachments", async () => {
  const api = loadBackground();
  const four = [1,2,3,4].map((n) => ({
    ...uploadedImage,
    name: "attachment-" + n,
    contentName: "shipment-" + n + ".jpg",
    attachmentDataRef: { resourceName: "spaces/ship-pic3/messages/photo/attachments/" + n }
  }));
  const images = api.imageAttachments({ attachment: four });
  assert.equal(images.length, 4);
  assert.equal(images[0].name, "attachment-1");
  assert.equal(images[1].name, "attachment-2");
});

test("uses only the first unlabelled photo message so a later shipment image cannot be borrowed", async () => {
  const api = loadBackground(async () => ({ ok: true, json: async () => ({ messages: [
    { name: "photo-one", createTime: "2026-11-10T01:00:01Z", text: "", attachment: [{ ...uploadedImage, name: "one",
      attachmentDataRef: { resourceName: "spaces/s/messages/m/attachments/one" } }] },
    { name: "photo-two", createTime: "2026-11-10T01:00:02Z", text: "", attachment: [{ ...uploadedImage, name: "two",
      attachmentDataRef: { resourceName: "spaces/s/messages/m/attachments/two" } }] },
    { name: "next-awb", createTime: "2026-11-10T01:00:03Z", text: "98765432101234", attachment: [{ ...uploadedImage, name: "three" }] }
  ] }) }));
  const found = await api.findFollowingImagesInSpace("token", "spaces/s",
    { name: "awb", createTime: "2026-11-10T01:00:00Z" }, targetWaybill);
  assert.equal(found.length, 1);
  assert.equal(found[0].name, "one");
});

test("allows two separate photos only when both belong to the exact same Chat thread", async () => {
  const threadName = "spaces/s/threads/awb-thread";
  const api = loadBackground(async () => ({ ok: true, json: async () => ({ messages: [
    { name: "photo-one", createTime: "2026-11-10T01:00:01Z", thread: { name: threadName }, text: "", attachment: [{ ...uploadedImage, name: "one",
      attachmentDataRef: { resourceName: "spaces/s/messages/m/attachments/one" } }] },
    { name: "photo-two", createTime: "2026-11-10T01:00:02Z", thread: { name: threadName }, text: "", attachment: [{ ...uploadedImage, name: "two",
      attachmentDataRef: { resourceName: "spaces/s/messages/m/attachments/two" } }] },
    { name: "next-awb", createTime: "2026-11-10T01:00:03Z", text: "98765432101234", attachment: [{ ...uploadedImage, name: "three" }] }
  ] }) }));
  const found = await api.findFollowingImagesInSpace("token", "spaces/s",
    { name: "awb", createTime: "2026-11-10T01:00:00Z", thread: { name: threadName } }, targetWaybill);
  assert.equal(found.length, 2);
  assert.equal(found[0].name, "one");
  assert.equal(found[1].name, "two");
});

test("does not treat a repeated same-waybill reference as a different-waybill boundary", async () => {
  const api = loadBackground(async () => ({ ok: true, json: async () => ({ messages: [
    { name: "repeat-awb", createTime: "2026-11-10T01:00:01Z", text: "Check " + targetWaybill, attachment: [] },
    { name: "photo", createTime: "2026-11-10T01:00:02Z", text: "", attachment: [uploadedImage] }
  ] }) }));
  const found = await api.findFollowingImagesInSpace("token", "spaces/s",
    { name: "awb", createTime: "2026-11-10T01:00:00Z" }, targetWaybill);
  assert.equal(found.length, 1);
  assert.equal(found[0].name, uploadedImage.name);
});

test("keeps the existing singular image helper backward-compatible", () => {
  const api = loadBackground();
  assert.equal(api.imageAttachment({ attachment: [uploadedImage] }).name, uploadedImage.name);
});


test("full lookup downloads and returns only two photos when the waybill message has four", async () => {
  const requests = [];
  const four = [1, 2, 3, 4].map((n) => ({
    ...uploadedImage,
    name: "attachment-" + n,
    contentName: "shipment-" + n + ".jpg",
    attachmentDataRef: { resourceName: "spaces/ship-pic3/messages/waybill-1/attachments/" + n }
  }));
  const api = loadBackground(async (input) => {
    const url = new URL(input);
    requests.push(url);
    if (url.pathname === "/v1/spaces") {
      return { ok: true, json: async () => ({ spaces: [{ name: "spaces/ship-pic3", displayName: "SHIP PIC3" }] }) };
    }
    if (url.pathname === "/v1/spaces/-/messages:search") {
      return { ok: true, json: async () => ({ results: [{
        message: {
          name: "spaces/ship-pic3/messages/waybill-1",
          createTime: "2026-11-10T01:00:00Z",
          text: targetWaybill,
          attachment: four
        }
      }] }) };
    }
    if (url.pathname.startsWith("/v1/media/")) {
      return { ok: true, blob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: "image/jpeg" }) };
    }
    throw new Error("Unexpected request: " + url.pathname);
  });

  const result = await api.lookupShipmentPhoto(targetWaybill);
  assert.equal(result.imageDataUrls.length, 2);
  assert.equal(result.imageDataUrl, result.imageDataUrls[0]);
  assert.equal(requests.filter((url) => url.pathname.startsWith("/v1/media/")).length, 2);
  assert.equal(requests.some((url) => url.pathname.endsWith("/messages")), false);
});


test("builds a Gmail MIME draft with inline photos and CID references", () => {
  const api = loadBackground();
  const html = '<html><body><p>Hi Team</p><img alt="Waybill 12345678901234" src="data:image/jpeg;base64,AQIDBA=="></body></html>';
  const raw = api.buildGmailMimeMessage("CS Call :: 15-12-2026", html);
  const decoded = Buffer.from(raw, "base64url").toString("utf8");
  assert.match(decoded, /Subject: =\?UTF-8\?B\?/);
  assert.match(decoded, /multipart\/related/);
  assert.match(decoded, /multipart\/alternative/);
  const mimeLines = decoded.split("\n");
  const htmlHeaderIndex = mimeLines.findIndex((line) => line.includes("Content-Type: text/html; charset=UTF-8"));
  assert.ok(htmlHeaderIndex >= 0, "HTML MIME part must exist");
  const transferHeaderIndex = mimeLines.findIndex((line, index) => index > htmlHeaderIndex && line.includes("Content-Transfer-Encoding: base64"));
  assert.ok(transferHeaderIndex >= 0, "HTML MIME transfer encoding header must exist");
  const htmlPayloadLines = [];
  for (let index = transferHeaderIndex + 1; index < mimeLines.length && !mimeLines[index].startsWith("--shippic_alternative_"); index += 1) {
    if (mimeLines[index].trim()) htmlPayloadLines.push(mimeLines[index].trim());
  }
  const htmlDecoded = Buffer.from(htmlPayloadLines.join(""), "base64").toString("utf8");
  assert.match(htmlDecoded, /src="cid:shippic-image-1@mail-automation"/);
  assert.match(decoded, /Content-ID: <shippic-image-1@mail-automation>/);
  assert.match(decoded, /Content-Type: image\/jpeg/);
  assert.match(decoded, /AQIDBA==/);
  assert.match(htmlDecoded, /Waybill 12345678901234/);
});

test("builds the direct-send MIME message with To, CC and inline photos", () => {
  const api = loadBackground();
  const html = '<html><body><p>Hi Team</p><img alt="Shipment" src="data:image/jpeg;base64,AQIDBA=="></body></html>';
  const raw = api.buildGmailMimeMessage(
    "CS Call :: SNAPDEAL SURFACE",
    html,
    ["cc@example.com"],
    ["to@example.com", "Ops Team <ops@example.com>"]
  );
  const decoded = Buffer.from(raw, "base64url").toString("utf8");
  assert.match(decoded, /^To: <to@example\.com>, <ops@example\.com>$/m);
  assert.match(decoded, /^Cc: <cc@example\.com>$/m);
  assert.match(decoded, /multipart\/related/);
  assert.match(decoded, /Content-ID: <shippic-image-1@mail-automation>/);
});

test("sends the approved message through Gmail messages.send without creating a draft", async () => {
  const requests = [];
  const context = {
    chrome: {
      runtime: { onMessage: { addListener() {} }, lastError: null },
      identity: { getAuthToken: (_options, callback) => callback("test-token") }
    },
    URL, Blob, Uint8Array, TextEncoder, btoa,
    fetch: async (url, options = {}) => {
      requests.push({ url: String(url), options });
      return {
        ok: true,
        json: async () => ({ id: "sent-message-123", threadId: "sent-thread-456" })
      };
    }
  };
  vm.createContext(context);
  vm.runInContext(source + "globalThis.__send = sendGmailEmail;", context);
  const email = await context.__send({
    to: ["anjana.singh@delhivery.com"],
    cc: ["lead@example.com", "anjana.singh@delhivery.com"],
    subject: "CS Call :: SNAPDEAL SURFACE",
    htmlBody: '<html><body><p>Hi Team</p><img src="data:image/jpeg;base64,AQIDBA=="></body></html>'
  });

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://gmail.googleapis.com/gmail/v1/users/me/messages/send");
  assert.equal(requests[0].options.method, "POST");
  const body = JSON.parse(requests[0].options.body);
  assert.ok(body.raw);
  assert.equal(body.message, undefined);
  const decoded = Buffer.from(body.raw, "base64url").toString("utf8");
  assert.match(decoded, /^To: <anjana\.singh@delhivery\.com>$/m);
  assert.match(decoded, /^Cc: <lead@example\.com>$/m);
  assert.match(decoded, /Content-ID: <shippic-image-1@mail-automation>/);
  assert.equal(email.id, "sent-message-123");
  assert.equal(email.threadId, "sent-thread-456");
  assert.deepEqual(Array.from(email.toRecipients), ["anjana.singh@delhivery.com"]);
  assert.deepEqual(Array.from(email.ccRecipients), ["lead@example.com"]);
});

test("rejects invalid To recipients before calling Gmail", async () => {
  let calls = 0;
  const context = {
    chrome: {
      runtime: { onMessage: { addListener() {} }, lastError: null },
      identity: { getAuthToken: (_options, callback) => callback("test-token") }
    },
    URL, Blob, Uint8Array, TextEncoder, btoa,
    fetch: async () => { calls += 1; throw new Error("Gmail must not be called"); }
  };
  vm.createContext(context);
  vm.runInContext(source + "globalThis.__send = sendGmailEmail;", context);
  await assert.rejects(
    () => context.__send({
      to: ["not-an-email"],
      subject: "Test",
      htmlBody: "<html><body>Test</body></html>"
    }),
    /Invalid To email address/
  );
  assert.equal(calls, 0);
});

test("creates a Gmail draft with CC recipients, verifies them in Gmail and does not send", async () => {
  const requests = [];
  const openedTabs = [];
  const injectedScripts = [];
  const context = {
    chrome: {
      runtime: { onMessage: { addListener() {} }, lastError: null },
      identity: { getAuthToken: (_options, callback) => callback("test-token") },
      tabs: {
        create: async ({ url }) => { openedTabs.push(url); return { id: 7 }; },
        get: (_tabId, callback) => callback({ id: 7, status: "complete" }),
        update: async (_tabId, _properties) => ({ id: 7 }),
        onUpdated: { addListener() {}, removeListener() {} }
      },
      scripting: {
        executeScript: async (details) => { injectedScripts.push(details); return []; }
      }
    },
    URL, Blob, Uint8Array, TextEncoder, btoa, setTimeout, clearTimeout,
    fetch: async (url, options = {}) => {
      requests.push({ url: String(url), options });
      if (String(url).endsWith("/drafts")) {
        return {
          ok: true,
          json: async () => ({ id: "draft-123", message: { id: "message-123", threadId: "thread-123" } })
        };
      }
      return {
        ok: true,
        json: async () => ({
          message: {
            payload: {
              headers: [
                { name: "Subject", value: "CS Call :: 15-12-2026" },
                { name: "Cc", value: "team@example.com, lead@example.com" }
              ]
            }
          }
        })
      };
    }
  };
  vm.createContext(context);
  vm.runInContext(source + "globalThis.__createDraft = createGmailDraft;", context);
  const draft = await context.__createDraft({
    subject: "CS Call :: 15-12-2026",
    htmlBody: "<html><body><p>Hi CS Team</p></body></html>",
    cc: ["team@example.com", "lead@example.com"]
  });
  assert.equal(draft.id, "draft-123");
  assert.equal(draft.subject, "CS Call :: 15-12-2026");
  assert.deepEqual(Array.from(draft.ccRecipients), ["team@example.com", "lead@example.com"]);
  assert.equal(draft.ccVerified, true);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, "https://gmail.googleapis.com/gmail/v1/users/me/drafts");
  assert.match(requests[0].options.body, /"raw"/);
  const raw = JSON.parse(requests[0].options.body).message.raw;
  const decodedRaw = Buffer.from(raw, "base64url").toString("utf8");
  assert.match(decodedRaw, /^Cc: <team@example\.com>, <lead@example\.com>$/m);
  assert.equal(requests[1].url, "https://gmail.googleapis.com/gmail/v1/users/me/drafts/draft-123?format=full");
  assert.equal(requests[0].url.includes("/send"), false);
  assert.equal(openedTabs[0], "https://mail.google.com/mail/u/0/#drafts");
  assert.equal(injectedScripts.length, 1);
  assert.equal(injectedScripts[0].target.tabId, 7);
  assert.equal(injectedScripts[0].args[0], "draft-123");
  assert.match(String(injectedScripts[0].func), /window\.location\.hash/);
  assert.equal(draft.url, "https://mail.google.com/mail/u/0/#drafts/draft-123");
  assert.equal(draft.composerOpened, true);
});

test("rejects drafts with unresolved shipment placeholders", async () => {
  const context = {
    chrome: {
      runtime: { onMessage: { addListener() {} }, lastError: null },
      identity: { getAuthToken: (_options, callback) => callback("test-token") },
      tabs: { create: async () => ({ id: 1 }) }
    },
    URL, Blob, Uint8Array, TextEncoder, btoa,
    fetch: async () => { throw new Error("Gmail fetch must not run"); }
  };
  vm.createContext(context);
  vm.runInContext(source + "globalThis.__createDraft = createGmailDraft;", context);
  await assert.rejects(
    () => context.__createDraft({ subject: "Test", htmlBody: "<html>{{SHIPMENT_TABLE}}</html>" }),
    /unfilled shipment placeholder/
  );
});

test("rejects Gmail draft image payloads that exceed the safe pre-encoding limit", () => {
  const api = loadBackground();
  const largeImage = "A".repeat(21 * 1024 * 1024);
  assert.throws(
    () => api.buildGmailMimeMessage("Test", '<html><img src="data:image/jpeg;base64,' + largeImage + '"></html>'),
    /exceed the safe Gmail draft limit/
  );
});


test("adds configured default team addresses to the Gmail Cc header", () => {
  const api = loadBackground();
  const encoded = api.buildGmailMimeMessage(
    "Shipment update",
    "<html><body>Shipment details</body></html>",
    ["team@example.com", "lead@example.com", "TEAM@example.com"]
  );
  const decoded = Buffer.from(encoded, "base64url").toString("utf8");
  assert.match(decoded, /^Cc: <team@example\.com>, <lead@example\.com>$/m);
});

test("accepts copied Gmail contacts in Name <email> format for CC", () => {
  const api = loadBackground();
  const encoded = api.buildGmailMimeMessage(
    "Shipment update",
    "<html><body>Update</body></html>",
    ["Anjana Singh <anjana.singh@delhivery.com>", "TLs Surat <TLs_Surat_Brpc@delhivery.com>"]
  );
  const decoded = Buffer.from(encoded, "base64url").toString("utf8");
  assert.match(decoded, /^Cc: <anjana\.singh@delhivery\.com>, <TLs_Surat_Brpc@delhivery\.com>$/m);
});

test("rejects invalid default CC addresses before creating a Gmail MIME message", () => {
  const api = loadBackground();
  assert.throws(
    () => api.buildGmailMimeMessage("Shipment update", "<html><body>Update</body></html>", ["team@example.com\\r\\nBcc: hidden@example.com"]),
    /Invalid default CC email address/
  );
});


test("lists accessible named spaces and group chats across every page while excluding direct messages", async () => {
  const requests = [];
  const api = loadBackground(async (input) => {
    const url = new URL(input);
    requests.push(url);
    if (!url.searchParams.get("pageToken")) {
      return { ok: true, json: async () => ({
        spaces: [
          { name: "spaces/surat-photo", displayName: "SHIP PIC3", spaceType: "SPACE" },
          { name: "spaces/ahmedabad-photo", displayName: "SHIPMENT PHOTOS", spaceType: "SPACE" },
          { name: "spaces/private-dm", displayName: "Personal chat", spaceType: "DIRECT_MESSAGE" }
        ],
        nextPageToken: "page-2"
      }) };
    }
    return { ok: true, json: async () => ({
      spaces: [
        { name: "spaces/mumbai-photo", displayName: "MUMBAI SHIP PIC", spaceType: "GROUP_CHAT" },
        { name: "spaces/empty-name", displayName: "", spaceType: "SPACE" }
      ]
    }) };
  });

  const spaces = await api.listAccessibleChatSpaces("test-token");
  assert.deepEqual(Array.from(spaces, (space) => [space.name, space.displayName]), [
    ["spaces/mumbai-photo", "MUMBAI SHIP PIC"],
    ["spaces/surat-photo", "SHIP PIC3"],
    ["spaces/ahmedabad-photo", "SHIPMENT PHOTOS"]
  ]);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].searchParams.get("filter"), 'spaceType = "SPACE" OR spaceType = "GROUP_CHAT"');
  assert.equal(requests[1].searchParams.get("pageToken"), "page-2");
});

test("migrates the previous cached SHIP PIC3 resource to the new per-profile selection keys", async () => {
  const api = loadBackground(undefined, { shippicTargetSpaceName: "spaces/legacy-surat" });
  const space = await api.findTargetSpace("test-token");
  assert.equal(space.name, "spaces/legacy-surat");
  assert.equal(space.displayName, "SHIP PIC3");
  assert.equal(api.storageData.mailpilotSelectedChatSpaceName, "spaces/legacy-surat");
  assert.equal(api.storageData.mailpilotSelectedChatSpaceDisplayName, "SHIP PIC3");
  assert.equal(api.storageData.shippicTargetSpaceName, "spaces/legacy-surat");
});

test("uses the explicitly selected arbitrary group instead of a stale legacy group cache", async () => {
  const api = loadBackground(undefined, {
    mailpilotSelectedChatSpaceName: "spaces/ahmedabad-photo",
    mailpilotSelectedChatSpaceDisplayName: "SHIPMENT PHOTOS",
    shippicTargetSpaceName: "spaces/old-surat-photo"
  });
  const space = await api.findTargetSpace("test-token");
  assert.equal(space.name, "spaces/ahmedabad-photo");
  assert.equal(space.displayName, "SHIPMENT PHOTOS");
});

test("keeps SHIP PIC3 as the first-use default when the account can access it", async () => {
  const api = loadBackground(async (input) => {
    const url = new URL(input);
    assert.equal(url.pathname, "/v1/spaces");
    return { ok: true, json: async () => ({
      spaces: [
        { name: "spaces/other", displayName: "OTHER CENTER", spaceType: "SPACE" },
        { name: "spaces/ship-pic3", displayName: "SHIP PIC3", spaceType: "SPACE" }
      ]
    }) };
  });
  const space = await api.findTargetSpace("test-token");
  assert.equal(space.name, "spaces/ship-pic3");
  assert.equal(api.storageData.mailpilotSelectedChatSpaceName, "spaces/ship-pic3");
});

test("saves a selected group only after verifying it is accessible to the authorized account", async () => {
  const api = loadBackground(async (input) => {
    const url = new URL(input);
    assert.equal(url.pathname, "/v1/spaces");
    return { ok: true, json: async () => ({
      spaces: [
        { name: "spaces/ahmedabad-photo", displayName: "SHIPMENT PHOTOS", spaceType: "SPACE" },
        { name: "spaces/other-photo", displayName: "OTHER PHOTOS", spaceType: "SPACE" }
      ]
    }) };
  });
  const saved = await api.saveAccessibleChatSpace("spaces/ahmedabad-photo");
  assert.equal(saved.displayName, "SHIPMENT PHOTOS");
  assert.equal(api.storageData.mailpilotSelectedChatSpaceName, "spaces/ahmedabad-photo");
  assert.equal(api.storageData.mailpilotSelectedChatSpaceDisplayName, "SHIPMENT PHOTOS");
  assert.equal(api.storageData.shippicTargetSpaceName, "spaces/ahmedabad-photo");
});

test("rejects a group ID that is not in the authorized account's accessible group list", async () => {
  const api = loadBackground(async () => ({ ok: true, json: async () => ({
    spaces: [{ name: "spaces/allowed", displayName: "ALLOWED GROUP", spaceType: "SPACE" }]
  }) }));
  await assert.rejects(() => api.saveAccessibleChatSpace("spaces/not-accessible"), /not available to the currently authorized Google account/);
  assert.equal(api.storageData.mailpilotSelectedChatSpaceName, undefined);
});

test("runs shipment image lookup only against the configured arbitrary group resource name", async () => {
  const requests = [];
  const selectedAttachment = {
    name: "spaces/ahmedabad-photo/messages/waybill-1/attachments/photo-1",
    contentType: "image/jpeg",
    contentName: "shipment.jpg",
    attachmentDataRef: { resourceName: "spaces/ahmedabad-photo/messages/waybill-1/attachments/photo-1" }
  };
  const api = loadBackground(async (input, options = {}) => {
    const url = new URL(input);
    requests.push({ url, options });
    if (url.pathname === "/v1/spaces/-/messages:search") {
      return { ok: true, json: async () => ({ results: [{
        message: {
          name: "spaces/ahmedabad-photo/messages/waybill-1",
          createTime: "2026-11-10T01:00:00Z",
          text: targetWaybill,
          attachment: [selectedAttachment]
        }
      }] }) };
    }
    if (url.pathname === "/v1/spaces/ahmedabad-photo/messages") {
      return { ok: true, json: async () => ({ messages: [] }) };
    }
    if (url.pathname.startsWith("/v1/media/")) {
      return { ok: true, blob: async () => new Blob([new Uint8Array([3, 2, 1])], { type: "image/jpeg" }) };
    }
    throw new Error("Unexpected request: " + url.pathname);
  }, {
    mailpilotSelectedChatSpaceName: "spaces/ahmedabad-photo",
    mailpilotSelectedChatSpaceDisplayName: "SHIPMENT PHOTOS"
  });

  const result = await api.lookupShipmentPhoto(targetWaybill);
  const searchRequest = requests.find((request) => request.url.pathname === "/v1/spaces/-/messages:search");
  assert.ok(searchRequest);
  assert.match(JSON.parse(searchRequest.options.body).filter, /space\.name = "spaces\/ahmedabad-photo"/);
  assert.equal(requests.some((request) => request.url.pathname === "/v1/spaces"), false);
  assert.equal(result.waybill, targetWaybill);
  assert.equal(result.imageDataUrl, "data:image/jpeg;base64,AwIB");
  assert.match(result.message, /SHIPMENT PHOTOS/);
});
