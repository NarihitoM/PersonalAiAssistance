import telegramifyMarkdown from "telegramify-markdown";
import userquery from "../models/userquery.js";
import PDFParser from "pdf2json";
import zlib from "zlib";

export const IMAGE_COOLDOWN_MS = 1 * 60 * 1000;

const FILE_REF_PREFIX = "tg-file:";
const FILE_REF_PATTERN = /tg-file:([A-Za-z0-9_-]+)/g;
const TELEGRAM_FILE_URL_PREFIX = "https://api.telegram.org/file/bot";

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

export function fileRef(fileId) {
    return `${FILE_REF_PREFIX}${fileId}`;
}

export function isFileRef(value) {
    return String(value || "").trim().startsWith(FILE_REF_PREFIX);
}

export function isTelegramFileUrl(value) {
    return String(value || "").trim().startsWith(TELEGRAM_FILE_URL_PREFIX);
}

function isNonRetryableTelegramError(err) {
    const msg = String(err?.message || "");
    const status = err?.response?.statusCode;
    if (status === 400 || status === 401 || status === 403) return true;
    return /400 Bad Request|wrong file_id|invalid file_id|file is too big|not found/i.test(msg);
}

export async function getTelegramFileLink(bot, fileId, retries = 3) {
    let lastErr;
    for (let attempt = 1; attempt <= retries; attempt++) {
        try {
            return await bot.getFileLink(fileId);
        } catch (err) {
            lastErr = err;
            if (isNonRetryableTelegramError(err) || attempt === retries) throw err;
            await sleep(400 * attempt);
        }
    }
    throw lastErr;
}

export function extractFileIds(messages = []) {
    const ids = [];
    const seen = new Set();
    for (let i = messages.length - 1; i >= 0; i--) {
        const content = messages[i]?.content;
        if (typeof content !== "string") continue;
        const matches = [...content.matchAll(FILE_REF_PATTERN)];
        for (let j = matches.length - 1; j >= 0; j--) {
            const id = matches[j][1];
            if (id && !seen.has(id)) {
                seen.add(id);
                ids.push(id);
            }
        }
    }
    return ids;
}

function levenshtein(a, b) {
    const m = a.length;
    const n = b.length;
    if (m === 0) return n;
    if (n === 0) return m;
    let prev = new Array(n + 1);
    let curr = new Array(n + 1);
    for (let j = 0; j <= n; j++) prev[j] = j;
    for (let i = 1; i <= m; i++) {
        curr[0] = i;
        for (let j = 1; j <= n; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
        }
        [prev, curr] = [curr, prev];
    }
    return prev[n];
}

function matchKnownFileId(candidate, knownIds) {
    if (!candidate || !knownIds.length) return null;
    if (knownIds.includes(candidate)) return candidate;

    if (candidate.length >= 12) {
        const substrMatch = knownIds.find(id => id.includes(candidate) || candidate.includes(id));
        if (substrMatch) return substrMatch;
    }

    let bestId = null;
    let bestScore = 0;
    for (const id of knownIds) {
        const maxLen = Math.max(candidate.length, id.length);
        if (maxLen === 0) continue;
        const dist = levenshtein(candidate, id);
        const score = 1 - dist / maxLen;
        if (score > bestScore) {
            bestScore = score;
            bestId = id;
        }
    }
    return bestScore >= 0.6 ? bestId : null;
}

