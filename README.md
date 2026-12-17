# MailPilot Mail Automation

React + Vite website and companion Chrome extension for shipment photo lookup in Google Chat.

## Goal workflow

1. Enter a waybill number.
2. In MailPilot Settings, the center selects its shipment-photo Google Chat group (existing SHIP PIC3 selection is preserved).
3. It searches the exact waybill.
4. It tries to locate the related shipment photo and display it on the website.

The private Chat group cannot be accessed by the Vercel page alone. Install the extension from `extension/`; see [extension/README.md](extension/README.md).

## Website

```bash
npm install
npm run dev
npm run build
```

## Vercel

Framework preset: Vite. Build command: `npm run build`. Output directory: `dist`.

## Roadmap

- Verify matching behavior with the selected center-specific Google Chat group.
- Reliably associate separate adjacent image messages to waybill messages.
- Add Excel shipment details, email body, embedded photo, and signature.

## Google OAuth and image attachments

The extension uses the office account's Google Chat access. The OAuth consent configuration must include:
- `https://www.googleapis.com/auth/chat.spaces.readonly`
- `https://www.googleapis.com/auth/chat.messages.readonly`
- `https://www.googleapis.com/auth/drive.readonly` (only needed when the matching Chat attachment is a Google Drive file)

Enable the Google Chat API and, for Drive-backed attachments, the Google Drive API in the same Cloud project. After changing OAuth scopes, re-load the extension and authorize again with the office account. Drive access is subject to the office account's file permissions and Workspace administrator policies.

## Fast lookup behavior

The extension stores the selected Google Chat Space resource name and display name in Chrome local extension storage for the current Chrome profile. Every center can select a differently named group in Settings; searches use the unique resource name rather than the visible label. Existing SHIP PIC3 cached selections are migrated automatically. Google Chat's full search result is reused without an extra message-get request, and following messages are fetched in small pages (25) so nearby photo attachments can be found quickly. Actual response time depends on Google, office network latency, and image size.

## Shipment photo preview

MailPilot collects up to two downloadable image attachments for the first valid waybill timeline match. If the waybill message has multiple photos, the first two are displayed; if there are more than two, the rest are ignored. If the photo is in a following message, MailPilot continues in timeline order but stops at the next different waybill. Existing single-image responses remain compatible.


## Multi-image shipment preview

For each waybill, the website displays up to two matching shipment photos. Additional images are ignored, and matching stops at the next different waybill.

Multi-image regression coverage verifies the two-photo cap for direct attachments and adjacent message photos.


## Stable extension identity

MailPilot v0.3.0 pins a stable Chrome Extension ID using the public key in `extension/manifest.json`.

- Key label: `tafajjul-aouto-mail-key09`
- Stable Extension ID: `pmnoflgocnppbaeonnlgkpnllhmpnehl`
- The matching private PEM key is intentionally kept outside this repository. Keep your separate backup secure and never commit or share it publicly.
- The stable Extension ID is registered in Google Cloud. The manifest uses the matching OAuth client ID created for this stable extension.


Stable OAuth client ID: `205073918531-q89oesogvuid7v03gq7s5jumcs6cra0i.apps.googleusercontent.com`.


## Current dashboard phase

The dashboard currently supports:
1. Subject and email body format entry or TXT/HTML upload, saved in the current browser.
2. Excel/CSV upload and Waybill column selection. The first worksheet is read; client/email columns are previewed when detected, but no client grouping is performed.
3. Sequential Waybill image retrieval from the center-selected Google Chat group through the companion extension, with up to two photos and per-Waybill results.

Client-wise grouping, email generation, and email sending are intentionally deferred to a later phase. Email formats are stored locally in the browser for now. Excel data is parsed in the browser and is not uploaded to a server.


## Shipment table generation (implemented preview)

