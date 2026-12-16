const ALLOWED_TAGS = new Set([
  "a","b","blockquote","br","center","cite","code","div","em","font","h1","h2","h3","h4","h5","h6",
  "hr","i","img","li","ol","p","span","strong","sub","sup","table","tbody","td","tfoot","th","thead",
  "tr","u","ul"
]);
const DROP_CONTENT_TAGS = new Set([
  "script","style","iframe","object","embed","svg","math","video","audio","form","input","button",
  "textarea","select","option","link","meta"
]);
const VOID_TAGS = new Set(["br","hr","img"]);
const SAFE_ATTRIBUTES = new Set([
  "alt","title","width","height","align","valign","border","cellpadding","cellspacing","colspan","rowspan","dir"
]);
const SAFE_STYLE_PROPERTIES = new Set([
  "background-color","border","border-bottom","border-bottom-color","border-bottom-style","border-bottom-width",
  "border-collapse","border-color","border-left","border-left-color","border-left-style","border-left-width",
  "border-right","border-right-color","border-right-style","border-right-width","border-spacing","border-style",
  "border-top","border-top-color","border-top-style","border-top-width","border-width","color","display",
  "font-family","font-size","font-style","font-weight","height","letter-spacing","line-height","list-style-type",
  "margin","margin-bottom","margin-left","margin-right","margin-top","max-height","max-width","min-width",
  "padding","padding-bottom","padding-left","padding-right","padding-top","text-align","text-decoration",
  "text-transform","vertical-align","white-space","width"
]);

function escapeSignatureText(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function cleanSignatureStyle(value) {
  return String(value || "").split(";").map((declaration) => {
    const separator = declaration.indexOf(":");
    if (separator < 1) return "";
    const property = declaration.slice(0, separator).trim().toLowerCase();
    const styleValue = declaration.slice(separator + 1).trim();
    if (!SAFE_STYLE_PROPERTIES.has(property) || !styleValue) return "";
    if (/(url\s*\(|expression\s*\(|javascript:|@import|behavior\s*:|-moz-binding)/i.test(styleValue)) return "";
    return property + ":" + styleValue;
  }).filter(Boolean).join(";");
}

function cleanSignatureUrl(value, kind) {
  const url = String(value || "").trim();
  if (!url) return "";
  if (kind === "src" && /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=]+$/i.test(url)) return url;
  if (/^https?:\/\//i.test(url)) return url;
  if (kind === "href" && /^mailto:/i.test(url)) return url;
  return "";
}

function sanitizeWithoutDom(source) {
  const blocked = source
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|iframe|object|embed|svg|math|video|audio|form|textarea|select)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<(?:input|button|link|meta)\b[^>]*\/?\s*>/gi, "");

  return blocked.replace(/<\/?([a-z0-9]+)\b([^>]*)>/gi, (full, rawTag, rawAttributes) => {
    const tag = rawTag.toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) return "";
    if (/^<\//.test(full)) return VOID_TAGS.has(tag) ? "" : "</" + tag + ">";
    const attributes = [];
    const attributePattern = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
    let match;
    while ((match = attributePattern.exec(rawAttributes))) {
      const name = match[1].toLowerCase();
      const value = match[2] ?? match[3] ?? match[4] ?? "";
      let safeValue = "";
      if (name === "style") safeValue = cleanSignatureStyle(value);
      else if (name === "src" && tag === "img") safeValue = cleanSignatureUrl(value, "src");
      else if (name === "href" && tag === "a") safeValue = cleanSignatureUrl(value, "href");
      else if (SAFE_ATTRIBUTES.has(name)) {
        if (["width","height","border","cellpadding","cellspacing","colspan","rowspan"].includes(name)) {
          if (/^\d{1,4}(?:px|%)?$/i.test(value.trim())) safeValue = value.trim();
        } else if (["align","valign","dir"].includes(name)) {
          if (/^(?:left|right|center|top|middle|bottom|justify|ltr|rtl|auto)$/i.test(value.trim())) safeValue = value.trim();
        } else {
          safeValue = value;
        }
      }
      if (safeValue) attributes.push(name + '="' + escapeSignatureText(safeValue) + '"');
    }
    if (tag === "img" && !attributes.some((attribute) => attribute.startsWith("src="))) return "";
    return "<" + tag + (attributes.length ? " " + attributes.join(" ") : "") + ">";
  });
}

export function sanitizeSignatureHtml(value = "") {
  const source = String(value ?? "").trim();
  if (!source) return "";

  if (typeof DOMParser === "undefined") return sanitizeWithoutDom(source);

  const parsed = new DOMParser().parseFromString(source, "text/html");
  const cleanChildren = (parent) => {
    for (const node of Array.from(parent.childNodes)) {
      if (node.nodeType === 8) {
        node.remove();
        continue;
      }
      if (node.nodeType !== 1) continue;

      const tag = node.tagName.toLowerCase();
      if (DROP_CONTENT_TAGS.has(tag)) {
        node.remove();
        continue;
      }

      cleanChildren(node);
      if (!ALLOWED_TAGS.has(tag)) {
        node.replaceWith(...Array.from(node.childNodes));
        continue;
      }

      for (const attribute of Array.from(node.attributes)) {
        const name = attribute.name.toLowerCase();
        const value = attribute.value;
        let safeValue = "";

        if (name === "style") safeValue = cleanSignatureStyle(value);
        else if (name === "src" && tag === "img") safeValue = cleanSignatureUrl(value, "src");
        else if (name === "href" && tag === "a") safeValue = cleanSignatureUrl(value, "href");
        else if (SAFE_ATTRIBUTES.has(name)) {
          if (["width","height","border","cellpadding","cellspacing","colspan","rowspan"].includes(name)) {
            if (/^\d{1,4}(?:px|%)?$/i.test(value.trim())) safeValue = value.trim();
          } else if (["align","valign","dir"].includes(name)) {
            if (/^(?:left|right|center|top|middle|bottom|justify|ltr|rtl|auto)$/i.test(value.trim())) safeValue = value.trim();
          } else {
            safeValue = value;
          }
        }

        if (safeValue) node.setAttribute(name, safeValue);
        else node.removeAttribute(name);
      }

      if (tag === "img" && !node.getAttribute("src")) node.remove();
    }
  };

  cleanChildren(parsed.body);
  return parsed.body.innerHTML.trim();
}

export function normalizeSignatureHtml(value = "") {
  const source = String(value ?? "").trim();
  if (!source) return "";
  const allowedTagPattern = new RegExp("<\\/?(?:" + Array.from(ALLOWED_TAGS).join("|") + ")\\b", "i");
  if (allowedTagPattern.test(source)) return sanitizeSignatureHtml(source);
  return escapeSignatureText(source).replace(/\r\n|\r|\n/g, "<br>");
}
