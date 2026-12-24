import { groq, transcriptmodel, chatCompletion } from "./aiservice.js";
import { synthesizeSpeech } from "./ttsservice.js";
import { webSearch, webScrape, webCrawl, webMap, youtubeSearch, youtubeTranscript } from "./webservice.js";
import { generateImage, editImage } from "./imageservice.js";
import { analyzeImage, assertPublicHttpsUrl } from "./geminiservice.js";
import { systempromptforimage } from "../prompts/systemprompt.js";
import { tools } from "../tools/tools.js";
import userquery from "../models/userquery.js";
import Reminder from "../models/reminder.js";
import { checkDailyImageLimit, incrementDailyImageUsage } from "./rediscache.js";
import ffmpeg from "fluent-ffmpeg";
import ffmpegPath from "ffmpeg-static";
import path from "path";
import os from "os";
import fs from "fs";
import PDFDocument from "pdfkit";
import streamBuffers from "stream-buffers";
import { renderMarkdownToPdf, stripInlineMarkdown } from "../utils/markdownpdf.js";
import { withPhotoAction, withTypingAction, withChatAction, checkImageCooldown, sendBotMessage, resolveFileUrl, isFileRef, isTelegramFileUrl, fetchUrlWithRetry, buildXlsxBuffer } from "../utils/utils.js";
import { toFile } from "groq-sdk";

ffmpeg.setFfmpegPath(ffmpegPath);

const MAX_TOOL_DEPTH = 5;

async function downloadAsFile(url, baseName) {
    const res = await fetchUrlWithRetry(url, { assertUrl: assertPublicHttpsUrl });
    const ext = url.split("?")[0].split(".").pop().toLowerCase();
    return toFile(Buffer.from(await res.arrayBuffer()), `${baseName}.${ext === "oga" ? "ogg" : ext}`);
}