function cleanUrlInput(value) {
    return String(value || "")
        .trim()
        .replace(/^["'`<(\[]+/, "")
        .replace(/["'`>)\],.;]+$/, "")
        .trim();
}

export async function resolveFileUrl(bot, value, contextMessages = []) {
    const cleaned = cleanUrlInput(value);
    const knownIds = extractFileIds(contextMessages);

    const prefixed = cleaned.match(/^(?:https?:\/\/)?tg[-_]file:(.+)$/i);
    if (prefixed) {
        const rawId = cleanUrlInput(prefixed[1]).split(/\s+/)[0];
        const matched = matchKnownFileId(rawId, knownIds) || rawId;
        try {
            return await getTelegramFileLink(bot, matched);
        } catch (err) {
            if (knownIds.length > 0 && knownIds[0] !== matched && isNonRetryableTelegramError(err)) {
                return getTelegramFileLink(bot, knownIds[0]);
            }
            throw err;
        }
    }

    const bareMatch = matchKnownFileId(cleaned, knownIds);
    if (bareMatch) {
        return getTelegramFileLink(bot, bareMatch);
    }

    if (/^https:\/\//i.test(cleaned)) {
        return cleaned;
    }

    if (knownIds.length > 0) {
        return getTelegramFileLink(bot, knownIds[0]);
    }

    return cleaned;
}

export async function fetchUrlWithRetry(rawUrl, { assertUrl, signal, timeoutMs = 20000, retries = 3, maxRedirects = 3 } = {}) {
    let lastErr;
    for (let attempt = 1; attempt <= retries; attempt++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(new Error(`Request timed out after ${timeoutMs}ms`)), timeoutMs);
        const onExternalAbort = () => controller.abort(signal.reason);
        if (signal) {
            if (signal.aborted) {
                clearTimeout(timer);
                throw signal.reason || new Error("Request aborted");
            }
            signal.addEventListener("abort", onExternalAbort, { once: true });
        }

        try {
            let currentUrl = rawUrl;
            for (let hops = 0; hops <= maxRedirects; hops++) {
                if (assertUrl) await assertUrl(currentUrl);
                const res = await fetch(currentUrl, { signal: controller.signal, redirect: "manual" });

                if (res.status >= 300 && res.status < 400) {
                    const location = res.headers.get("location");
                    if (!location) throw new Error(`Redirect without location header: ${res.status}`);
                    if (hops === maxRedirects) throw new Error("Too many redirects");
                    currentUrl = new URL(location, currentUrl).toString();
                    continue;
                }

                if (res.ok) return res;

                const retryable = res.status >= 500 || res.status === 429 || (isTelegramFileUrl(currentUrl) && res.status === 404);
                const err = new Error(`Failed to fetch URL: ${res.status}`);
                err.retryable = retryable;
                throw err;
            }
        } catch (err) {
            lastErr = err;
            const nonRetryable = err.retryable === false || signal?.aborted || /Only https URLs are allowed|disallowed address|Invalid URL|Too many redirects/i.test(err.message || "");
            if (nonRetryable || attempt === retries) throw err;
            await sleep(400 * attempt);
        } finally {
            clearTimeout(timer);
            if (signal) signal.removeEventListener("abort", onExternalAbort);
        }
    }
    throw lastErr;
}

export async function withPhotoAction(bot, chatid, options, task) {
    try { await bot.sendChatAction(chatid, "upload_photo", options); } catch {}
    const interval = setInterval(() => { bot.sendChatAction(chatid, "upload_photo", options).catch(() => {}); }, 4000);
    try {
        return await task();
    } finally {
        clearInterval(interval);
    }
}

export async function withTypingAction(bot, chatid, options, task) {
    try { await bot.sendChatAction(chatid, "typing", options); } catch {}
    const interval = setInterval(() => { bot.sendChatAction(chatid, "typing", options).catch(() => {}); }, 4000);
    try {
        return await task();
    } finally {
        clearInterval(interval);
    }
}

export async function withChatAction(bot, chatid, action, options, task) {
    try { await bot.sendChatAction(chatid, action, options); } catch {}
    const interval = setInterval(() => { bot.sendChatAction(chatid, action, options).catch(() => {}); }, 4000);
    try {
        return await task();
    } finally {
        clearInterval(interval);
    }
}

export async function checkImageCooldown(chatid) {
    const user = await userquery.findOne({ userid: chatid });
    const last = user?.lastImageGeneratedAt;
    if (last && Date.now() - last.getTime() < IMAGE_COOLDOWN_MS) {
        const remainingMin = Math.ceil((IMAGE_COOLDOWN_MS - (Date.now() - last.getTime())) / 60000);
        return { allowed: false, remainingMin };
    }
    return { allowed: true };
}

const TELEGRAM_MESSAGE_LIMIT = 4096;

function splitMessage(text, limit = TELEGRAM_MESSAGE_LIMIT) {
    if (text.length <= limit) return [text];

    const chunks = [];
    let rest = text;
    while (rest.length > limit) {
        let splitAt = rest.lastIndexOf("\n", limit);
        if (splitAt < limit * 0.5) splitAt = rest.lastIndexOf(" ", limit);
        if (splitAt < limit * 0.5) splitAt = limit;
        chunks.push(rest.slice(0, splitAt));
        rest = rest.slice(splitAt).trimStart();
    }
    if (rest) chunks.push(rest);
    return chunks;
}

export async function sendBotMessage(bot, chatid, text, options = {}) {
    const cleaned = String(text || "").replace(/<\/?value#[a-f0-9]+>/gi, "");
    const safeText = cleaned.trim() ? cleaned : "Sorry, I couldn't generate a response. Please try again.";
    await bot.sendChatAction(chatid, "typing", options);

    const chunks = splitMessage(safeText);
    let firstSent = null;
    for (let i = 0; i < chunks.length; i++) {
        const sendOptions = i === 0 ? { ...options } : { ...options, reply_to_message_id: undefined };
        let sent;
        try {
            sent = await bot.sendMessage(chatid, telegramifyMarkdown(chunks[i], "remove"), { ...sendOptions, parse_mode: "MarkdownV2" });
        } catch (err) {
            console.log("sendBotMessage parse failed, falling back to plain text:", err.message);
            sent = await bot.sendMessage(chatid, chunks[i], sendOptions);
        }
        if (i === 0) firstSent = sent;
    }
    return firstSent;
}

export const getPdfTextFromUrl = async (fileUrl) => {
    const response = await fetchUrlWithRetry(fileUrl);
    const buffer = Buffer.from(await response.arrayBuffer());
    return new Promise((resolve, reject) => {
        const pdfParser = new PDFParser();
        pdfParser.on("pdfParser_dataError", err => reject(err));
        pdfParser.on("pdfParser_dataReady", pdfData => {
            try {
                const text = pdfData.Pages
                    .map(page => page.Texts
                        .map(t => {
                            try {
                                return decodeURIComponent(t.R[0].T);
                            } catch {
                                return t.R[0].T;
                            }
                        })
                        .join(" "))
                    .join("\n");
                resolve(text);
            } catch (err) {
                reject(err);
            }
        });
        pdfParser.parseBuffer(buffer);
    });
};

function decodeXmlEntities(str) {
    return str
        .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
        .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, "\"")
        .replace(/&apos;/g, "'")
        .replace(/&amp;/g, "&");
}

function extractZipEntries(buffer, matcher) {
    let eocd = -1;
    const minPos = Math.max(0, buffer.length - 65557);
    for (let i = buffer.length - 22; i >= minPos; i--) {
        if (buffer.readUInt32LE(i) === 0x06054b50) {
            eocd = i;
            break;
        }
    }
    if (eocd === -1) throw new Error("Invalid XLSX archive");

    const cdCount = buffer.readUInt16LE(eocd + 10);
    const cdOffset = buffer.readUInt32LE(eocd + 16);
    const entries = new Map();
    let pos = cdOffset;

    for (let i = 0; i < cdCount; i++) {
        if (pos + 46 > buffer.length || buffer.readUInt32LE(pos) !== 0x02014b50) break;
        const method = buffer.readUInt16LE(pos + 10);
        const compSize = buffer.readUInt32LE(pos + 20);
        const nameLen = buffer.readUInt16LE(pos + 28);
        const extraLen = buffer.readUInt16LE(pos + 30);
        const commentLen = buffer.readUInt16LE(pos + 32);
        const localOffset = buffer.readUInt32LE(pos + 42);
        const name = buffer.toString("utf-8", pos + 46, pos + 46 + nameLen);
        pos += 46 + nameLen + extraLen + commentLen;

        if (!matcher(name)) continue;
        if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) continue;
        const localNameLen = buffer.readUInt16LE(localOffset + 26);
        const localExtraLen = buffer.readUInt16LE(localOffset + 28);
        const dataStart = localOffset + 30 + localNameLen + localExtraLen;
        const raw = buffer.subarray(dataStart, dataStart + compSize);
        if (method === 0) entries.set(name, raw.toString("utf-8"));
        else if (method === 8) entries.set(name, zlib.inflateRawSync(raw).toString("utf-8"));
    }

    return entries;
}

function colRefToIndex(ref) {
    const letters = (ref || "").match(/^[A-Z]+/i)?.[0]?.toUpperCase() || "";
    let idx = 0;
    for (let i = 0; i < letters.length; i++) {
        idx = idx * 26 + (letters.charCodeAt(i) - 64);
    }
    return idx - 1;
}

function formatCsvCell(val) {
    const str = String(val ?? "");
    return /[",\r\n]/.test(str) ? `"${str.replace(/"/g, "\"\"")}"` : str;
}

function parseSharedStrings(xml) {
    if (!xml) return [];
    const strings = [];
    for (const si of xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
        const parts = [...si[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(m => decodeXmlEntities(m[1]));
        strings.push(parts.join(""));
    }
    return strings;
}

function parseWorksheetXml(xml, sharedStrings) {
    const rows = [];
    for (const rowMatch of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
        const cells = [];
        for (const cellMatch of rowMatch[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
            const attrs = cellMatch[1];
            const inner = cellMatch[2];
            const ref = attrs.match(/\br="([^"]+)"/)?.[1];
            const type = attrs.match(/\bt="([^"]+)"/)?.[1] || "";
            const colIdx = ref ? colRefToIndex(ref) : cells.length;
            if (colIdx < 0) continue;

            let value = "";
            if (type === "s") {
                const idx = Number(inner.match(/<v>([\s\S]*?)<\/v>/)?.[1]);
                value = Number.isInteger(idx) ? (sharedStrings[idx] ?? "") : "";
            } else if (type === "inlineStr") {
                value = [...inner.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(m => decodeXmlEntities(m[1])).join("");
            } else if (type === "b") {
                value = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1] === "1" ? "TRUE" : "FALSE";
            } else {
                const raw = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1];
                value = raw !== undefined ? decodeXmlEntities(raw) : "";
            }

            while (cells.length <= colIdx) cells.push("");
            cells[colIdx] = value;
        }
        if (cells.some(c => c !== "")) {
            rows.push(cells.map(formatCsvCell).join(","));
        }
    }
    return rows.join("\n");
}

export function extractXlsxText(buffer) {
    const entries = extractZipEntries(
        buffer,
        name => name === "xl/workbook.xml" || name === "xl/sharedStrings.xml" || /^xl\/worksheets\/sheet\d+\.xml$/i.test(name)
    );
    const sharedStrings = parseSharedStrings(entries.get("xl/sharedStrings.xml"));
    const workbookXml = entries.get("xl/workbook.xml") || "";
    const sheetNames = [...workbookXml.matchAll(/<sheet\b[^>]*\bname="([^"]+)"/g)].map(m => decodeXmlEntities(m[1]));

    const sheetKeys = [...entries.keys()]
        .filter(k => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
        .sort((a, b) => Number(a.match(/sheet(\d+)/i)[1]) - Number(b.match(/sheet(\d+)/i)[1]));

    if (!sheetKeys.length) throw new Error("No worksheets found in XLSX file");

    const sheets = sheetKeys.map((key, i) => ({
        name: sheetNames[i] || `Sheet${i + 1}`,
        csv: parseWorksheetXml(entries.get(key), sharedStrings)
    }));

    if (sheets.length === 1) return sheets[0].csv;
    return sheets.map(s => `--- Sheet: ${s.name} ---\n${s.csv}`).join("\n\n");
}

export const getXlsxTextFromUrl = async (fileUrl) => {
    const response = await fetchUrlWithRetry(fileUrl);
    const buffer = Buffer.from(await response.arrayBuffer());
    return extractXlsxText(buffer);
};

const CRC32_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) {
            c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        }
        table[i] = c >>> 0;
    }
    return table;
})();

