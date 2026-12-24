import { chatCompletion } from "../services/aiservice.js";
import { analyzeImage, analyzeImageBuffer } from "../services/geminiservice.js";
import { handleAIResponse } from "../services/messageservice.js";
import mammoth from "mammoth";
import { systempromptforimage, getSystemPrompt } from "../prompts/systemprompt.js";
import { tools } from "../tools/tools.js";
import userquery from "../models/userquery.js";
import ffmpeg from "fluent-ffmpeg";
import ffmpegPath from "ffmpeg-static";
import path from "path";
import os from "os";
import fs from "fs";
import { withTypingAction, sendBotMessage, getPdfTextFromUrl, getXlsxTextFromUrl, fileRef, getTelegramFileLink, fetchUrlWithRetry } from "../utils/utils.js";

ffmpeg.setFfmpegPath(ffmpegPath);

const MAX_AI_RETRIES = 3;
const MAX_RECENT_IMAGES = 5;
const HISTORY_MESSAGE_LIMIT = 12;
const TELEGRAM_MAX_FILE_SIZE = 20 * 1024 * 1024;

function describeReply(msg) {
    const r = msg.reply_to_message;
    if (!r) return "";
    const who = r.from?.is_bot ? "your earlier message" : "an earlier message";
    const quote = msg.quote?.text ? ` The user highlighted this part: "${msg.quote.text}".` : "";
    const text = r.text || r.caption;
    if (r.document) return ` [Replying to ${who} with the file "${r.document.file_name}"${text ? `, caption: "${text.slice(0, 500)}"` : ""} - if user asks to change this file, call edit_file.${quote}]`;
    if (text) return ` [Replying to ${who}: "${text.slice(0, 1500)}".${quote}]`;
    const kind = r.voice ? "voice message" : r.audio ? "audio file" : r.video ? "video" : r.sticker ? `sticker ${r.sticker.emoji || ""}` : r.poll ? `poll "${r.poll.question}"` : r.location ? "location" : "message";
    return ` [Replying to ${who}: a ${kind}.${quote}]`;
}

async function describeImage(bot, fileId, caption, label, preAnalyze) {
    const ref = fileRef(fileId);
    if (preAnalyze) {
        try {
            const analysis = await analyzeImage(systempromptforimage, await getTelegramFileLink(bot, fileId), caption);
            return `${label} at URL: ${ref} ${caption} - This image is already analyzed, do not call analyze_image for it. What the image shows: ${analysis}`;
        } catch (err) {
            console.log("Image pre-analysis failed:", err.message);
        }
    }
    return `${label} at URL: ${ref} ${caption} - Call analyze_image with image_url to inspect it before answering.`;
}

async function describeAnimation(bot, msg, options) {
    if (msg.animation.file_size > TELEGRAM_MAX_FILE_SIZE) {
        return { reject: "This animation is larger than 20MB. Please send a smaller file." };
    }
    const filelink = await getTelegramFileLink(bot, msg.animation.file_id);

    await bot.sendChatAction(msg.chat.id, "typing", options);

    const tmpAnimationPath = path.join(os.tmpdir(), `${Date.now()}-anim.mp4`);
    const tmpScreenshotDir = os.tmpdir();
    const screenshotName = `ss-anim-${Date.now()}.jpg`;
    const tmpScreenshotPath = path.join(tmpScreenshotDir, screenshotName);

    try {
        const res = await fetchUrlWithRetry(filelink);
        fs.writeFileSync(tmpAnimationPath, Buffer.from(await res.arrayBuffer()));

        await new Promise((resolve, reject) => {
            ffmpeg(tmpAnimationPath)
                .screenshots({
                    count: 1,
                    timemarks: ["0"],
                    filename: screenshotName,
                    folder: tmpScreenshotDir
                })
                .on("end", resolve)
                .on("error", reject);
        });

        const screenshotBuffer = fs.readFileSync(tmpScreenshotPath);
        const imagetext = await analyzeImageBuffer(systempromptforimage, screenshotBuffer, "", "image/jpeg");

        return { content: `Gif : ${imagetext}` };
    } finally {
        fs.unlink(tmpAnimationPath, () => {});
        fs.unlink(tmpScreenshotPath, () => {});
    }
}