export async function handleAIResponse(bot, chatid, options, response, messages, depth = 0, language = "en") {
    if (depth > MAX_TOOL_DEPTH) {
        console.log(`handleAIResponse max depth ${MAX_TOOL_DEPTH} reached, stopping`);
        return;
    }
    const responseMessage = response.choices[0].message;
    const toolCall = responseMessage.tool_calls?.[0];

    if (!toolCall) {
        let aimessage = responseMessage.content;

        if (String(aimessage || "").trim() === "NO_REPLY") return;

        if (/Could not execute tool\(s\):/i.test(String(aimessage || ""))) {
            throw new Error(`Provider tool execution error: ${String(aimessage).slice(0, 200)}`);
        }

        if (!aimessage || !String(aimessage).trim()) {
            console.log("handleAIResponse: empty content, raw response:", JSON.stringify(responseMessage).slice(0, 2000));
            aimessage = responseMessage.content || "";
            if (!String(aimessage).trim() && responseMessage.tool_calls) {
                aimessage = "I found some results but couldn't format them. Please try again or ask more specifically.";
            } else if (!String(aimessage).trim()) {
                aimessage = "Sorry, I couldn't generate a response. Please try again.";
            }
        }

        await userquery.findOneAndUpdate({
            userid: chatid
        }, {
            $push: {
                messages: {
                    role: "assistant",
                    content: aimessage
                }
            }
        }, {
            upsert: true
        });

        await sendBotMessage(bot, chatid, aimessage, options);
        return;
    }

    const args = JSON.parse(toolCall.function.arguments || "{}");
    const isOwner = Boolean(process.env.CHATID && String(chatid) === String(process.env.CHATID));

    if (toolCall.function.name === "create_voice") {
        const cleanCaption = String(args.message || "").replace(/\[[^\]]*\]/g, "").replace(/\s{2,}/g, " ").trim();
        const audioTitle = String(args.audioname || "voice").trim() || "voice";
        const safeFileBase = audioTitle.replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 50) || "voice";

        try {
            const buffer = await withChatAction(bot, chatid, "upload_voice", options, () =>
                synthesizeSpeech(args.audiocontent, { language })
            );

            await bot.sendAudio(chatid, buffer, {
                ...options,
                caption: cleanCaption,
                title: audioTitle,
                performer: "Narihito Assistant"
            }, {
                filename: `${safeFileBase}.mp3`,
                contentType: "audio/mpeg"
            });

            await userquery.findOneAndUpdate({ userid: chatid }, {
                $push: { messages: { role: "assistant", content: cleanCaption || args.audiocontent } }
            }, { upsert: true });
        } catch (err) {
            console.log("Voice generation failed:", err.message);
            await sendBotMessage(bot, chatid, "Something went wrong. Please try again.", options);
        }

        return;
    }

    if (toolCall.function.name === "generate_image") {
        const daily = await checkDailyImageLimit(chatid, isOwner);
        if (!daily.allowed) {
            await sendBotMessage(bot, chatid, `You reached the daily image limit (${daily.limit} per day). Please try again tomorrow.`, options);
            return;
        }
        const cooldown = await checkImageCooldown(chatid);
        if (!cooldown.allowed) {
            await bot.sendMessage(chatid, `Please wait ${cooldown.remainingMin} more minute(s) before generating another image.`, options);
            return;
        }

        try {
            const image = await withPhotoAction(bot, chatid, options, () => generateImage(args.prompt, { timeoutMs: 60000 }));

            await incrementDailyImageUsage(chatid, isOwner);
            await userquery.findOneAndUpdate({ userid: chatid }, { lastImageGeneratedAt: new Date() });

            const sent = await bot.sendPhoto(chatid, image, {
                ...options,
                caption: args.message
            });

            const sentFileId = sent?.photo?.[sent.photo.length - 1]?.file_id;
            await userquery.findOneAndUpdate({ userid: chatid }, {
                $push: {
                    messages: { role: "assistant", content: args.message },
                    ...(sentFileId ? {
                        recentImages: {
                            $each: [{ fileId: sentFileId, caption: args.message || "", source: "assistant" }],
                            $slice: -5
                        }
                    } : {})
                },
                ...(sentFileId ? { $set: { lastImage: { fileId: sentFileId, caption: args.message || "" } } } : {})
            }, { upsert: true });
        } catch (err) {
            console.log("Image generation failed:", err.message);
            const reply = err.message === "CONTENT_FILTERED"
                ? "That prompt is near our filter limit — I already tried a softer model and it still flagged it. Please rephrase slightly with more neutral wording and try again."
                : "Something went wrong. Please try again.";
            await sendBotMessage(bot, chatid, reply, options);
            await userquery.findOneAndUpdate({ userid: chatid }, {
                $push: { messages: { role: "assistant", content: reply } }
            }, { upsert: true });
        }
        return;
    }

    if (toolCall.function.name === "edit_image") {
        const daily = await checkDailyImageLimit(chatid, isOwner);
        if (!daily.allowed) {
            await sendBotMessage(bot, chatid, `You reached the daily image limit (${daily.limit} per day). Please try again tomorrow.`, options);
            return;
        }
        const cooldown = await checkImageCooldown(chatid);
        if (!cooldown.allowed) {
            await bot.sendMessage(chatid, `Please wait ${cooldown.remainingMin} more minute(s) before editing another image.`, options);
            return;
        }

        try {
            const image = await withPhotoAction(bot, chatid, options, async () => {
                const imageUrl = await resolveFileUrl(bot, args.image_url, messages);
                await assertPublicHttpsUrl(imageUrl);
                return editImage(imageUrl, args.prompt, { timeoutMs: 60000 });
            });

            await incrementDailyImageUsage(chatid, isOwner);
            await userquery.findOneAndUpdate({ userid: chatid }, { lastImageGeneratedAt: new Date() });

            const sent = await bot.sendPhoto(chatid, image, {
                ...options,
                caption: args.message
            });

            const sentFileId = sent?.photo?.[sent.photo.length - 1]?.file_id;
            await userquery.findOneAndUpdate({ userid: chatid }, {
                $push: {
                    messages: { role: "assistant", content: args.message },
                    ...(sentFileId ? {
                        recentImages: {
                            $each: [{ fileId: sentFileId, caption: args.message || "", source: "assistant" }],
                            $slice: -5
                        }
                    } : {})
                },
                ...(sentFileId ? { $set: { lastImage: { fileId: sentFileId, caption: args.message || "" } } } : {})
            }, { upsert: true });
        } catch (err) {
            console.log("Image edit failed:", err.message);
            const reply = err.message === "CONTENT_FILTERED"
                ? "That edit is near our filter limit — I already tried a softer model and it still flagged it. Please rephrase slightly with more neutral wording and try again."
                : "Something went wrong. Please try again.";
            await sendBotMessage(bot, chatid, reply, options);
            await userquery.findOneAndUpdate({ userid: chatid }, {
                $push: { messages: { role: "assistant", content: reply } }
            }, { upsert: true });
        }
        return;
    }

    if (toolCall.function.name === "web_search") {
        let results;
        try {
            results = await withTypingAction(bot, chatid, options, () => webSearch(args.query));
        } catch (err) {
            console.log("Web search failed:", err.message);
            await sendBotMessage(bot, chatid, "Something went wrong. Please try again.", options);
            return;
        }

        const followUp = await withTypingAction(bot, chatid, options, () => chatCompletion({
            tools,
            tool_choice: "auto",
            messages: [
                ...messages,
                responseMessage,
                { role: "tool", tool_call_id: toolCall.id, content: JSON.stringify(results) }
            ]
        }));

        return handleAIResponse(bot, chatid, options, followUp, messages, depth + 1, language);
    }

    if (toolCall.function.name === "web_scrape") {
        let results;
        try {
            results = await withTypingAction(bot, chatid, options, () => webScrape(args.url, { onlyMainContent: args.onlyMainContent, formats: args.formats }));
        } catch (err) {
            console.log("Web scrape failed:", err.message);
            await sendBotMessage(bot, chatid, "Something went wrong. Please try again.", options);
            return;
        }

        const followUp = await withTypingAction(bot, chatid, options, () => chatCompletion({
            tools,
            tool_choice: "auto",
            messages: [
                ...messages,
                responseMessage,
                { role: "tool", tool_call_id: toolCall.id, content: JSON.stringify(results) }
            ]
        }));

        return handleAIResponse(bot, chatid, options, followUp, messages, depth + 1, language);
    }

    if (toolCall.function.name === "web_crawl") {
        let results;
        try {
            results = await withTypingAction(bot, chatid, options, () => webCrawl(args.url, { limit: args.limit, maxDiscoveryDepth: args.maxDiscoveryDepth }));
        } catch (err) {
            console.log("Web crawl failed:", err.message);
            await sendBotMessage(bot, chatid, "Something went wrong. Please try again.", options);
            return;
        }

        const followUp = await withTypingAction(bot, chatid, options, () => chatCompletion({
            tools,
            tool_choice: "auto",
            messages: [
                ...messages,
                responseMessage,
                { role: "tool", tool_call_id: toolCall.id, content: JSON.stringify(results) }
            ]
        }));

        return handleAIResponse(bot, chatid, options, followUp, messages, depth + 1, language);
    }

    if (toolCall.function.name === "web_map") {
        let results;
        try {
            results = await withTypingAction(bot, chatid, options, () => webMap(args.url, { limit: args.limit }));
        } catch (err) {
            console.log("Web map failed:", err.message);
            await sendBotMessage(bot, chatid, "Something went wrong. Please try again.", options);
            return;
        }

        const followUp = await withTypingAction(bot, chatid, options, () => chatCompletion({
            tools,
            tool_choice: "auto",
            messages: [
                ...messages,
                responseMessage,
                { role: "tool", tool_call_id: toolCall.id, content: JSON.stringify(results) }
            ]
        }));

        return handleAIResponse(bot, chatid, options, followUp, messages, depth + 1, language);
    }

    if (toolCall.function.name === "create_poll") {
        try {
            const opts = args.options?.slice(0, 10) || [];
            if (opts.length < 2) throw new Error("Poll needs at least 2 options");

            if (args.message) await sendBotMessage(bot, chatid, args.message, options);

            await bot.sendPoll(chatid, args.question, opts, {
                ...options,
                is_anonymous: args.is_anonymous ?? true,
                allows_multiple_answers: args.allows_multiple_answers ?? false
            });

            await userquery.findOneAndUpdate({ userid: chatid }, {
                $push: { messages: { role: "assistant", content: args.message || `Poll: ${args.question}` } }
            }, { upsert: true });
        } catch (err) {
            console.log("Create poll failed:", err.message);
            await sendBotMessage(bot, chatid, "Something went wrong. Please try again.", options);
        }
        return;
    }

    if (toolCall.function.name === "send_location") {
        try {
            if (args.message) await sendBotMessage(bot, chatid, args.message, options);

            if (args.title || args.address) {
                await bot.sendVenue(chatid, args.latitude, args.longitude, args.title || "Location", args.address || "", options);
            } else {
                await bot.sendLocation(chatid, args.latitude, args.longitude, options);
            }

            await userquery.findOneAndUpdate({ userid: chatid }, {
                $push: { messages: { role: "assistant", content: args.message || `Location: ${args.title || `${args.latitude},${args.longitude}`}` } }
            }, { upsert: true });
        } catch (err) {
            console.log("Send location failed:", err.message);
            await sendBotMessage(bot, chatid, "Something went wrong. Please try again.", options);
        }
        return;
    }

    if (toolCall.function.name === "reply_to_message") {
        await sendBotMessage(bot, chatid, args.message, {
            ...options,
            reply_to_message_id: options.incomingMessageId
        });

        await userquery.findOneAndUpdate({
            userid: chatid
        }, {
            $push: {
                messages: {
                    role: "assistant",
                    content: args.message
                }
            }
        }, {
            upsert: true
        });
        return;
    }

    if (toolCall.function.name === "youtube_search") {
        let results;
        try {
            results = await withTypingAction(bot, chatid, options, () => youtubeSearch(args.query, { limit: args.limit }));
        } catch (err) {
            console.log("YouTube search failed:", err.message);
            await sendBotMessage(bot, chatid, "Something went wrong. Please try again.", options);
            return;
        }
        const followUp = await withTypingAction(bot, chatid, options, () => chatCompletion({
            tools,
            tool_choice: "auto",
            messages: [...messages, responseMessage, { role: "tool", tool_call_id: toolCall.id, content: JSON.stringify(results) }]
        }));
        return handleAIResponse(bot, chatid, options, followUp, messages, depth + 1, language);
    }

    if (toolCall.function.name === "youtube_transcript") {
        let results;
        try {
            results = await withTypingAction(bot, chatid, options, () => youtubeTranscript(args.url));
        } catch (err) {
            console.log("YouTube transcript failed:", err.message);
            await sendBotMessage(bot, chatid, "Something went wrong. Please try again.", options);
            return;
        }
        const followUp = await withTypingAction(bot, chatid, options, () => chatCompletion({
            tools,
            tool_choice: "auto",
            messages: [...messages, responseMessage, { role: "tool", tool_call_id: toolCall.id, content: JSON.stringify(results) }]
        }));
        return handleAIResponse(bot, chatid, options, followUp, messages, depth + 1, language);
    }

    if (toolCall.function.name === "analyze_image") {
        let results;
        try {
            results = await withTypingAction(bot, chatid, options, async () => {
                const resolvedUrl = await resolveFileUrl(bot, args.image_url, messages);
                try {
                    return await analyzeImage(systempromptforimage, resolvedUrl, args.prompt || "");
                } catch (err) {
                    if (err.code === "NOT_AN_IMAGE" && !isTelegramFileUrl(resolvedUrl)) {
                        const scraped = await webScrape(resolvedUrl);
                        if (scraped?.metadata?.imageUrl) {
                            const analysis = await analyzeImage(systempromptforimage, scraped.metadata.imageUrl, args.prompt || "");
                            return `${analysis}\n\nPage title: ${scraped.metadata.title || ""}\nSource: ${scraped.url}`;
                        }
                        return scraped;
                    }
                    throw err;
                }
            });
        } catch (err) {
            console.log("Analyze image failed:", err.message);
            await sendBotMessage(bot, chatid, "Something went wrong. Please try again.", options);
            return;
        }
        const followUp = await withTypingAction(bot, chatid, options, () => chatCompletion({
            tools,
            tool_choice: "auto",
            messages: [...messages, responseMessage, { role: "tool", tool_call_id: toolCall.id, content: JSON.stringify({ analysis: results, image_url: args.image_url }) }]
        }));
        return handleAIResponse(bot, chatid, options, followUp, messages, depth + 1, language);
    }

    if (toolCall.function.name === "transcribe_audio") {
        let results;
        try {
            results = await withTypingAction(bot, chatid, options, async () => {
                const audioUrl = await resolveFileUrl(bot, args.audio_url, messages);
                await assertPublicHttpsUrl(audioUrl);
                const source = isFileRef(args.audio_url) || isTelegramFileUrl(audioUrl)
                    ? { file: await downloadAsFile(audioUrl, "audio") }
                    : { url: audioUrl };
                const tr = await groq.audio.transcriptions.create({
                    model: transcriptmodel,
                    ...source,
                    prompt: args.prompt || undefined,
                    language: "en"
                });
                return tr.text || tr;
            });
        } catch (err) {
            console.log("Transcribe audio failed:", err.message);
            await sendBotMessage(bot, chatid, "Something went wrong. Please try again.", options);
            return;
        }
        const followUp = await withTypingAction(bot, chatid, options, () => chatCompletion({
            tools,
            tool_choice: "auto",
            messages: [...messages, responseMessage, { role: "tool", tool_call_id: toolCall.id, content: JSON.stringify({ transcript: results, audio_url: args.audio_url }) }]
        }));
        return handleAIResponse(bot, chatid, options, followUp, messages, depth + 1, language);
    }

    if (toolCall.function.name === "transcribe_video") {
        let results;
        try {
            results = await withTypingAction(bot, chatid, options, async () => {
                const videoUrl = await resolveFileUrl(bot, args.video_url, messages);
                const res = await fetchUrlWithRetry(videoUrl, { assertUrl: assertPublicHttpsUrl });
                const tmpVideoPath = path.join(os.tmpdir(), `${Date.now()}-toolvideo.mp4`);
                const tmpAudioPath = path.join(os.tmpdir(), `${Date.now()}-toolvideo.mp3`);
                try {
                    fs.writeFileSync(tmpVideoPath, Buffer.from(await res.arrayBuffer()));
                    await new Promise((resolve, reject) => {
                        ffmpeg(tmpVideoPath).noVideo().audioCodec("libmp3lame").audioBitrate(128).format("mp3").save(tmpAudioPath).on("end", resolve).on("error", reject);
                    });
                    const transcript = await groq.audio.transcriptions.create({
                        model: transcriptmodel,
                        file: fs.createReadStream(tmpAudioPath),
                        language: "en",
                        response_format: "verbose_json",
                        timestamp_granularities: ["word", "segment"]
                    });
                    return transcript.segments || transcript;
                } finally {
                    fs.unlink(tmpVideoPath, () => {});
                    fs.unlink(tmpAudioPath, () => {});
                }
            });
        } catch (err) {
            console.log("Transcribe video failed:", err.message);
            await sendBotMessage(bot, chatid, "Something went wrong. Please try again.", options);
            return;
        }
        const followUp = await withTypingAction(bot, chatid, options, () => chatCompletion({
            tools,
            tool_choice: "auto",
            messages: [...messages, responseMessage, { role: "tool", tool_call_id: toolCall.id, content: JSON.stringify({ transcript: results, video_url: args.video_url, caption: args.caption || "" }) }]
        }));
        return handleAIResponse(bot, chatid, options, followUp, messages, depth + 1, language);
    }

    if (toolCall.function.name === "edit_file") {
        const user = await userquery.findOne({ userid: chatid });
        const lastFile = user?.lastFile;
        if (!lastFile?.filecontent) {
            const reply = "There is no file to edit yet. Please send a file or ask me to create one first.";
            await sendBotMessage(bot, chatid, reply, options);
            await userquery.findOneAndUpdate({ userid: chatid }, {
                $push: { messages: { role: "assistant", content: reply } }
            }, { upsert: true });
            return;
        }

        try {
            const edited = await withChatAction(bot, chatid, "upload_document", options, () => chatCompletion({
                messages: [
                    {
                        role: "system",
                        content: `You edit files. Apply the user's instruction to the file below and return ONLY the full updated file content. Keep everything the instruction does not mention exactly as it is. No explanations, no code fences.\n\nFilename: ${lastFile.filename}\n\n${lastFile.filecontent}`
                    },
                    { role: "user", content: args.instruction }
                ]
            }));
            const newContent = String(edited.choices[0].message.content || "")
                .replace(/^```[\w-]*\n/, "")
                .replace(/\n```\s*$/, "")
                .trim();
            if (!newContent) throw new Error("empty edit result");

            await sendGeneratedFile(bot, chatid, options, {
                filename: lastFile.filename,
                filetype: lastFile.filetype,
                filecontent: newContent,
                message: args.message
            });
        } catch (err) {
            console.log("File edit failed:", err.message);
            await sendBotMessage(bot, chatid, "Something went wrong while editing the file. Please try again.", options);
        }
        return;
    }

    if (toolCall.function.name === "save_memory") {
        const fact = String(args.fact || "").trim().slice(0, 150);
        let result = { saved: false };
        if (fact) {
            const existing = await userquery.findOne({ userid: chatid });
            const current = Array.isArray(existing?.memories) ? existing.memories : [];
            const deduped = current.filter(m => m.toLowerCase() !== fact.toLowerCase());
            deduped.push(fact);
            const trimmed = deduped.slice(-20);
            await userquery.findOneAndUpdate(
                { userid: chatid },
                { $set: { memories: trimmed } },
                { upsert: true }
            );
            result = { saved: true, total: trimmed.length };
        }
        const followUp = await withTypingAction(bot, chatid, options, () => chatCompletion({
            tools,
            tool_choice: "auto",
            messages: [...messages, responseMessage, { role: "tool", tool_call_id: toolCall.id, content: JSON.stringify(result) }]
        }));
        return handleAIResponse(bot, chatid, options, followUp, messages, depth + 1, language);
    }

    if (toolCall.function.name === "forget_memory") {
        const keyword = String(args.keyword || "").trim().toLowerCase();
        const existing = await userquery.findOne({ userid: chatid });
        const current = Array.isArray(existing?.memories) ? existing.memories : [];
        const remaining = keyword ? current.filter(m => !m.toLowerCase().includes(keyword)) : current;
        const removed = current.length - remaining.length;
        if (removed > 0) {
            await userquery.findOneAndUpdate(
                { userid: chatid },
                { $set: { memories: remaining } },
                { upsert: true }
            );
        }
        const followUp = await withTypingAction(bot, chatid, options, () => chatCompletion({
            tools,
            tool_choice: "auto",
            messages: [...messages, responseMessage, { role: "tool", tool_call_id: toolCall.id, content: JSON.stringify({ removed, remaining: remaining.length }) }]
        }));
        return handleAIResponse(bot, chatid, options, followUp, messages, depth + 1, language);
    }

    if (toolCall.function.name === "set_reminder") {
        const remindAt = new Date(args.remind_at_iso);
        if (Number.isNaN(remindAt.getTime()) || remindAt.getTime() <= Date.now()) {
            const followUp = await withTypingAction(bot, chatid, options, () => chatCompletion({
                tools,
                tool_choice: "auto",
                messages: [...messages, responseMessage, { role: "tool", tool_call_id: toolCall.id, content: JSON.stringify({ error: "remind_at_iso must be a valid future UTC ISO timestamp" }) }]
            }));
            return handleAIResponse(bot, chatid, options, followUp, messages, depth + 1, language);
        }
        const repeatCount = Math.min(20, Math.max(1, parseInt(args.repeat_count, 10) || 1));
        const intervalMinutes = repeatCount > 1 ? Math.max(1, Number(args.interval_minutes) || 60) : 0;
        const cleanText = String(args.text || "").replace(/^reminder\s*:\s*/i, "").trim().slice(0, 500);
        const reply = String(args.message || `Reminder set for ${remindAt.toUTCString()}.`).trim();
        const sentMsg = await sendBotMessage(bot, chatid, reply, options);

        let pinnedMessageId = null;
        if (sentMsg?.message_id) {
            try {
                const pinOptions = {
                    disable_notification: true,
                    ...(options.business_connection_id ? { business_connection_id: options.business_connection_id } : {})
                };
                await bot.pinChatMessage(chatid, sentMsg.message_id, pinOptions);
                pinnedMessageId = sentMsg.message_id;
            } catch {}
        }

        await Reminder.create({
            chatId: String(chatid),
            businessConnectionId: options.business_connection_id || null,
            text: cleanText,
            remindAt,
            remainingCount: repeatCount,
            intervalMinutes,
            pinnedMessageId
        });
        await userquery.findOneAndUpdate({ userid: chatid }, {
            $push: { messages: { role: "assistant", content: reply } }
        }, { upsert: true });
        return;
    }

    if (toolCall.function.name === "list_reminders") {
        const upcoming = await Reminder.find({ chatId: String(chatid), sent: false })
            .sort({ remindAt: 1 })
            .limit(10)
            .lean();
        const items = upcoming.map(r => ({
            id: String(r._id),
            text: r.text,
            remindAtUtc: r.remindAt.toISOString(),
            remainingCount: r.remainingCount ?? 1,
            intervalMinutes: r.intervalMinutes ?? 0
        }));
        const followUp = await withTypingAction(bot, chatid, options, () => chatCompletion({
            tools,
            tool_choice: "auto",
            messages: [...messages, responseMessage, { role: "tool", tool_call_id: toolCall.id, content: JSON.stringify({ reminders: items }) }]
        }));
        return handleAIResponse(bot, chatid, options, followUp, messages, depth + 1, language);
    }

    if (toolCall.function.name === "update_reminder") {
        let target = null;
        if (args.reminder_id && /^[a-f0-9]{24}$/i.test(String(args.reminder_id).trim())) {
            target = await Reminder.findOne({ _id: String(args.reminder_id).trim(), chatId: String(chatid), sent: false });
        }
        if (!target) {
            target = await Reminder.findOne({ chatId: String(chatid), sent: false }).sort({ createdAt: -1 });
        }
        if (!target) {
            const followUp = await withTypingAction(bot, chatid, options, () => chatCompletion({
                tools,
                tool_choice: "auto",
                messages: [...messages, responseMessage, { role: "tool", tool_call_id: toolCall.id, content: JSON.stringify({ error: "No active reminder found to update" }) }]
            }));
            return handleAIResponse(bot, chatid, options, followUp, messages, depth + 1, language);
        }

        const updates = {};
        if (args.text) {
            updates.text = String(args.text).replace(/^reminder\s*:\s*/i, "").trim().slice(0, 500);
        }
        if (args.remind_at_iso) {
            const nextDate = new Date(args.remind_at_iso);
            if (Number.isNaN(nextDate.getTime()) || nextDate.getTime() <= Date.now()) {
                const followUp = await withTypingAction(bot, chatid, options, () => chatCompletion({
                    tools,
                    tool_choice: "auto",
                    messages: [...messages, responseMessage, { role: "tool", tool_call_id: toolCall.id, content: JSON.stringify({ error: "remind_at_iso must be a valid future UTC ISO timestamp" }) }]
                }));
                return handleAIResponse(bot, chatid, options, followUp, messages, depth + 1, language);
            }
            updates.remindAt = nextDate;
        }
        if (args.repeat_count !== undefined) {
            const count = Math.min(20, Math.max(1, parseInt(args.repeat_count, 10) || 1));
            updates.remainingCount = count;
            if (count === 1) updates.intervalMinutes = 0;
        }
        if (args.interval_minutes !== undefined) {
            const nextCount = updates.remainingCount ?? target.remainingCount ?? 1;
            updates.intervalMinutes = nextCount > 1 ? Math.max(1, Number(args.interval_minutes) || 60) : 0;
        }

        const reply = String(args.message || "Reminder updated.").trim();
        const sentMsg = await sendBotMessage(bot, chatid, reply, options);

        if (target.pinnedMessageId) {
            try {
                await bot.unpinChatMessage(chatid, {
                    message_id: target.pinnedMessageId,
                    ...(options.business_connection_id ? { business_connection_id: options.business_connection_id } : {})
                });
            } catch {}
        }
        if (sentMsg?.message_id) {
            try {
                await bot.pinChatMessage(chatid, sentMsg.message_id, {
                    disable_notification: true,
                    ...(options.business_connection_id ? { business_connection_id: options.business_connection_id } : {})
                });
                updates.pinnedMessageId = sentMsg.message_id;
            } catch {}
        }

        if (Object.keys(updates).length) {
            await Reminder.updateOne({ _id: target._id }, { $set: updates });
        }
        await userquery.findOneAndUpdate({ userid: chatid }, {
            $push: { messages: { role: "assistant", content: reply } }
        }, { upsert: true });
        return;
    }

    if (toolCall.function.name === "cancel_reminder") {
        const rawId = String(args.reminder_id || "").trim();
        let cancelled = [];
        if (rawId.toLowerCase() === "all") {
            cancelled = await Reminder.find({ chatId: String(chatid), sent: false }).lean();
            if (cancelled.length) {
                await Reminder.deleteMany({ chatId: String(chatid), sent: false });
            }
        } else {
            let deleted = null;
            if (/^[a-f0-9]{24}$/i.test(rawId)) {
                deleted = await Reminder.findOneAndDelete({ _id: rawId, chatId: String(chatid), sent: false }).lean();
            }
            if (!deleted) {
                const latest = await Reminder.findOne({ chatId: String(chatid), sent: false }).sort({ createdAt: -1 }).lean();
                if (latest) {
                    await Reminder.deleteOne({ _id: latest._id });
                    deleted = latest;
                }
            }
            if (deleted) cancelled = [deleted];
        }
        if (!cancelled.length) {
            const followUp = await withTypingAction(bot, chatid, options, () => chatCompletion({
                tools,
                tool_choice: "auto",
                messages: [...messages, responseMessage, { role: "tool", tool_call_id: toolCall.id, content: JSON.stringify({ error: "No active reminder found to cancel" }) }]
            }));
            return handleAIResponse(bot, chatid, options, followUp, messages, depth + 1, language);
        }
        for (const item of cancelled) {
            if (item.pinnedMessageId) {
                try {
                    await bot.unpinChatMessage(chatid, {
                        message_id: item.pinnedMessageId,
                        ...(options.business_connection_id ? { business_connection_id: options.business_connection_id } : {})
                    });
                } catch {}
            }
        }
        const reply = String(args.message || "Reminder cancelled.").trim();
        await sendBotMessage(bot, chatid, reply, options);
        await userquery.findOneAndUpdate({ userid: chatid }, {
            $push: { messages: { role: "assistant", content: reply } }
        }, { upsert: true });
        return;
    }

    // create_file
    await sendGeneratedFile(bot, chatid, options, args);
}