- Generate an email-friendly HTML shipment table from the uploaded Excel rows, styled to resemble the WPS copy/paste format with a light-blue header, light-grey cells, black borders, and centered values.
- Keep the ten columns in this exact order: Waybill, Client, Amount, Status Type, Remarks, Shipment Condition, Weight captured at RPC, FM Time, Security Remark, Lost Location.
- Auto-detect source columns and allow manual mapping for all ten fields. Unmapped values remain blank rather than being guessed.
- Insert `{{SHIPMENT_TABLE}}` in the Email Body Format to place the generated table at that position. If the placeholder is absent, the preview appends the table after the body.
- The preview is browser-local and sandboxed. The Copy table button uses rich HTML clipboard where supported.
- This phase only previews the prepared email body. It does not send email, group clients, or change the Google Chat photo-fetch workflow.


## Full CS email layout preview

- A sample CS mail body can be inserted with greeting, explanatory paragraphs, shipment table, and an FYI section.
- Use `{{SHIPMENT_TABLE}}` for the 10-column shipment table and `{{SHIPMENT_IMAGES}}` for fetched Waybill photos.
- Found images appear below their Waybill number in the preview, with up to two photos per Waybill.
- The current implementation is preview-only. Actual Gmail delivery with inline images will require a later sending phase using inline image attachments (CID) rather than relying on browser preview data URLs.


## Fixed-width shipment table layout

- The WPS-style table now uses explicit column widths totaling 1170px and `table-layout:fixed`, so long values wrap inside their own cells instead of forcing adjacent columns to shrink unpredictably.
- Compact Waybill and Amount values stay on one line; longer descriptions wrap inside fixed Remarks, Security Remark, and Lost Location columns.
- The dashboard preview uses a horizontally scrollable 1170px frame on narrower screens. In email clients, the same fixed-width HTML table is generated.


## Dashboard UI refresh

The dashboard now uses a light, blue-accented workspace layout:
- Email Configuration (Subject Format and Email Body Format) stays in the left panel.
- Client Data Workbook stays in the right panel with row search and a 10-column data grid.
- Shipment column mapping is available in a collapsible section.
- WPS-style email preview is placed below the two main panels and supports Full Email, Table Only, and Images Only views.
- Image-fetch status and counts are displayed in a bottom action dock. The sequential selected-group lookup flow is still used.
- Client-wise filtering and email sending are not activated in this phase; Generate Email is visibly disabled until those features are implemented.


## Gmail draft generation (manual-send workflow)

- The dashboard's Generate Email button creates an unsent Gmail draft through the Chrome extension and Gmail API.
- The draft subject replaces `{{DATE}}` and `{{CURRENT_DATE}}` with the current India date in `DD-MM-YYYY` format.
- The full HTML email includes the WPS-style 10-column shipment table and each found Waybill's photos as inline CID image parts.
- The recipient (To) field is intentionally left empty so the user can enter the recipient in Gmail.
- The extension opens the created draft in Gmail. The project does not call Gmail `messages.send` or `drafts.send`; the user must review and click Send manually.
- Gmail API must be enabled and the `https://www.googleapis.com/auth/gmail.compose` scope added to Google Auth Platform → Data Access. The same scope is listed in the extension manifest.
- The extension version is 0.3.1. After updating/reloading it, the user must re-authorize the added Gmail scope.


## MailPilot icon and action dock fix

- The dashboard action dock now uses a responsive grid at desktop widths so readiness messages no longer compress into a narrow vertical column.
- The MailPilot envelope mark is served as `/mailpilot-icon.png` and is also registered as the Chrome extension icon for toolbar and extension surfaces.
- Extension version: `0.3.3`. The existing manifest public key, OAuth client ID and scopes remain unchanged.


## MailPilot bottom dock polish

- The action dock follows the compact reference layout: workbook upload, shipment count, valid Waybills, image count with a small Fetch/Retry action, readiness status and one primary Generate Email button.
- The email button still creates an unsent Gmail draft; the user reviews and sends manually.
- The previous two-large-button layout and separate multi-line readiness area were removed to keep the dock compact.
- Header logo is constrained to a fixed 42px square so it cannot overlap the MailPilot wordmark.
- Extension version is 0.3.4. The stable public key and OAuth client remain unchanged.