const TEXT_DOCUMENT_TYPES = {
    txt: { label: "File(txt)", filetype: "txt" },
    csv: { label: "CSV", filetype: "csv" },
    tsv: { label: "CSV", filetype: "csv" },
    yml: { label: "YAML", filetype: "yaml" },
    yaml: { label: "YAML", filetype: "yaml" },
    json: { label: "JSON", filetype: "json" },
    md: { label: "Markdown", filetype: "markdown" },
    markdown: { label: "Markdown", filetype: "markdown" },
    xml: { label: "XML", filetype: "xml" },
    sql: { label: "SQL", filetype: "sql" },
    html: { label: "HTML", filetype: "html" },
    css: { label: "CSS", filetype: "css" },
    js: { label: "JS", filetype: "js" },
    py: { label: "Python", filetype: "py" }
};

function resolveDocumentKind(mime, filename) {
    const ext = path.extname(String(filename || "")).toLowerCase().replace(/^\./, "");
    if (mime?.startsWith("image/")) return { kind: "image" };
    if (mime === "application/pdf" || ext === "pdf") return { kind: "pdf" };
    if (mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" || ext === "docx") return { kind: "docx" };
    if (mime === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" || ext === "xlsx") return { kind: "xlsx" };
    if (TEXT_DOCUMENT_TYPES[ext]) return { kind: "text", ...TEXT_DOCUMENT_TYPES[ext] };
    if (mime === "text/csv" || mime === "application/csv") return { kind: "text", ...TEXT_DOCUMENT_TYPES.csv };
    if (mime === "text/yaml" || mime === "text/x-yaml" || mime === "application/yaml" || mime === "application/x-yaml") return { kind: "text", ...TEXT_DOCUMENT_TYPES.yaml };
    if (mime === "application/json") return { kind: "text", ...TEXT_DOCUMENT_TYPES.json };
    if (mime === "text/markdown") return { kind: "text", ...TEXT_DOCUMENT_TYPES.md };
    if (mime === "text/plain") return { kind: "text", ...TEXT_DOCUMENT_TYPES.txt };
    return null;
}

async function describeDocument(bot, msg, options, preAnalyze) {
    const { mime_type: mime, file_id: fileid, file_name: filename, file_size: fileSize } = msg.document;
    if (fileSize > TELEGRAM_MAX_FILE_SIZE) {
        return { reject: "This file is larger than 20MB. Telegram bots can only download files up to 20MB. Please send a smaller file." };
    }
    const captiontext = msg.caption ? `text : ${msg.caption}` : "text : Please analyse this file";
    const doc = resolveDocumentKind(mime, filename);

    if (!doc) {
        return { reject: "This file type is not supported. Supported files: txt, pdf, docx, csv, xlsx, yml/yaml, json, markdown, xml, sql, html, css, js, py, and images." };
    }

    if (doc.kind === "image") {
        return {
            content: await describeImage(bot, fileid, captiontext, "User sent an image document", preAnalyze),
            lastImage: { fileId: fileid, caption: msg.caption || "" }
        };
    }

    const filelink = await getTelegramFileLink(bot, fileid);
    await bot.sendChatAction(msg.chat.id, "typing", options);

    if (doc.kind === "text") {
        const res = await fetchUrlWithRetry(filelink);
        const data = Buffer.from(await res.arrayBuffer()).toString("utf-8");
        return {
            content: `${doc.label} : ${data},${captiontext}`,
            lastFile: { filename: filename || `file.${doc.filetype}`, filetype: doc.filetype, filecontent: data }
        };
    }
    if (doc.kind === "pdf") {
        const pdfText = await getPdfTextFromUrl(filelink);
        return {
            content: `PDF : ${pdfText},${captiontext}`,
            lastFile: { filename: filename || "file.pdf", filetype: "pdf", filecontent: pdfText }
        };
    }
    if (doc.kind === "xlsx") {
        const sheetText = await getXlsxTextFromUrl(filelink);
        const csvName = filename ? filename.replace(/\.xlsx$/i, ".csv") : "sheet.csv";
        return {
            content: `Sheet(xlsx) : ${sheetText},${captiontext}`,
            lastFile: { filename: csvName, filetype: "csv", filecontent: sheetText }
        };
    }
    if (doc.kind === "docx") {
        const res = await fetchUrlWithRetry(filelink);
        const buffer = Buffer.from(await res.arrayBuffer());
        const result = await mammoth.extractRawText({ buffer });
        return { content: `DOCX : ${result.value},${captiontext}` };
    }
    return { reject: "This file type is not supported. Supported files: txt, pdf, docx, csv, xlsx, yml/yaml, json, markdown, xml, sql, html, css, js, py, and images." };
}

async function describeMessage(bot, msg, options, { preAnalyze = false } = {}) {
    if (msg.text) {
        let replyImageId = "";
        if (msg.reply_to_message?.photo) {
            replyImageId = msg.reply_to_message.photo[msg.reply_to_message.photo.length - 1].file_id;
        } else if (msg.reply_to_message?.document?.mime_type?.startsWith("image/")) {
            replyImageId = msg.reply_to_message.document.file_id;
        }
        const replyImageUrl = replyImageId ? fileRef(replyImageId) : "";
        const replyPart = replyImageUrl
            ? ` [Replying to image at URL: ${replyImageUrl} - if user asks to edit this image, call edit_image with this image_url]`
            : describeReply(msg);
        const youtubeLink = msg.text.match(/https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?v=|shorts\/|live\/)|youtu\.be\/)[\w-]{11}\S*/)?.[0];
        const youtubePart = youtubeLink ? ` [YouTube video link detected: ${youtubeLink} - call youtube_transcript with this url to get its content before answering]` : "";
        return {
            content: `text : ${msg.text}${replyPart}${youtubePart}`,
            ...(replyImageId ? { lastImage: { fileId: replyImageId, caption: msg.reply_to_message?.caption || "" } } : {})
        };
    }

    if (msg.photo) {
        const fileId = msg.photo[msg.photo.length - 1].file_id;
        const captionmsg = msg.caption ? `Caption : ${msg.caption}` : "";
        return {
            content: await describeImage(bot, fileId, captionmsg, "User sent an image", preAnalyze),
            lastImage: { fileId, caption: msg.caption || "" }
        };
    }

    if (msg.animation) return describeAnimation(bot, msg, options);

    if (msg.document?.mime_type?.startsWith("video/")) {
        return { content: "Gif : The user sent a video file clip." };
    }

    if (msg.sticker) {
        const emoji = msg.sticker.emoji || "🫧";
        if (msg.sticker.is_video || msg.sticker.is_animated) {
            return { content: `Gif : The user sent an animated/video sticker showing the emoji: "${emoji}".` };
        }
        return { content: `User sent a sticker image at URL: ${fileRef(msg.sticker.file_id)} Emoji: ${emoji} - Call analyze_image with image_url to inspect it before answering.` };
    }

    if (msg.voice) {
        if (msg.voice.file_size > TELEGRAM_MAX_FILE_SIZE) {
            return { reject: "This voice message is larger than 20MB. Please send a smaller one." };
        }
        return { content: `User sent a voice message at URL: ${fileRef(msg.voice.file_id)} - Call transcribe_audio with audio_url to transcribe it before answering.` };
    }

    if (msg.video) {
        if (msg.video.file_size > 5 * 1024 * 1024) {
            return { reject: "This video is larger than 5MB. Please reduce the video size and send it again." };
        }
        const captiontext = msg.caption ? `Caption : ${msg.caption}` : "";
        return { content: `User sent a video at URL: ${fileRef(msg.video.file_id)} ${captiontext} - Call transcribe_video with video_url to transcribe it before answering.` };
    }

    if (msg.document) return describeDocument(bot, msg, options, preAnalyze);

    if (msg.audio) {
        if (msg.audio.file_size > TELEGRAM_MAX_FILE_SIZE) {
            return { reject: "This audio file is larger than 20MB. Please send a smaller file." };
        }
        return { content: `User sent an audio file at URL: ${fileRef(msg.audio.file_id)} Title: ${msg.audio.title || ""} Performer: ${msg.audio.performer || ""} - Call transcribe_audio with audio_url to transcribe it before answering.` };
    }

    return null;
}

