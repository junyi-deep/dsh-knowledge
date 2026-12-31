// src/sync/parser-worker.ts
import { parentPort, workerData } from "node:worker_threads";

// src/sync/parsers/builtin.parser.ts
var builtin_parser_default = [
  { label: "\u6587\u672C", extensions: ["txt", "rst", "csv", "log"], kind: "text", version: 2 },
  { label: "Markdown", extensions: ["md", "mdx", "markdown"], kind: "markdown", version: 2 },
  { label: "Word", extensions: ["doc", "docx"], kind: "word", version: 1, legacy: true },
  { label: "PDF", extensions: ["pdf"], kind: "pdf", version: 1, legacy: true },
  { label: "\u56FE\u7247", extensions: ["png", "jpg", "jpeg", "webp"], kind: "image", version: 1, legacy: true }
];

// src/shared/file-limits.ts
var fileLimitMiB = 100;
var fileLimitBytes = fileLimitMiB * 1024 * 1024;

// src/sync/parsers/chm.parser.ts
import { readFileSync } from "node:fs";
import { ChmArchive, initSync } from "@file-viewer/assets-chm/viewer/vendor/chm/chm_wasm.js";

// src/sync/process.ts
import { delimiter as delimiter2, dirname, join as join2 } from "node:path";

// src/shared/tool-paths.ts
import { delimiter, isAbsolute, join } from "node:path";
function environment(name) {
  if (process.platform !== "win32" || process.env[name] !== void 0) return process.env[name];
  const key = Object.keys(process.env).find((key2) => key2.toUpperCase() === name.toUpperCase());
  return key && process.env[key];
}
function systemPaths() {
  return (environment("PATH") || "").split(delimiter).map((dir) => dir.trim().replace(/^"(.+)"$/, "$1")).filter(isAbsolute);
}

// src/sync/process.ts
var SyncFailure = class extends Error {
  retry;
  retryAfter;
  constructor(message, retry = false, retryAfter = 0) {
    super(message);
    this.retry = retry;
    this.retryAfter = retryAfter;
  }
};
var ensure = (ok, message) => {
  if (!ok) throw new SyncFailure(message);
};
var pathEnv = (process.platform === "win32" ? [
  dirname(process.execPath),
  join2(environment("SystemRoot") || "C:\\Windows", "System32"),
  ...systemPaths()
] : [dirname(process.execPath), "/usr/bin", "/bin", "/usr/local/bin", "/opt/homebrew/bin"]).join(delimiter2);

// src/sync/parsers/chm.parser.ts
import { Parser as HtmlParser2 } from "htmlparser2";

