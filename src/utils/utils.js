import telegramifyMarkdown from "telegramify-markdown";
import userquery from "../models/userquery.js";
import PDFParser from "pdf2json";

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
    const safeText = text && String(text).trim() ? String(text) : "Sorry, I couldn't generate a response. Please try again.";
    await bot.sendChatAction(chatid, "typing", options);

    const chunks = splitMessage(safeText);
    for (let i = 0; i < chunks.length; i++) {
        const sendOptions = i === 0 ? { ...options } : { ...options, reply_to_message_id: undefined };
        try {
            await bot.sendMessage(chatid, telegramifyMarkdown(chunks[i], "remove"), { ...sendOptions, parse_mode: "MarkdownV2" });
        } catch (err) {
            console.log("sendBotMessage parse failed, falling back to plain text:", err.message);
            await bot.sendMessage(chatid, chunks[i], sendOptions);
        }
    }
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