function crc32(buf) {
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < buf.length; i++) {
        crc = CRC32_TABLE[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
}

function buildZipBuffer(files) {
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const [name, content] of Object.entries(files)) {
        const nameBuf = Buffer.from(name, "utf-8");
        const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf-8");
        const comp = zlib.deflateRawSync(raw);
        const checksum = crc32(raw);

        const local = Buffer.alloc(30 + nameBuf.length);
        local.writeUInt32LE(0x04034B50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(8, 8);
        local.writeUInt32LE(checksum, 14);
        local.writeUInt32LE(comp.length, 18);
        local.writeUInt32LE(raw.length, 22);
        local.writeUInt16LE(nameBuf.length, 26);
        nameBuf.copy(local, 30);
        locals.push(local, comp);

        const cd = Buffer.alloc(46 + nameBuf.length);
        cd.writeUInt32LE(0x02014B50, 0);
        cd.writeUInt16LE(20, 4);
        cd.writeUInt16LE(20, 6);
        cd.writeUInt16LE(8, 10);
        cd.writeUInt32LE(checksum, 16);
        cd.writeUInt32LE(comp.length, 20);
        cd.writeUInt32LE(raw.length, 24);
        cd.writeUInt16LE(nameBuf.length, 28);
        cd.writeUInt32LE(offset, 42);
        nameBuf.copy(cd, 46);
        centrals.push(cd);

        offset += local.length + comp.length;
    }
    const cdBuf = Buffer.concat(centrals);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054B50, 0);
    eocd.writeUInt16LE(centrals.length, 8);
    eocd.writeUInt16LE(centrals.length, 10);
    eocd.writeUInt32LE(cdBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, cdBuf, eocd]);
}