// src/sync/parsers/html.parser.ts
import { Parser as HtmlParser } from "htmlparser2";
function decodeHtml(bytes2, legacy) {
  const label = Buffer.from(bytes2.subarray(0, 8192)).toString("latin1").match(/<meta\b[^>]*charset\s*=\s*["']?([\w-]+)/i)?.[1];
  const encoding = bytes2[0] === 255 && bytes2[1] === 254 ? "utf-16le" : bytes2[0] === 254 && bytes2[1] === 255 ? "utf-16be" : label;
  for (const name of [encoding, "utf-8", legacy, "gb18030"]) {
    if (!name) continue;
    try {
      return new TextDecoder(name, { fatal: true }).decode(bytes2);
    } catch {
    }
  }
  throw new SyncFailure("HTML \u7F16\u7801\u65E0\u6CD5\u8BFB\u53D6\uFF0C\u8BF7\u5C06\u539F\u4EF6\u53E6\u5B58\u4E3A UTF-8");
}
function htmlText(bytes2, legacy) {
  const hidden = /* @__PURE__ */ new Set(["script", "style", "template", "iframe", "object", "noscript"]);
  const blocks = /* @__PURE__ */ new Set(["div", "p", "li", "h1", "h2", "h3", "h4", "h5", "h6", "br", "tr", "td", "title"]);
  let depth = 0, text = "";
  const parser2 = new HtmlParser({
    onopentag(name) {
      if (hidden.has(name)) depth++;
      if (!depth && blocks.has(name)) text += "\n";
    },
    onclosetag(name) {
      if (hidden.has(name)) depth--;
      if (!depth && blocks.has(name)) text += "\n";
    },
    ontext(value) {
      if (!depth) text += value;
    }
  });
  parser2.end(decodeHtml(bytes2, legacy));
  return text.replace(/[ \t\r\n]+/g, (s) => s.includes("\n") ? "\n" : s).trim();
}
var html_parser_default = [
  {
    label: "HTML",
    extensions: ["htm", "html"],
    kind: "isolated",
    version: 2,
    parse(bytes2) {
      const text = htmlText(bytes2);
      return {
        text,
        segments: text.split("\n").map((text2, i) => ({ text: text2, location: "\u7B2C " + (i + 1) + " \u6BB5" }))
      };
    }
  }
];

// src/sync/parsers/chm.parser.ts
var limits = {
  maxArchiveBytes: fileLimitBytes,
  maxEntries: 2e4,
  maxEntryBytes: 16 << 20,
  maxTotalDecompressedBytes: 128 << 20,
  maxHtmlBytes: 8 << 20
};
function canonical(path) {
  const name = path.split(/[?#]/, 1)[0].replaceAll("\\", "/").replace(/^(?:\.\/|\/)+/, "");
  try {
    return decodeURIComponent(name).toLowerCase();
  } catch {
    return name.toLowerCase();
  }
}
function manual(bytes2) {
  ensure(bytes2.toString("latin1", 0, 4) === "ITSF", "CHM \u6587\u4EF6\u5934\u65E0\u6548\uFF0C\u8BF7\u68C0\u67E5\u539F\u4EF6");
  initSync({
    module: readFileSync(
      new URL(import.meta.resolve("@file-viewer/assets-chm/viewer/vendor/chm/chm_wasm_bg.wasm"))
    )
  });
  const archive = new ChmArchive(bytes2, limits);
  try {
    let walk2 = function(rows, parent = "", depth = 0) {
      ensure(depth < 64, tooLarge);
      for (const row of rows) {
        const key = canonical(row.path || row.local || "");
        const label = [parent, row.title || row.name].filter(Boolean).join(" \u203A ").slice(0, 240);
        if (key && pages.has(key) && !order.has(key)) order.set(key, label);
        if (row.children?.length) walk2(row.children, label, depth + 1);
      }
    };
    var walk = walk2;
    const entries = archive.entries();
    const tooLarge = "CHM \u5C55\u5F00\u540E\u8D85\u8FC7\u4E3B\u9898\u6570\u91CF\u6216\u5927\u5C0F\u9650\u5236\uFF0C\u8BF7\u62C6\u5206\u624B\u518C";
    ensure(entries.length <= limits.maxEntries, tooLarge);
    const pages = new Map(
      entries.filter((e) => /\.x?html?$/i.test(e.path)).map((e) => [canonical(e.path), e])
    );
    ensure(pages.size <= 1e4, tooLarge);
    const order = /* @__PURE__ */ new Map();
    let bad = 0, ordinal = 0;
    const info = (() => {
      try {
        return archive.manifest();
      } catch {
        return {};
      }
    })();
    const toc = entries.find((e) => /\.hhc$/i.test(e.path));
    if (toc && !(toc.size > limits.maxHtmlBytes)) {
      try {
        const headings = [];
        let title = "", local = "", depth = 0;
        const contents = new HtmlParser2({
          onopentag(name, attrs) {
            if (name === "ul") depth++;
            if (name === "object") title = local = "";
            if (name === "param") {
              if (attrs.name?.toLowerCase() === "name") title = attrs.value || "";
              if (attrs.name?.toLowerCase() === "local") local = attrs.value || "";
            }
          },
          onclosetag(name) {
            if (name === "ul") depth = Math.max(0, depth - 1);
            if (name !== "object" || depth > 64) return;
            headings.length = Math.max(0, depth - 1);
            headings.push(title.slice(0, 128));
            const key = canonical(local);
            if (pages.has(key) && !order.has(key)) order.set(key, headings.filter(Boolean).join(" \u203A "));
          }
        });
        contents.end(
          decodeHtml(archive.read(toc.path), /^big5/i.test(info.encoding || "") ? "big5" : "gb18030")
        );
      } catch {
      }
    }
    walk2(info.contents || info.toc || []);
    walk2(info.topics || []);
    for (const key of pages.keys()) if (!order.has(key)) order.set(key, "");
    const segments = [];
    let total = 0, chars = 0;
    for (const [key, chapter] of order) {
      ordinal++;
      const page = pages.get(key);
      ensure(!(page.size > limits.maxHtmlBytes), tooLarge);
      let content = "";
      try {
        const data = archive.read(page.path);
        total += data.length;
        if (total > limits.maxTotalDecompressedBytes || data.length > limits.maxHtmlBytes)
          throw new SyncFailure(tooLarge);
        content = htmlText(data, /^(?:gb|big5)/i.test(info.encoding || "") ? info.encoding : "gb18030");
      } catch (error) {
        if (error instanceof SyncFailure && error.message === tooLarge || String(error).includes("CHM_LIMIT_EXCEEDED"))
          throw new SyncFailure(tooLarge);
      }
      if (!content || content.includes("\0")) {
        bad++;
        continue;
      }
      chars += content.length;
      ensure(chars <= 16e6, tooLarge);
      const clean = (s) => s.replace(/[^\p{L}\p{M}\p{N} ._()（）›–·-]/gu, " ").trim();
      const name = clean(key.split("/").at(-1)).slice(-96);
      const location = ["\u4E3B\u9898 " + ordinal, clean(chapter).slice(0, 120), name].filter(Boolean).join(" \xB7 ");
      segments.push({ location, text: chapter ? clean(chapter).slice(0, 240) + "\n" + content : content });
    }
    ensure(segments.length, "CHM \u6CA1\u6709\u53EF\u8BFB\u4E3B\u9898\uFF0C\u8BF7\u68C0\u67E5\u624B\u518C\u662F\u5426\u635F\u574F\u6216\u4EC5\u5305\u542B\u56FE\u7247");
    return {
      text: segments.map((s) => s.text).join("\n\n"),
      segments,
      ...bad ? { partial: true, warning: "\u6709 " + bad + " \u4E2A\u4E3B\u9898\u635F\u574F\u6216\u672A\u63D0\u53D6\u5230\u6587\u5B57\uFF0C\u5DF2\u4FDD\u7559\u5176\u4F59\u4E3B\u9898\u3002" } : {}
    };
  } finally {
    archive.free();
  }
}
var chm_parser_default = [
  { label: "CHM", extensions: ["chm"], kind: "isolated", version: 1, parse: manual }
];

// src/sync/parsers/config.parser.ts
import { SaxesParser } from "saxes";
import { parseAllDocuments, visit, isScalar, isNode } from "yaml";
import { parseTOML, traverseNodes, getStaticTOMLValue } from "toml-eslint-parser";

// src/sync/parsers/sensitive.ts
var sensitive = /password|passwd|passphrase|pwd|secrets?|token|apikey|privatekey|accesskey|auth(?:orization)?(?:key|header)?$|credentials?|cookie|sessionid|clientkey|connectionstring|签名密钥|密钥|密码|口令|令牌/i;
function sensitiveKey(key) {
  return sensitive.test(key.normalize("NFKC").replace(/[^\p{L}\p{N}]/gu, ""));
}
var sensitiveValue = (value) => /(?:\b(?:bearer|basic)\s+\S{6,}|\b[a-z]{2,20}:\/\/[^\s/:@]+:[^\s/@]+@|-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:sk-[\w-]{16,}|AKIA[A-Z0-9]{16}|gh[pousr]_[\w]{20,}))/i.test(
  value
);
function screenLines(text, config = false) {
  let keyBlock = false, continuation = false, section = false;
  const field = /(?:pass(?:word|wd|phrase)|pwd|secret|token|api[-_. ]?key|private[-_. ]?key|access[-_. ]?key|authorization|credentials?|cookie|session[-_. ]?id|connection[-_. ]?string|密钥|密码|口令|令牌)["'\s]*[:=]/i;
  if (!config && !text.includes("\\u") && !field.test(text) && !sensitiveValue(text)) return text;
  const filter = (line) => {
    const cleaned = line.replace(/\\u([\da-f]{4})/gi, (_, n) => String.fromCharCode(parseInt(n, 16)));
    if (config && /^\s*\[.+\]\s*$/.test(cleaned)) section = sensitiveKey(cleaned);
    if (/-----BEGIN [\w ]*PRIVATE KEY-----/.test(line)) keyBlock = true;
    const hide = keyBlock || section || continuation || sensitiveValue(cleaned) || field.test(cleaned) || config && sensitiveKey(cleaned.trim().split(/[\s=:]/, 1)[0]);
    continuation = hide && /\\\s*$/.test(line);
    if (/-----END [\w ]*PRIVATE KEY-----/.test(line)) keyBlock = false;
    return hide ? "" : line;
  };
  const chunks = [];
  for (let start = 0; start < text.length; ) {
    const newline = text.indexOf("\n", start + 262144);
    const end = newline === -1 ? text.length : newline + 1;
    chunks.push(text.slice(start, end).replace(/[^\n]+/g, filter));
    start = end;
  }
  return chunks.join("");
}

// src/sync/parsers/lines.ts
function lineSegments(text, markdown = false) {
  const parts = [];
  const width = 16384;
  let start = 0, first = 1, line = 1;
  function emit(end, last) {
    const body = text.slice(start, end);
    ensure(parts.length < 1e5, "\u6B63\u6587\u8D85\u8FC7 10 \u4E07\u6BB5\uFF0C\u8BF7\u62C6\u5206\u6587\u6863");
    if (body.trim()) parts.push({ location: "\u7B2C " + first + "\u2013" + last + " \u884C", text: body });
    start = end;
    first = line;
  }
  for (let pos = 0; pos < text.length; line++) {
    const newline = text.indexOf("\n", pos);
    const end = newline < 0 ? text.length : newline + 1;
    if (pos > start && (end - start > width || pos - start >= 2048 && line - first >= 50 || markdown && /^#{1,6}\s/.test(text.slice(pos, pos + 7))))
      emit(pos, line - 1);
    while (end - start > width) {
      let cut = start + width;
      if (/[\uDC00-\uDFFF]/.test(text[cut])) cut--;
      emit(cut, line);
    }
    if (start === end - 1 && text[start] === "\n") {
      start = end;
      first = line + 1;
    }
    pos = end;
  }
  emit(text.length, line - 1);
  return parts;
}

// src/sync/parsers/config.parser.ts
function screen(text, format2) {
  const ranges = [];
  if (format2 === "xml") {
    const xml = new SaxesParser();
    let start = -1, depth = 0;
    xml.on("doctype", () => ensure(false, "XML \u5305\u542B\u5916\u90E8\u6216\u81EA\u5B9A\u4E49\u58F0\u660E\uFF0C\u8BF7\u79FB\u9664 DOCTYPE \u540E\u91CD\u8BD5"));
    xml.on("opentag", (tag) => {
      if (start !== -1) {
        depth++;
        return;
      }
      const attrs = Object.entries(tag.attributes);
      if (sensitiveKey(tag.name) || attrs.some(
        ([k, v]) => sensitiveKey(k) || sensitiveValue(v) || /^(?:key|name)$/i.test(k) && sensitiveKey(v)
      )) {
        start = text.lastIndexOf("<", xml.position - 1);
        depth = 1;
      }
    });
    xml.on("closetag", () => {
      if (start !== -1 && --depth === 0) {
        ranges.push([start, xml.position]);
        start = -1;
      }
    });
    xml.write(text).close();
  } else if (format2 === "toml") {
    const doc = parseTOML(text);
    traverseNodes(doc, {
      enterNode(node) {
        if ((node.type === "TOMLKeyValue" || node.type === "TOMLTable") && getStaticTOMLValue(node.key).some(sensitiveKey))
          ranges.push(node.range);
      },
      leaveNode() {
      }
    });
    for (const comment of doc.comments) ranges.push(comment.range);
  } else {
    if (format2 === "json") JSON.parse(text);
    const docs = parseAllDocuments(text, { schema: "failsafe", logLevel: "silent" });
    for (const doc of docs) {
      ensure(!doc.errors.length, "\u914D\u7F6E\u7ED3\u6784\u65E0\u6548\uFF0C\u8BF7\u68C0\u67E5\u7F29\u8FDB\u548C\u5B57\u6BB5\u540E\u91CD\u8BD5");
      visit(doc, {
        Alias() {
          ensure(false, "\u914D\u7F6E\u4F7F\u7528\u522B\u540D\uFF0C\u8BF7\u5148\u5C55\u5F00\u5E76\u79FB\u9664\u654F\u611F\u503C\u540E\u91CD\u8BD5");
        },
        Pair(_, pair) {
          if (!isNode(pair.value)) return;
          ensure(isScalar(pair.key), "\u8BF7\u5C06\u590D\u6742\u7684\u914D\u7F6E\u952E\u8F6C\u6362\u6210\u666E\u901A\u5B57\u6BB5\u540E\u91CD\u8BD5");
          if (isScalar(pair.key) && sensitiveKey(String(pair.key.value))) {
            const end = pair.value.range?.[1], start = pair.key.range?.[0];
            if (start === void 0 || end === void 0) throw Error();
            ranges.push([start, end]);
          }
        },
        Scalar(_, node) {
          if (node.range && sensitiveValue(String(node.value))) ranges.push([node.range[0], node.range[1]]);
        }
      });
    }
  }
  let offset = 0;
  const result = [];
  for (const [start, end] of ranges.sort((a, b) => a[0] - b[0])) {
    if (end <= offset) continue;
    result.push(text.slice(offset, start), text.slice(Math.max(start, offset), end).replace(/[^\n]+/g, " "));
    offset = end;
  }
  result.push(text.slice(offset));
  return screenLines(result.join(""));
}
var config_parser_default = [
  {
    label: "\u914D\u7F6E",
    extensions: ["json", "yaml", "yml", "xml", "properties", "toml", "ini"],
    kind: "isolated",
    version: 1,
    parse(bytes2, format2) {
      ensure(bytes2.length <= 16 << 20, "\u914D\u7F6E\u6587\u4EF6\u8D85\u8FC7 16 MiB\uFF0C\u8BF7\u62C6\u5206\u6587\u4EF6");
      const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes2).replace(/\r\n?/g, "\n");
      ensure(!source.includes("\0"), "\u914D\u7F6E\u6587\u4EF6\u7591\u4F3C\u4E3A\u4E8C\u8FDB\u5236\uFF0C\u8BF7\u53E6\u5B58\u4E3A UTF-8");
      const text = format2 === "ini" || format2 === "properties" ? screenLines(source, true) : screen(source, format2);
      const segments = lineSegments(text);
      ensure(segments.length, "\u8DF3\u8FC7\u654F\u611F\u5B57\u6BB5\u540E\u6CA1\u6709\u53EF\u8BFB\u914D\u7F6E\uFF0C\u8BF7\u68C0\u67E5\u539F\u4EF6");
      return {
        text,
        segments,
        ...text !== source ? { warning: "\u5DF2\u6392\u9664\u53EF\u80FD\u542B\u6709\u654F\u611F\u4FE1\u606F\u7684\u5B57\u6BB5\uFF0C\u539F\u4EF6\u5185\u5BB9\u4E0D\u53D8\u3002" } : {}
      };
    }
  }
];

// src/sync/parsers/epub.parser.ts
import { posix } from "node:path";
import { SaxesParser as SaxesParser3 } from "saxes";

// src/sync/parsers/archive.ts
import { crc32 } from "node:zlib";
import { fromBufferPromise } from "yauzl";

// src/sync/path-filter.ts
var sensitive2 = /^(?:\.|~|node_modules$|credentials?(?:\.|$)|secrets?(?:\.|$)|id_(?:rsa|dsa|ed25519|ecdsa)|.*(?:\.(?:bak|tmp|part|swp)(?:\.|$)|~$))/i;
function excludedPath(key) {
  if (/[\p{Cc}\\]|(?:^|\/)\.{1,2}(?:\/|$)/u.test(key)) return "\u4E0D\u5B89\u5168\u7684\u6587\u4EF6\u8DEF\u5F84";
  if (/(?:^|\/)(?:node_modules|vendor|dist|build|target|coverage|out|__pycache__|venv|Pods|bower_components|site-packages|__pypackages__|[^/]+\.egg-info|obj|bin|Debug|Release|DerivedData|CMakeFiles|cmake-build-[^/]+|zig-out|zig-cache|_build|deps|generated-sources|generated-test-sources|__generated__|storybook-static|web_modules|htmlcov|dist-newstyle|bazel-[^/]+)(?:\/|$)/i.test(
    key
  ) || /\.(?:min|bundle|generated|gen)\.[a-z0-9]+$/i.test(key))
    return "\u4F9D\u8D56\u3001\u6784\u5EFA\u6216\u751F\u6210\u6587\u4EF6";
  if (/(?:^|[._/-])(?:secrets?|credentials?|private[_-]?key|passwords?|keystore|api[_-]?keys?|\.?env)(?:[._/-]|$)/i.test(
    key
  ))
    return "\u654F\u611F\u6587\u4EF6\u6216\u76EE\u5F55";
}
function protectedName(name) {
  if (name.startsWith(".")) return "\u9690\u85CF\u6587\u4EF6\u6216\u76EE\u5F55";
  if (excludedPath(name)) return excludedPath(name);
  if (sensitive2.test(name)) return "\u4E34\u65F6\u3001\u4F9D\u8D56\u6216\u654F\u611F\u6587\u4EF6";
}

// src/sync/parsers/archive.ts
var invalid = "\u538B\u7F29\u5305\u635F\u574F\u6216\u76EE\u5F55\u65E0\u6548\uFF0C\u8BF7\u68C0\u67E5\u539F\u4EF6\u540E\u91CD\u8BD5";
var large = "\u538B\u7F29\u5305\u5C55\u5F00\u8D85\u9650\uFF0C\u8BF7\u62C6\u5206\u4E3A\u6700\u591A 4096 \u9879\u3001\u6BCF\u9879 8 MiB\u3001\u5171 64 MiB \u7684\u6587\u4EF6";
function eligible(entry) {
  const mode = entry.externalFileAttributes >>> 16 & 61440;
  const path = entry.fileName.normalize("NFKC");
  return (!mode || mode === 32768) && !(entry.externalFileAttributes & 22) && !entry.isEncrypted() && !/[\p{Cf}:]/u.test(path) && !path.split("/").some((part) => !part || protectedName(part.trim()) || sensitiveKey(part) || sensitiveValue(part));
}
async function withArchive(bytes2, visit2) {
  ensure(bytes2.length >= 22 && bytes2.readUInt32LE(0) === 67324752, invalid);
  const zip = await fromBufferPromise(bytes2, {
    autoClose: false,
    validateEntrySizes: true,
    strictFileNames: true
  });
  try {
    ensure(zip.entryCount <= 4096, large);
    const entries = /* @__PURE__ */ new Map();
    for await (const e of zip.eachEntry()) {
      ensure(e.fileName.length <= 512 && !entries.has(e.fileName), invalid);
      entries.set(e.fileName, e);
    }
    let expanded = 0;
    async function read(path) {
      const entry = entries.get(path);
      if (!entry || !eligible(entry)) throw Error(invalid);
      ensure(entry.uncompressedSize <= 8 << 20 && expanded + entry.uncompressedSize <= 64 << 20, large);
      const stream = await zip.openReadStreamPromise(entry);
      const chunks = [];
      let size = 0, crc = 0;
      for await (const chunk of stream) {
        size += chunk.length;
        expanded += chunk.length;
        ensure(size <= 8 << 20 && expanded <= 64 << 20, large);
        crc = crc32(chunk, crc);
        chunks.push(chunk);
      }
      ensure(size === entry.uncompressedSize && crc === entry.crc32, invalid);
      return Buffer.concat(chunks);
    }
    return await visit2({ entries, read });
  } finally {
    zip.close();
  }
}
function memberName(path) {
  return path.split("/").at(-1).replace(/[^\p{L}\p{M}\p{N} ._()（）-]/gu, " ").trim().slice(-96);
}

// src/sync/parsers/svg.parser.ts
import { SaxesParser as SaxesParser2 } from "saxes";
function svgLabels(bytes2) {
  ensure(bytes2.length <= 8 << 20, "SVG \u8D85\u8FC7 8 MiB\uFF0C\u8BF7\u62C6\u5206\u56FE\u7EB8");
  const xml = new SaxesParser2({ xmlns: true });
  const segments = [];
  let depth = 0, hidden = 0, reading = 0, label = "", ordinal = 0;
  xml.on("doctype", () => ensure(false, "\u8BF7\u79FB\u9664 SVG \u7684 DOCTYPE \u58F0\u660E\u540E\u91CD\u8BD5"));
  xml.on("opentag", (tag) => {
    const allowed = !tag.uri || tag.uri === "http://www.w3.org/2000/svg";
    if (!depth) ensure(allowed && tag.local === "svg", "SVG \u6839\u5143\u7D20\u65E0\u6548\uFF0C\u8BF7\u68C0\u67E5\u56FE\u7247\u683C\u5F0F");
    ensure(++depth <= 128, "SVG \u5C42\u7EA7\u8FC7\u6DF1\uFF0C\u8BF7\u7B80\u5316\u56FE\u7EB8");
    if (hidden) return;
    const { display, visibility, style } = tag.attributes;
    if (!allowed || display?.value === "none" || visibility?.value === "hidden" || /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(style?.value || "") || !["svg", "g", "a", "text", "tspan", "textPath", "title", "desc"].includes(tag.local)) {
      hidden = depth;
    } else if (!reading && ["title", "desc", "text"].includes(tag.local)) {
      reading = depth;
      label = "";
      ordinal++;
    }
  });
  const append = (text) => {
    if (reading && !hidden) label += text;
  };
  xml.on("text", append);
  xml.on("cdata", append);
  xml.on("closetag", () => {
    if (hidden === depth) hidden = 0;
    if (reading === depth) {
      const text = screenLines(label).trim();
      if (text) segments.push({ text, location: "\u7B2C " + ordinal + " \u6BB5" });
      ensure(segments.length <= 1e5, "SVG \u6587\u5B57\u8FC7\u591A\uFF0C\u8BF7\u62C6\u5206\u56FE\u7EB8");
      reading = 0;
    }
    depth--;
  });
  xml.write(new TextDecoder("utf-8", { fatal: true }).decode(bytes2)).close();
  return segments;
}
var svg_parser_default = [
  {
    label: "SVG \u6587\u5B57",
    extensions: ["svg"],
    kind: "isolated",
    version: 1,
    parse(bytes2) {
      const segments = svgLabels(bytes2);
      ensure(segments.length, "\u672A\u627E\u5230 SVG \u6587\u5B57\uFF0C\u8BF7\u5C06\u8F6E\u5ED3\u6587\u5B57\u5BFC\u51FA\u4E3A\u56FE\u7247\u8FDB\u884C\u8BC6\u522B");
      return { text: segments.map((s) => s.text).join("\n"), segments };
    }
  }
];

// src/sync/parsers/epub.parser.ts
var invalid2 = "EPUB \u76EE\u5F55\u65E0\u6548\uFF0C\u8BF7\u91CD\u65B0\u5BFC\u51FA\u7535\u5B50\u4E66";
function metadata(bytes2, root, visit2) {
  const xml = new SaxesParser3({ xmlns: true });
  const stack = [];
  xml.on("doctype", () => ensure(false, invalid2));
  xml.on("opentag", (tag) => {
    ensure(stack.length < 64 && (stack.length || tag.local === root), invalid2);
    visit2(tag, stack.at(-1));
    stack.push(tag.local);
  });
  xml.on("closetag", () => {
    stack.pop();
  });
  xml.write(new TextDecoder("utf-8", { fatal: true }).decode(bytes2)).close();
}
async function book({ entries, read }) {
  ensure((await read("mimetype")).toString("utf8") === "application/epub+zip", invalid2);
  ensure(!entries.has("META-INF/encryption.xml"), "EPUB \u5305\u542B\u52A0\u5BC6\u8D44\u6E90\uFF0C\u8BF7\u63D0\u4F9B\u6709\u6743\u8BFB\u53D6\u7684\u65E0\u52A0\u5BC6\u526F\u672C");
  let opf = "";
  metadata(await read("META-INF/container.xml"), "container", (tag, parent) => {
    if (!opf && parent === "rootfiles" && tag.local === "rootfile") opf = tag.attributes["full-path"]?.value;
  });
  ensure(opf && opf.endsWith(".opf"), invalid2);
  const manifest = /* @__PURE__ */ new Map();
  const spine = [];
  metadata(await read(opf), "package", (tag, parent) => {
    const attrs = tag.attributes;
    if (parent === "spine" && tag.local === "itemref") {
      ensure(spine.length < 4096, invalid2);
      spine.push(attrs.idref?.value);
    }
    if (parent !== "manifest" || tag.local !== "item") return;
    const type = attrs["media-type"]?.value;
    if (!["application/xhtml+xml", "text/html", "image/svg+xml"].includes(type)) return;
    const href = decodeURIComponent(attrs.href.value.split("#")[0]);
    if (!href || href.startsWith("/") || /[:?\\]/.test(href)) return;
    const path = posix.join(posix.dirname(opf), href);
    const svg = type === "image/svg+xml";
    if (!(svg ? /\.svg$/i : /\.x?html?$/i).test(path)) return;
    const id = attrs.id.value;
    ensure(!manifest.has(id) && manifest.size < 4096, invalid2);
    manifest.set(id, { path, svg });
  });
  const segments = [];
  let skipped = 0, chars = 0;
  for (const [i, id] of spine.entries()) {
    const chapter = manifest.get(id);
    const entry = chapter && entries.get(chapter.path);
    if (!chapter || !entry || !eligible(entry)) {
      skipped++;
      continue;
    }
    const bytes2 = await read(chapter.path);
    const text = chapter.svg ? svgLabels(bytes2).map((s) => s.text).join("\n") : screenLines(htmlText(bytes2));
    if (!text.trim()) {
      skipped++;
      continue;
    }
    chars += text.length;
    ensure(chars <= 16e6, "EPUB \u6B63\u6587\u8D85\u8FC7 1600 \u4E07\u5B57\u7B26\uFF0C\u8BF7\u62C6\u5206\u7535\u5B50\u4E66");
    segments.push({ location: "\u7B2C " + (i + 1) + " \u7AE0 \xB7 " + memberName(chapter.path), text });
  }
  ensure(segments.length, "EPUB \u6CA1\u6709\u53EF\u8BFB\u53D6\u7684\u7AE0\u8282\uFF0C\u8BF7\u68C0\u67E5\u76EE\u5F55\u6216\u91CD\u65B0\u5BFC\u51FA");
  return {
    text: segments.map((s) => s.text).join("\n\n"),
    segments,
    ...skipped ? { partial: true, warning: "\u6709 " + skipped + " \u7AE0\u7F3A\u5931\u3001\u4E0D\u652F\u6301\u6216\u672A\u63D0\u53D6\u5230\u6587\u5B57\u3002" } : {}
  };
}
var epub_parser_default = [
  {
    label: "EPUB",
    extensions: ["epub"],
    kind: "isolated",
    version: 1,
    parse: (bytes2) => withArchive(bytes2, book)
  }
];

// src/sync/parsers/notebook.parser.ts
var notebook_parser_default = [
  {
    label: "Jupyter Notebook",
    extensions: ["ipynb"],
    kind: "isolated",
    version: 1,
    parse(bytes2) {
      ensure(bytes2.length <= 32 << 20, "Notebook \u8D85\u8FC7 32 MiB\uFF0C\u8BF7\u6E05\u9664\u8F93\u51FA\u6216\u62C6\u5206\u7B14\u8BB0");
      const book2 = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes2));
      ensure(book2?.nbformat === 4 && Array.isArray(book2.cells), "\u8BF7\u5C06\u7B14\u8BB0\u53E6\u5B58\u4E3A Jupyter Notebook 4 \u683C\u5F0F");
      ensure(book2.cells.length <= 1e5, "Notebook \u8D85\u8FC7 10 \u4E07\u4E2A\u5355\u5143\u683C\uFF0C\u8BF7\u62C6\u5206\u7B14\u8BB0");
      const segments = [];
      let skipped = 0;
      for (const [i, cell] of book2.cells.entries()) {
        if (cell?.cell_type !== "markdown" && cell?.cell_type !== "raw") {
          skipped++;
          continue;
        }
        const { source } = cell;
        ensure(
          typeof source === "string" || Array.isArray(source) && source.every((line) => typeof line === "string"),
          "Notebook \u5355\u5143\u683C\u5185\u5BB9\u635F\u574F\uFF0C\u8BF7\u91CD\u65B0\u5BFC\u51FA"
        );
        const body = (typeof source === "string" ? source : source.join("")).replace(/\r\n?/g, "\n");
        for (const part of lineSegments(screenLines(body), cell.cell_type === "markdown")) {
          ensure(segments.length < 1e5, "Notebook \u8D85\u8FC7 10 \u4E07\u6BB5\uFF0C\u8BF7\u62C6\u5206\u7B14\u8BB0");
          segments.push({ location: "\u7B2C " + (i + 1) + " \u4E2A\u5355\u5143\u683C \xB7 " + part.location, text: part.text });
        }
      }
      ensure(segments.length, "\u627E\u4E0D\u5230\u53EF\u63D0\u53D6\u7684\u8BF4\u660E\u6587\u5B57\uFF0C\u4EC5\u6536\u5F55 Markdown \u548C\u539F\u59CB\u6587\u672C\u5355\u5143\u683C");
      return {
        text: segments.map((s) => s.text).join("\n\n"),
        segments,
        ...skipped ? { partial: true, warning: "\u4EC5\u6536\u5F55\u8BF4\u660E\u6587\u5B57\uFF0C\u5DF2\u8DF3\u8FC7 " + skipped + " \u4E2A\u4EE3\u7801\u6216\u5176\u4ED6\u5355\u5143\u683C\u53CA\u5176\u8F93\u51FA" } : {}
      };
    }
  }
];

// src/sync/parsers/office.parser.ts
import { fromBufferPromise as fromBufferPromise2 } from "yauzl";
import { crc32 as crc322 } from "node:zlib";
import { SaxesParser as SaxesParser4 } from "saxes";
var large2 = "\u529E\u516C\u6587\u6863\u5C55\u5F00\u8D85\u9650\uFF0C\u8BF7\u62C6\u5206\u6587\u4EF6\u540E\u91CD\u8BD5";
var damaged = "\u529E\u516C\u6587\u6863\u5185\u5BB9\u635F\u574F\u6216\u4E0E\u683C\u5F0F\u4E0D\u7B26\uFF0C\u8BF7\u7528 Office \u6216 WPS \u91CD\u65B0\u4FDD\u5B58";
var maxXml = 32 << 20;
var maxExpanded = 128 << 20;
var maxParts = 1e5;
async function xmlParts(bytes2, presentation2, visit2) {
  ensure(bytes2.readUInt32LE() === 67324752, damaged);
  const zip = await fromBufferPromise2(bytes2, {
    autoClose: false,
    validateEntrySizes: true,
    strictFileNames: true
  });
  try {
    ensure(zip.entryCount <= 2e4, large2);
    const parts = /* @__PURE__ */ new Map();
    let expanded = 0;
    for await (const e of zip.eachEntry()) {
      ensure(!parts.has(e.fileName), damaged);
      ensure(!e.isEncrypted(), "\u529E\u516C\u6587\u6863\u5DF2\u52A0\u5BC6\uFF0C\u8BF7\u63D0\u4F9B\u6709\u6743\u8BFB\u53D6\u7684\u672A\u52A0\u5BC6\u526F\u672C");
      parts.set(e.fileName, e);
    }
    ensure(parts.has(presentation2 ? "ppt/presentation.xml" : "xl/workbook.xml"), damaged);
    for (const [name, e] of parts) {
      const read = presentation2 && /^ppt\/(?:presentation\.xml|_rels\/presentation\.xml\.rels|slides\/slide\d+\.xml)$/.test(name);
      if (presentation2 && !read || name.endsWith("/")) continue;
      ensure(e.uncompressedSize <= maxXml && expanded + e.uncompressedSize <= maxExpanded, large2);
      const stream = await zip.openReadStreamPromise(e);
      const chunks = [];
      let length = 0, crc = 0;
      for await (const chunk of stream) {
        length += chunk.length;
        expanded += chunk.length;
        ensure(length <= maxXml && expanded <= maxExpanded, large2);
        crc = crc322(chunk, crc);
        if (read) chunks.push(chunk);
      }
      ensure(length === e.uncompressedSize && crc === e.crc32, damaged);
      if (read) visit2(name, new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
    }
  } finally {
    zip.close();
  }
}
var ole = (bytes2) => ensure(bytes2.subarray(0, 8).toString("hex") === "d0cf11e0a1b11ae1", damaged);
async function spreadsheet(bytes2, format2) {
  if (format2 === "xls") ole(bytes2);
  else await xmlParts(bytes2, false, () => {
  });
  const { read, utils } = await import("@e965/xlsx");
  const book2 = read(bytes2, {
    type: "buffer",
    cellFormula: false,
    cellHTML: false,
    bookVBA: false,
    bookFiles: false
  });
  ensure(book2.SheetNames.length <= 1024, large2);
  const segments = [];
  let length = 0;
  for (const [index, name] of book2.SheetNames.entries()) {
    const sheet = book2.Sheets[name];
    if (!sheet || book2.Workbook?.Sheets?.[index]?.Hidden) continue;
    for (const address of Object.keys(sheet)) {
      if (!/^[A-Z]{1,3}[1-9]\d{0,6}$/.test(address)) continue;
      const text = utils.format_cell(sheet[address]).trim();
      if (!text) continue;
      length += text.length;
      ensure(length <= 16e6 && segments.length < maxParts, large2);
      const label = name.replace(/[^\p{L}\p{N} ._()（）-]/gu, " ").trim() || String(index + 1);
      segments.push({ location: "\u5DE5\u4F5C\u8868 " + label + " \xB7 " + address, text });
    }
  }
  ensure(segments.length, "\u672A\u63D0\u53D6\u5230\u53EF\u89C1\u5355\u5143\u683C\uFF0C\u8BF7\u68C0\u67E5\u5DE5\u4F5C\u8868\u548C\u516C\u5F0F\u8BA1\u7B97\u7ED3\u679C");
  return { text: segments.map((s) => s.text).join("\n"), segments };
}
async function presentation(bytes2, format2) {
  const slides = [];
  if (format2 === "ppt") {
    ole(bytes2);
    const { parsePpt } = await import("@file-viewer/ppt/parser");
    const doc = parsePpt(bytes2, {
      limits: {
        maxStreamBytes: 100 << 20,
        maxSlides: 5e3,
        maxShapes: 1e5,
        maxAssetBytes: 32 << 20,
        maxTextLength: 16e6
      }
    });
    for (const slide of doc.slides) {
      let collect2 = function(shapes) {
        for (const shape of shapes) {
          if (shape.text)
            for (const p of shape.text.paragraphs) lines.push(p.runs.map((r) => r.text).join(""));
          if (shape.children) collect2(shape.children);
        }
      };
      var collect = collect2;
      const lines = [];
      collect2(slide.shapes);
      slides.push(lines.join("\n").trim() || slide.name || "");
    }
  } else {
    const ids = [], targets = /* @__PURE__ */ new Map(), byPath = /* @__PURE__ */ new Map();
    let length = 0;
    await xmlParts(bytes2, true, (name, xml) => {
      const parser2 = new SaxesParser4({ xmlns: true });
      const manifest = name === "ppt/presentation.xml", rels = name.endsWith(".rels");
      let content = "", inside = false;
      parser2.on("doctype", () => ensure(false, damaged));
      parser2.on("opentag", (tag) => {
        if (manifest && tag.local === "sldId") {
          const rel = Object.values(tag.attributes).find(
            (a) => a.local === "id" && a.uri.endsWith("/relationships")
          );
          ensure(rel && ids.length < 5e3, damaged);
          ids.push(rel.value);
        } else if (rels && tag.local === "Relationship") {
          const { Target, Id, TargetMode, Type } = tag.attributes;
          if (Type?.value.endsWith("/slide") && TargetMode?.value !== "External" && /^(?:\/ppt\/)?slides\/slide\d+\.xml$/.test(Target?.value)) {
            targets.set(
              Id.value,
              Target.value.startsWith("/") ? Target.value.slice(1) : "ppt/" + Target.value
            );
          }
        } else if (!manifest && !rels && tag.local === "t" && tag.uri.endsWith("/main")) inside = true;
      });
      parser2.on("closetag", (tag) => {
        if (tag.local === "t") inside = false;
        if (tag.local === "p" || tag.local === "br") content += "\n";
      });
      const append = (text) => {
        if (!inside) return;
        length += text.length;
        ensure(length <= 16e6, large2);
        content += text;
      };
      parser2.on("text", append);
      parser2.on("cdata", append);
      parser2.write(xml).close();
      if (!manifest && !rels) byPath.set(name, content.trim());
    });
    for (const id of ids) slides.push(byPath.get(targets.get(id) || "") || "");
  }
  const segments = slides.flatMap(
    (text, i) => text.trim() ? [{ location: "\u7B2C " + (i + 1) + " \u5F20\u5E7B\u706F\u7247", text }] : []
  );
  ensure(segments.length, "\u6F14\u793A\u6587\u7A3F\u672A\u63D0\u53D6\u5230\u5E7B\u706F\u7247\u6587\u5B57\uFF0C\u8BF7\u68C0\u67E5\u539F\u4EF6\u662F\u5426\u4EC5\u542B\u56FE\u7247");
  const missing = slides.length - segments.length;
  return {
    text: segments.map((s) => s.text).join("\n\n"),
    segments,
    ...missing ? { partial: true, warning: "\u6709 " + missing + " \u5F20\u5E7B\u706F\u7247\u672A\u63D0\u53D6\u5230\u6587\u5B57\u3002" } : {}
  };
}
var office_parser_default = [
  { label: "Excel", extensions: ["xls", "xlsx"], kind: "isolated", version: 1, parse: spreadsheet },
  { label: "PowerPoint", extensions: ["ppt", "pptx"], kind: "isolated", version: 1, parse: presentation }
];

// src/sync/parsers/scan.parser.ts
var maxPixels = 32e6;
var invalid3 = "\u56FE\u7247\u683C\u5F0F\u4E0D\u7B26\u6216\u6587\u4EF6\u635F\u574F\uFF0C\u8BF7\u53E6\u5B58\u4E3A PNG \u540E\u91CD\u8BD5";
function dimensions(width, height) {
  ensure(
    width > 0 && height > 0 && width <= 32768 && height <= 32768 && width * height <= maxPixels,
    "\u626B\u63CF\u56FE\u7247\u8D85\u8FC7 3200 \u4E07\u50CF\u7D20\u6216\u5355\u8FB9\u8D85\u8FC7 32768\uFF0C\u8BF7\u5148\u7F29\u5C0F\u5C3A\u5BF8"
  );
}
async function bitmap(bytes2, signal) {
  ensure(bytes2.length >= 54 && bytes2.readUInt16LE(0) === 19778, invalid3);
  const header = bytes2.readUInt32LE(14);
  const offset = bytes2.readUInt32LE(10);
  const width = bytes2.readInt32LE(18);
  const signedHeight = bytes2.readInt32LE(22);
  const height = Math.abs(signedHeight);
  const step = bytes2.readUInt16LE(28) / 8;
  ensure(
    [40, 52, 56, 108, 124].includes(header) && bytes2.readUInt16LE(26) === 1 && (step === 3 || step === 4) && bytes2.readUInt32LE(30) === 0,
    "\u4EC5\u652F\u6301\u672A\u538B\u7F29\u7684 24 \u4F4D\u6216 32 \u4F4D BMP\uFF0C\u8BF7\u8F6C\u6362\u4E3A PNG \u540E\u91CD\u8BD5"
  );
  dimensions(width, height);
  const stride = Math.ceil(width * step / 4) * 4;
  ensure(offset >= 14 + header && offset + height * stride <= bytes2.length, invalid3);
  const rgb = Buffer.allocUnsafe(width * height * 3);
  for (let y = 0; y < height; y++) {
    if (y % 128 === 0) {
      await new Promise((resolve) => setImmediate(resolve));
      signal.throwIfAborted();
    }
    let src = offset + (signedHeight > 0 ? height - 1 - y : y) * stride;
    let dest = y * width * 3;
    for (let x = 0; x < width; x++, src += step) {
      rgb[dest++] = bytes2[src + 2];
      rgb[dest++] = bytes2[src + 1];
      rgb[dest++] = bytes2[src];
    }
  }
  const sharp = (await import("sharp")).default;
  return sharp(rgb, { raw: { width, height, channels: 3 } });
}
async function tiff(bytes2, signal) {
  ensure(["49492a00", "4d4d002a"].includes(bytes2.subarray(0, 4).toString("hex")), invalid3);
  const sharp = (await import("sharp")).default;
  const image = sharp(bytes2, {
    limitInputPixels: maxPixels,
    sequentialRead: true,
    failOn: "warning"
  }).timeout({ seconds: 30 });
  const info = await image.metadata();
  signal.throwIfAborted();
  ensure(info.format === "tiff", invalid3);
  ensure((info.pages ?? 1) === 1, "\u4EC5\u652F\u6301\u5355\u9875 TIFF\uFF0C\u8BF7\u5C06\u591A\u9875\u626B\u63CF\u4EF6\u5BFC\u51FA\u4E3A PDF \u540E\u91CD\u8BD5");
  dimensions(info.width, info.height);
  return image.rotate();
}
function preview(decode) {
  return async (bytes2, signal) => {
    signal.throwIfAborted();
    try {
      const image = await decode(bytes2, signal);
      const png = await image.timeout({ seconds: 30 }).resize(2100, 2100, { fit: "inside", withoutEnlargement: true }).png().toBuffer();
      signal.throwIfAborted();
      return png;
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof SyncFailure) throw error;
      throw new SyncFailure(invalid3);
    }
  };
}
var scan_parser_default = [
  { label: "TIFF", extensions: ["tif", "tiff"], kind: "image", version: 1, preview: preview(tiff) },
  { label: "BMP", extensions: ["bmp"], kind: "image", version: 1, preview: preview(bitmap) }
];

// src/sync/parsers/zip.parser.ts
async function documents({ entries, read }) {
  const segments = [];
  let skipped = 0, chars = 0, ordinal = 0;
  for (const [path, entry] of entries) {
    if (path.endsWith("/")) continue;
    ordinal++;
    if (!/\.(?:txt|md|markdown|rst|html?)$/i.test(path) || !eligible(entry)) {
      skipped++;
      continue;
    }
    const bytes2 = await read(path);
    const html = /\.html?$/i.test(path);
    const body = html ? htmlText(bytes2) : new TextDecoder("utf-8", { fatal: true }).decode(bytes2);
    if (body.includes("\0")) {
      skipped++;
      continue;
    }
    const screened = screenLines(body.replace(/\r\n?/g, "\n"));
    const parts = lineSegments(screened, /\.(?:md|markdown)$/i.test(path));
    if (!parts.length) skipped++;
    chars += screened.length;
    ensure(
      chars <= 16e6 && parts.length + segments.length <= 1e5,
      "ZIP \u6B63\u6587\u8D85\u8FC7 1600 \u4E07\u5B57\u7B26\u6216 10 \u4E07\u6BB5\uFF0C\u8BF7\u62C6\u5206\u538B\u7F29\u5305"
    );
    const prefix = "\u6587\u4EF6 " + ordinal + " \xB7 " + memberName(path) + " \xB7 ";
    for (const [i, part] of parts.entries()) {
      segments.push({ text: part.text, location: prefix + (html ? "\u7B2C " + (i + 1) + " \u6BB5" : part.location) });
    }
  }
  ensure(segments.length, "ZIP \u672A\u627E\u5230\u53EF\u8BFB\u6587\u6863\uFF0C\u8BF7\u4F7F\u7528\u975E\u9690\u85CF\u3001\u672A\u52A0\u5BC6\u7684\u6587\u672C\u3001Markdown \u6216 HTML");
  return {
    text: segments.map((s) => s.text).join("\n\n"),
    segments,
    ...skipped ? {
      partial: true,
      warning: "\u5DF2\u8DF3\u8FC7 " + skipped + " \u4E2A\u654F\u611F\u3001\u9690\u85CF\u3001\u52A0\u5BC6\u3001\u7A7A\u767D\u6216\u4E0D\u652F\u6301\u7684\u6587\u4EF6\u3002\u4EC5\u6536\u5F55\u6587\u672C\u3001Markdown \u548C HTML\u3002"
    } : {}
  };
}
var zip_parser_default = [
  {
    label: "ZIP \u6587\u6863",
    extensions: ["zip"],
    kind: "isolated",
    version: 1,
    parse: (bytes2) => withArchive(bytes2, documents)
  }
];

// src/sync/parsers.generated.ts
var parsers_generated_default = [...builtin_parser_default, ...chm_parser_default, ...config_parser_default, ...epub_parser_default, ...html_parser_default, ...notebook_parser_default, ...office_parser_default, ...scan_parser_default, ...svg_parser_default, ...zip_parser_default];

// src/sync/formats.ts
var formats = /* @__PURE__ */ new Map();
for (const parser2 of parsers_generated_default) for (const ext of parser2.extensions) formats.set(ext, parser2);
var parserFor = (format2) => formats.get(format2.toLowerCase());

// src/sync/parser-worker.ts
var { format, bytes } = workerData;
var parser = parserFor(format);
if (parser?.kind === "isolated") {
  try {
    const result = await parser.parse(Buffer.from(bytes.buffer), format);
    ensure(
      result.text.length <= 16e6 && result.segments.length <= 1e5,
      "\u6B63\u6587\u8D85\u8FC7 1600 \u4E07\u5B57\u7B26\u6216 10 \u4E07\u6BB5\uFF0C\u8BF7\u62C6\u5206\u6587\u4EF6"
    );
    let chars = 0;
    for (const part of result.segments) {
      chars += part.text.length;
      ensure(
        part.location.length <= 512 && chars <= 16e6 && !part.text.includes("\0"),
        "\u5206\u6BB5\u6B63\u6587\u6216\u5B9A\u4F4D\u8D85\u9650\uFF0C\u8BF7\u68C0\u67E5\u6587\u6863"
      );
    }
    parentPort.postMessage({ result });
  } catch (e) {
    const message = e instanceof SyncFailure ? e.message : String(e).includes("LIMIT_EXCEEDED") ? parser.label + " \u5C55\u5F00\u8D85\u8FC7\u9650\u5236\uFF0C\u8BF7\u62C6\u5206\u6587\u4EF6" : parser.label + " \u7ED3\u6784\u635F\u574F\u3001\u52A0\u5BC6\u6216\u683C\u5F0F\u4E0D\u7B26\uFF0C\u8BF7\u68C0\u67E5\u539F\u4EF6\u540E\u91CD\u8BD5";
    parentPort.postMessage({ message });
  }
}