const KATEX_HEAD = `<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css">
<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.js"></script>
<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/contrib/auto-render.min.js" onload="renderMathInElement(document.body, { delimiters: [{ left: '$$', right: '$$', display: true }, { left: '\\\\[', right: '\\\\]', display: true }, { left: '$', right: '$', display: false }, { left: '\\\\(', right: '\\\\)', display: false }] })"></script>`;

function withMathRendering(html) {
    if (!/\$|\\\(|\\\[/.test(html) || html.includes("katex")) return html;
    if (/<\/head>/i.test(html)) return html.replace(/<\/head>/i, (head) => `${KATEX_HEAD}\n${head}`);
    return `${KATEX_HEAD}\n${html}`;
}

function normalizeFileType(filetype, filename) {
    const cleaned = String(filetype || "")
        .replace(/<value#[a-f0-9]+>/gi, "")
        .trim()
        .toLowerCase()
        .replace(/^\./, "");
    const ext = path.extname(String(filename || "")).toLowerCase().replace(/^\./, "");
    const raw = cleaned || ext || "txt";
    if (raw === "md") return "markdown";
    if (raw === "yml") return "yaml";
    if (raw === "xlsx" || raw === "xls" || raw === "sheet" || raw === "spreadsheet") return "xlsx";
    return raw;
}

async function sendGeneratedFile(bot, chatid, options, { filename, filetype, filecontent, message }) {
    let safeFilename = path.basename(String(filename || "file.txt").replace(/<value#[a-f0-9]+>/gi, "").trim()) || "file.txt";
    const normalizedType = normalizeFileType(filetype, safeFilename);
    if (normalizedType === "xlsx" && !safeFilename.toLowerCase().endsWith(".xlsx")) {
        safeFilename = `${safeFilename.replace(/\.[^.]+$/, "")}.xlsx`;
    }

    await withChatAction(bot, chatid, "upload_document", options, async () => {
        await userquery.findOneAndUpdate({ userid: chatid }, {
            $push: { messages: { role: "assistant", content: `${message}\n[Sent file: ${safeFilename}. To change this file later, call edit_file.]` } },
            $set: { lastFile: { filename: safeFilename, filetype: normalizedType, filecontent } }
        }, { upsert: true });

        if (normalizedType === "pdf") {
            const pdfDoc = new PDFDocument({ margin: 50 });
            const writableStream = new streamBuffers.WritableStreamBuffer();

            pdfDoc.pipe(writableStream);
            renderMarkdownToPdf(pdfDoc, filecontent);
            pdfDoc.end();

            await new Promise(resolve => writableStream.on("close", resolve));

            await bot.sendDocument(chatid, writableStream.getContents(), {
                ...options,
                title: safeFilename,
                caption: message
            }, { filename: safeFilename, contentType: "application/pdf" });
        } else if (normalizedType === "xlsx") {
            const xlsxBuffer = buildXlsxBuffer(filecontent, safeFilename.replace(/\.xlsx$/i, ""));
            await bot.sendDocument(chatid, xlsxBuffer, {
                ...options,
                caption: message
            }, {
                filename: safeFilename,
                contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            });
        } else {
            const filePath = path.join(os.tmpdir(), safeFilename);
            const content = normalizedType === "txt" || normalizedType === "text"
                ? stripInlineMarkdown(filecontent)
                : normalizedType === "html"
                    ? withMathRendering(filecontent)
                    : filecontent;
            fs.writeFileSync(filePath, content, "utf-8");

            try {
                await bot.sendDocument(chatid, filePath, {
                    ...options,
                    caption: message
                });
            } finally {
                fs.unlink(filePath, () => {});
            }
        }
    });
}