function escapeXmlValue(str) {
    return String(str ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");
}

function indexToColRef(idx) {
    let col = "";
    let n = idx + 1;
    while (n > 0) {
        const rem = (n - 1) % 26;
        col = String.fromCharCode(65 + rem) + col;
        n = Math.floor((n - 1) / 26);
    }
    return col;
}

function parseCsvRows(text) {
    const rows = [];
    let row = [];
    let field = "";
    let inQuotes = false;
    const str = String(text || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    for (let i = 0; i < str.length; i++) {
        const ch = str[i];
        if (inQuotes) {
            if (ch === "\"" && str[i + 1] === "\"") {
                field += "\"";
                i++;
            } else if (ch === "\"") {
                inQuotes = false;
            } else {
                field += ch;
            }
        } else if (ch === "\"") {
            inQuotes = true;
        } else if (ch === ",") {
            row.push(field);
            field = "";
        } else if (ch === "\n") {
            row.push(field);
            rows.push(row);
            row = [];
            field = "";
        } else {
            field += ch;
        }
    }
    if (field.length > 0 || row.length > 0) {
        row.push(field);
        rows.push(row);
    }
    return rows;
}

export function buildXlsxBuffer(csvText, sheetName = "Sheet1") {
    const safeSheet = escapeXmlValue(String(sheetName || "Sheet1").replace(/[\[\]*?:/\\]/g, "").slice(0, 31) || "Sheet1");
    const rows = parseCsvRows(csvText);
    const sheetRowsXml = rows.map((cells, rIdx) => {
        const rowNum = rIdx + 1;
        const cellsXml = cells.map((val, cIdx) => {
            const ref = `${indexToColRef(cIdx)}${rowNum}`;
            const trimmed = String(val ?? "").trim();
            if (trimmed !== "" && /^-?\d+(?:\.\d+)?$/.test(trimmed)) {
                return `<c r="${ref}"><v>${trimmed}</v></c>`;
            }
            return `<c r="${ref}" t="inlineStr"><is><t>${escapeXmlValue(val)}</t></is></c>`;
        }).join("");
        return `<row r="${rowNum}">${cellsXml}</row>`;
    }).join("");

    const files = {
        "[Content_Types].xml":
            `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
            `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
            `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
            `<Default Extension="xml" ContentType="application/xml"/>` +
            `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
            `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
            `</Types>`,
        "_rels/.rels":
            `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
            `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
            `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
            `</Relationships>`,
        "xl/workbook.xml":
            `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
            `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
            `<sheets><sheet name="${safeSheet}" sheetId="1" r:id="rId1"/></sheets>` +
            `</workbook>`,
        "xl/_rels/workbook.xml.rels":
            `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
            `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
            `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
            `</Relationships>`,
        "xl/worksheets/sheet1.xml":
            `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
            `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
            `<sheetData>${sheetRowsXml}</sheetData>` +
            `</worksheet>`
    };

    return buildZipBuffer(files);
}