const LANG_TIMEZONES = {
    "my": "Asia/Yangon",
    "th": "Asia/Bangkok",
    "ja": "Asia/Tokyo",
    "ko": "Asia/Seoul",
    "zh": "Asia/Shanghai",
    "zh-tw": "Asia/Taipei",
    "zh-hk": "Asia/Hong_Kong",
    "vi": "Asia/Ho_Chi_Minh",
    "id": "Asia/Jakarta",
    "ms": "Asia/Kuala_Lumpur",
    "hi": "Asia/Kolkata",
    "bn": "Asia/Dhaka",
    "km": "Asia/Phnom_Penh",
    "lo": "Asia/Vientiane",
    "tl": "Asia/Manila",
    "fil": "Asia/Manila",
    "en-sg": "Asia/Singapore",
    "en-gb": "Europe/London",
    "en-au": "Australia/Sydney",
    "en-nz": "Pacific/Auckland",
    "en-ca": "America/Toronto",
    "en-us": "America/New_York",
    "de": "Europe/Berlin",
    "fr": "Europe/Paris",
    "es": "Europe/Madrid",
    "it": "Europe/Rome",
    "nl": "Europe/Amsterdam",
    "pl": "Europe/Warsaw",
    "pt-br": "America/Sao_Paulo",
    "pt": "Europe/Lisbon",
    "ru": "Europe/Moscow",
    "uk": "Europe/Kyiv",
    "tr": "Europe/Istanbul",
    "ar": "Asia/Riyadh"
};

const PLACE_TIMEZONES = [
    [/\b(myanmar|burma|yangon|mandalay|mmt)\b/i, "Asia/Yangon"],
    [/\b(thailand|bangkok|chiang mai|phuket|ict)\b/i, "Asia/Bangkok"],
    [/\b(singapore|sgt)\b/i, "Asia/Singapore"],
    [/\b(malaysia|kuala lumpur|penang|myt)\b/i, "Asia/Kuala_Lumpur"],
    [/\b(japan|tokyo|osaka|kyoto|jst)\b/i, "Asia/Tokyo"],
    [/\b(korea|seoul|busan|kst)\b/i, "Asia/Seoul"],
    [/\b(china|beijing|shanghai|shenzhen|cst)\b/i, "Asia/Shanghai"],
    [/\b(taiwan|taipei)\b/i, "Asia/Taipei"],
    [/\b(hong kong|hkt)\b/i, "Asia/Hong_Kong"],
    [/\b(vietnam|hanoi|ho chi minh|saigon)\b/i, "Asia/Ho_Chi_Minh"],
    [/\b(indonesia|jakarta|bali)\b/i, "Asia/Jakarta"],
    [/\b(philippines|manila|pht)\b/i, "Asia/Manila"],
    [/\b(india|delhi|mumbai|bangalore|ist)\b/i, "Asia/Kolkata"],
    [/\b(dubai|uae|abu dhabi|gst)\b/i, "Asia/Dubai"],
    [/\b(uk|united kingdom|london|britain|gmt|bst)\b/i, "Europe/London"],
    [/\b(germany|berlin|france|paris|spain|madrid|italy|rome|cet)\b/i, "Europe/Berlin"],
    [/\b(russia|moscow|msk)\b/i, "Europe/Moscow"],
    [/\b(australia|sydney|melbourne|aest)\b/i, "Australia/Sydney"],
    [/\b(new york|est|edt|boston|miami|toronto)\b/i, "America/New_York"],
    [/\b(chicago|texas|dallas|houston)\b/i, "America/Chicago"],
    [/\b(los angeles|california|san francisco|seattle|pst|pdt)\b/i, "America/Los_Angeles"]
];

function detectUserTimezone(language, msg) {
    const text = String(msg?.text || msg?.caption || "");
    for (const [pattern, tz] of PLACE_TIMEZONES) {
        if (pattern.test(text)) return tz;
    }

    const fullCode = String(msg?.from?.language_code || "").toLowerCase();
    if (LANG_TIMEZONES[fullCode]) return LANG_TIMEZONES[fullCode];
    const baseCode = fullCode.split("-")[0];
    if (baseCode && baseCode !== "en" && LANG_TIMEZONES[baseCode]) return LANG_TIMEZONES[baseCode];

    if (language && language !== "en" && LANG_TIMEZONES[language]) {
        return LANG_TIMEZONES[language];
    }
    return "Asia/Yangon";
}

function getSenderInfo(msg) {
    const ownerId = Number(process.env.CHATID);
    const isOwner = Boolean(ownerId && msg.from?.id === ownerId);
    const senderName = [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(" ") || msg.from?.username || "";
    return { isOwner, senderName };
}

const LANGUAGE_DIRECTIVES = {
    en: "[IMPORTANT: Reply ONLY in English. Ignore the language of earlier messages.]",
    my: "[IMPORTANT: Reply ONLY in Myanmar (Burmese) script. Ignore the language of earlier messages.]",
    ja: "[IMPORTANT: Reply ONLY in Japanese (日本語). Ignore the language of earlier messages.]",
    th: "[IMPORTANT: Reply ONLY in Thai (ภาษาไทย). Ignore the language of earlier messages.]"
};

async function askAI(bot, chatid, options, content, lastFile, lastImage, attempt, senderInfo, language = "en", mode = "default", preferVoice = false, timezone = "Asia/Yangon") {
    const setFields = {
        ...(lastFile ? { lastFile } : {}),
        ...(lastImage ? { lastImage } : {})
    };
    const pushFields = {
        messages: { role: "user", content },
        ...(lastImage ? {
            recentImages: {
                $each: [{ fileId: lastImage.fileId, caption: lastImage.caption || "", source: "user" }],
                $slice: -MAX_RECENT_IMAGES
            }
        } : {})
    };
    if (attempt === 1) await userquery.findOneAndUpdate({
        userid: chatid
    }, {
        $push: pushFields,
        ...(Object.keys(setFields).length ? { $set: setFields } : {})
    }, {
        upsert: true
    });

    const historymessage = await userquery.findOne({ userid: chatid });

    const recentMessages = historymessage.messages.slice(-HISTORY_MESSAGE_LIMIT).map((element) => ({
        role: element.role,
        content: element.content
    }));
    const lastUserIdx = recentMessages.findLastIndex(m => m.role === "user");
    const langDirective = LANGUAGE_DIRECTIVES[language] || LANGUAGE_DIRECTIVES.en;
    if (lastUserIdx !== -1) {
        recentMessages[lastUserIdx] = {
            ...recentMessages[lastUserIdx],
            content: `${recentMessages[lastUserIdx].content}\n\n${langDirective}`
        };
    }

    const messages = [
        {
            role: "system",
            content: getSystemPrompt({
                ...senderInfo,
                lastImage: historymessage?.lastImage,
                recentImages: historymessage?.recentImages,
                memories: historymessage?.memories,
                language,
                mode,
                preferVoice,
                timezone
            })
        },
        ...recentMessages
    ];

    const response = await withTypingAction(bot, chatid, options, () => chatCompletion({
        tools,
        tool_choice: "auto",
        messages,
        timezone
    }));

    await handleAIResponse(bot, chatid, options, response, messages, 0, language);
}

async function handleFailure(bot, chatid, options, err, attempt, retry) {
    console.log(err);

    const networkCodes = ["ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "ECONNREFUSED", "EAI_AGAIN"];
    const isNetworkError = networkCodes.includes(err.code) || /network|fetch failed|ENOTFOUND|ETIMEDOUT/i.test(err.message || "");

    if (isNetworkError) {
        await sendBotMessage(bot, chatid, "Something went wrong. please try again.", options);
    } else if (attempt < MAX_AI_RETRIES) {
        console.log(`AI output error, retrying (${attempt}/${MAX_AI_RETRIES})`);
        await retry();
    } else {
        console.log(`AI output failed after ${MAX_AI_RETRIES} attempts, giving up silently`);
        await sendBotMessage(bot, chatid, "Something went wrong. please try again.", options);
    }
}

function buildOptions(msg, businessConnectionId) {
    const options = {};
    if (businessConnectionId) {
        options.business_connection_id = businessConnectionId;
    }
    options.incomingMessageId = msg.message_id;
    return options;
}

export const message = (bot) => async (msg, businessConnectionId, attempt = 1, language = "en", mode = "default") => {
    const chatid = msg.chat.id;
    console.log(msg);
    const options = buildOptions(msg, businessConnectionId);

    try {
        const item = await describeMessage(bot, msg, options);
        if (!item) return;
        if (item.reject) {
            await sendBotMessage(bot, chatid, item.reject, options);
            return;
        }
        const preferVoice = Boolean(msg.voice);
        const timezone = detectUserTimezone(language, msg);
        await askAI(bot, chatid, options, item.content, item.lastFile, item.lastImage, attempt, getSenderInfo(msg), language, mode, preferVoice, timezone);
    } catch (err) {
        await handleFailure(bot, chatid, options, err, attempt, () => message(bot)(msg, businessConnectionId, attempt + 1, language, mode));
    }
};

export const messageBatch = (bot) => async (msgs, businessConnectionId, attempt = 1, language = "en", mode = "default") => {
    const chatid = msgs[0].chat.id;
    console.log(`Album of ${msgs.length} items`, msgs.map(m => m.message_id));
    const options = buildOptions(msgs[0], businessConnectionId);

    try {
        const items = await withTypingAction(bot, chatid, options, () =>
            Promise.all(msgs.map(m => describeMessage(bot, m, options, { preAnalyze: true })))
        );

        const parts = [];
        let lastFile;
        let lastImage;
        items.forEach((item, i) => {
            if (!item) return;
            if (item.reject) {
                parts.push(`Item ${i + 1} was skipped: ${item.reject}`);
                return;
            }
            parts.push(`Item ${i + 1}: ${item.content}`);
            if (item.lastFile) lastFile = item.lastFile;
            if (item.lastImage) lastImage = item.lastImage;
        });
        if (!parts.length) return;

        const content = `The user sent ${msgs.length} items together in one album. Consider all of them together and reply once.\n\n${parts.join("\n\n")}`;
        const timezone = detectUserTimezone(language, msgs[0]);
        await askAI(bot, chatid, options, content, lastFile, lastImage, attempt, getSenderInfo(msgs[0]), language, mode, false, timezone);
    } catch (err) {
        await handleFailure(bot, chatid, options, err, attempt, () => messageBatch(bot)(msgs, businessConnectionId, attempt + 1, language, mode));
    }
};
