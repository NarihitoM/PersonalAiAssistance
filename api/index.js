import { configDotenv } from "dotenv";
import { createbot } from "../src/config/botconfig.js";
import { message, messageBatch } from "../src/controllers/messagecontroller.js";
import usersession from "../src/models/usersession.js";
import userquery from "../src/models/userquery.js";
import processedMessage from "../src/models/processedMessage.js";
import Reminder from "../src/models/reminder.js";
import { markOwnerActive, isOwnerActive, collectAlbum, isBotPaused, setBotPaused, getToolStats } from "../src/services/rediscache.js";
import { flushDueReminders } from "./cron/reminders.js";

configDotenv();

const token = process.env.TOKEN;
let botInstance = null;

function toEditedMessage(body) {
    const edited = body.edited_message || body.edited_business_message;
    if (!edited?.text) return null;
    return {
        ...edited,
        text: `[Activity: the user edited one of their earlier messages. The new version is:] ${edited.text}`,
        dedupSuffix: `:edit:${edited.edit_date}`
    };
}

function toReactionMessage(reaction) {
    if (!reaction?.user || reaction.user.is_bot || !reaction.new_reaction?.length) return null;
    const emojis = reaction.new_reaction
        .map(r => r.type === "emoji" ? r.emoji : r.type === "paid" ? "a paid star" : "a custom emoji")
        .join(" ");
    return {
        message_id: reaction.message_id,
        chat: reaction.chat,
        from: reaction.user,
        date: reaction.date,
        text: `[Activity: the user reacted ${emojis} to one of your earlier messages. Reply with one short, natural sentence that fits the reaction and the conversation. Only if you already responded to a reaction right before this, reply with exactly NO_REPLY instead.]`,
        dedupSuffix: `:reaction:${reaction.date}`
    };
}

const LANGUAGE_KEYBOARD = {
    inline_keyboard: [
        [
            { text: "English", callback_data: "lang:en" },
            { text: "မြန်မာ (Myanmar)", callback_data: "lang:my" }
        ],
        [
            { text: "日本語 (Japanese)", callback_data: "lang:ja" },
            { text: "ไทย (Thai)", callback_data: "lang:th" }
        ]
    ]
};

const LANGUAGE_CONFIRMATION = {
    en: "Language set to English. You can switch languages anytime using /lang.",
    my: "ဘာသာစကားကို မြန်မာဘာသာအဖြစ် သတ်မှတ်ပြီးပါပြီ။ /lang ဖြင့် ဘာသာစကားကို အချိန်မရွေး ပြောင်းလဲနိုင်ပါသည်။",
    ja: "言語を日本語に設定しました。/lang でいつでも言語を変更できます。",
    th: "ตั้งค่าภาษาเป็นภาษาไทยแล้ว คุณสามารถเปลี่ยนภาษาได้ทุกเมื่อด้วย /lang"
};

function parseLanguageChoice(text) {
    const cleaned = String(text || "").trim().toLowerCase();
    if (["en", "eng", "english"].includes(cleaned)) return "en";
    if (["my", "mm", "myanmar", "burmese", "မြန်မာ", "မြန်မာဘာသာ"].includes(cleaned)) return "my";
    if (["ja", "jp", "jpn", "japan", "japanese", "日本語", "にほんご"].includes(cleaned)) return "ja";
    if (["th", "tha", "thai", "ไทย", "ภาษาไทย"].includes(cleaned)) return "th";
    return null;
}

async function sendLanguagePicker(bot, chatid, businessConnectionId, isWelcome = false) {
    const prompt = isWelcome
        ? "Hello! This is Narihito's Personal AI Assistant.\nPlease choose your preferred language:\n\nစကားပြောလိုသော ဘာသာစကားကို ရွေးချယ်ပေးပါ။\n言語を選択してください。\nกรุณาเลือกภาษาที่ต้องการใช้งาน:"
        : "Please choose your preferred language:\n\nဘာသာစကားကို ရွေးချယ်ပေးပါ။\n言語を選択してください。\nกรุณาเลือกภาษา:";
    const options = {
        ...(businessConnectionId ? { business_connection_id: businessConnectionId } : {}),
        reply_markup: LANGUAGE_KEYBOARD
    };
    return bot.sendMessage(chatid, prompt, options);
}

async function setUserLanguage(bot, chatid, lang, businessConnectionId) {
    await usersession.findOneAndUpdate(
        { userid: String(chatid) },
        { $set: { session: "chat", language: lang } },
        { upsert: true, new: true }
    );
    await userquery.findOneAndUpdate(
        { userid: chatid },
        { $push: { messages: { role: "assistant", content: LANGUAGE_CONFIRMATION[lang] } } },
        { upsert: true }
    );
    const options = businessConnectionId ? { business_connection_id: businessConnectionId } : {};
    await bot.sendMessage(chatid, LANGUAGE_CONFIRMATION[lang], options);
}

const CLEAR_CONFIRMATION = {
    en: "Chat history cleared. Your language preference and saved long-term memory are kept.",
    my: "စကားပြောမှတ်တမ်းကို ရှင်းလင်းပြီးပါပြီ။ သင့်ဘာသာစကားနှင့် မှတ်သားထားသော အချက်အလက်များကို ဆက်လက်သိမ်းဆည်းထားပါသည်။",
    ja: "チャット履歴をクリアしました。言語設定と長期メモリは保持されています。",
    th: "ล้างประวัติการแชทแล้ว การตั้งค่าภาษาและความจำระยะยาวของคุณยังคงอยู่"
};

const HELP_TEXT = {
    en: "Narihito's Personal AI Assistant\n\nCommands:\n/start - Choose language and start\n/lang - Switch language (EN / MY / JP / TH)\n/clear - Clear chat history\n/mode - Switch reply tone (default / formal / casual)\n/help - Show this guide\n/owner - About the creator\n\nWhat I can do:\n1. Chat, answer questions, and remember facts you share\n2. Analyze and edit photos (including earlier photos)\n3. Read txt, pdf, docx, csv, xlsx, yml, and code files\n4. Create pdf, xlsx, csv, html, and code files\n5. Reply with voice notes and transcribe voice/audio/video\n6. Search the web, scrape URLs, and summarize YouTube videos\n7. Set reminders and create polls",
    my: "Narihito ၏ Personal AI Assistant\n\nCommands များ:\n/start - ဘာသာစကားရွေးပြီး စတင်ရန်\n/lang - ဘာသာစကားပြောင်းရန် (EN / MY / JP / TH)\n/clear - စကားပြောမှတ်တမ်း ရှင်းလင်းရန်\n/mode - စကားပြောပုံစံပြောင်းရန် (default / formal / casual)\n/help - လမ်းညွှန်ကြည့်ရန်\n/owner - ဖန်တီးသူအကြောင်း\n\nလုပ်ဆောင်နိုင်သည်များ:\n1. မေးခွန်းများဖြေကြားခြင်းနှင့် သင့်အချက်အလက်များမှတ်သားခြင်း\n2. ဓာတ်ပုံများစစ်ဆေးခြင်းနှင့် ပြင်ဆင်ခြင်း\n3. txt, pdf, docx, csv, xlsx, yml ဖိုင်များဖတ်ခြင်း\n4. pdf, xlsx, csv, html နှင့် code ဖိုင်များဖန်တီးခြင်း\n5. အသံဖိုင်ဖြင့်ပြန်ဖြေခြင်းနှင့် အသံ/ဗီဒီယိုစာသားပြောင်းခြင်း\n6. ဝက်ဘ်ရှာဖွေခြင်းနှင့် YouTube ဗီဒီယိုအကျဉ်းချုပ်ခြင်း\n7. Reminder သတ်မှတ်ခြင်းနှင့် Poll ဖန်တီးခြင်း",
    ja: "NarihitoのパーソナルAIアシスタント\n\nコマンド:\n/start - 言語を選んで開始\n/lang - 言語切替 (EN / MY / JP / TH)\n/clear - チャット履歴をクリア\n/mode - 口調を変更 (default / formal / casual)\n/help - ヘルプを表示\n/owner - 作成者について\n\nできること:\n1. 会話・質問対応・長期メモリ\n2. 画像の分析と編集\n3. txt, pdf, docx, csv, xlsx, yml などのファイル読込\n4. pdf, xlsx, csv, html, コードファイルの作成\n5. 音声メッセージ返信と音声・動画の文字起こし\n6. Web検索・URL取得・YouTube要約\n7. リマインダー設定と投票作成",
    th: "ผู้ช่วย AI ส่วนตัวของ Narihito\n\nคำสั่ง:\n/start - เลือกภาษาและเริ่มต้น\n/lang - เปลี่ยนภาษา (EN / MY / JP / TH)\n/clear - ล้างประวัติการแชท\n/mode - เปลี่ยนโทนการตอบ (default / formal / casual)\n/help - ดูคู่มือการใช้งาน\n/owner - เกี่ยวกับผู้สร้าง\n\nความสามารถ:\n1. คุย ตอบคำถาม และจดจำข้อมูลสำคัญของคุณ\n2. วิเคราะห์และแก้ไขรูปภาพ\n3. อ่านไฟล์ txt, pdf, docx, csv, xlsx, yml และไฟล์โค้ด\n4. สร้างไฟล์ pdf, xlsx, csv, html และไฟล์โค้ด\n5. ตอบกลับด้วยเสียงและถอดเสียงจากไฟล์เสียง/วิดีโอ\n6. ค้นหาเว็บ อ่านลิงก์ และสรุปวิดีโอ YouTube\n7. ตั้งเตือนความจำและสร้างโพล"
};

const MODE_KEYBOARD = {
    inline_keyboard: [[
        { text: "Default", callback_data: "mode:default" },
        { text: "Formal", callback_data: "mode:formal" },
        { text: "Casual", callback_data: "mode:casual" }
    ]]
};

async function fetchOpenRouterBalance() {
    const key = process.env.OPENROUTER;
    if (!key) return "Not configured";
    try {
        const [creditsRes, keyRes] = await Promise.all([
            fetch("https://openrouter.ai/api/v1/credits", { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(8000) }),
            fetch("https://openrouter.ai/api/v1/key", { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(8000) })
        ]);
        const creditsData = creditsRes.ok ? (await creditsRes.json())?.data : null;
        const keyData = keyRes.ok ? (await keyRes.json())?.data : null;
        const acctRem = creditsData ? (creditsData.total_credits - creditsData.total_usage) : null;
        const keyRem = keyData?.limit_remaining ?? null;
        const parts = [];
        if (acctRem !== null) parts.push(`Account: $${acctRem.toFixed(2)} left`);
        if (keyRem !== null) parts.push(`Key limit: $${Number(keyRem).toFixed(2)} left`);
        if (keyData?.usage_daily !== undefined) parts.push(`Today: $${Number(keyData.usage_daily).toFixed(2)}`);
        return parts.length ? parts.join(" | ") : "Unavailable";
    } catch {
        return "Unavailable";
    }
}

async function setUserMode(bot, chatid, mode, businessConnectionId) {
    await usersession.findOneAndUpdate(
        { userid: String(chatid) },
        { $set: { session: "chat", mode } },
        { upsert: true, new: true }
    );
    const options = businessConnectionId ? { business_connection_id: businessConnectionId } : {};
    await bot.sendMessage(chatid, `Reply tone mode set to: ${mode}.`, options);
}

export default async function handler(req, res) {
    if (req.method !== "POST") return res.status(200).send("Bot running ✅");

    if (!botInstance) botInstance = await createbot(token);
    const bot = botInstance;

    flushDueReminders(bot, { minIntervalMs: 30000 }).catch(() => {});

    const cq = req.body.callback_query;
    if (cq) {
        const data = String(cq.data || "");
        const chatid = cq.message?.chat?.id || cq.from?.id;
        const businessConnectionId = cq.message?.business_connection_id;
        const lang = data.startsWith("lang:") ? data.slice(5) : "";
        const mode = data.startsWith("mode:") ? data.slice(5) : "";
        if (LANGUAGE_CONFIRMATION[lang]) {
            try { await bot.answerCallbackQuery(cq.id); } catch {}
            if (cq.message?.chat?.id && cq.message?.message_id) {
                try {
                    await bot.editMessageReplyMarkup(
                        { inline_keyboard: [] },
                        { chat_id: cq.message.chat.id, message_id: cq.message.message_id }
                    );
                } catch {}
            }
            if (chatid) await setUserLanguage(bot, chatid, lang, businessConnectionId);
        } else if (["default", "formal", "casual"].includes(mode)) {
            try { await bot.answerCallbackQuery(cq.id); } catch {}
            if (cq.message?.chat?.id && cq.message?.message_id) {
                try {
                    await bot.editMessageReplyMarkup(
                        { inline_keyboard: [] },
                        { chat_id: cq.message.chat.id, message_id: cq.message.message_id }
                    );
                } catch {}
            }
            if (chatid) await setUserMode(bot, chatid, mode, businessConnectionId);
        } else {
            try { await bot.answerCallbackQuery(cq.id); } catch {}
        }
        return res.status(200).send("OK");
    }

    const msg = req.body.message || req.body.business_message || toEditedMessage(req.body) || toReactionMessage(req.body.message_reaction);

    if (msg) {
        const chatid = msg.chat.id;

        const isOwner = Boolean(process.env.CHATID && msg.from?.id === Number(process.env.CHATID));
        const parts = (msg.text || "").trim().split(/\s+/);
        const command = parts[0]?.split("@")[0]?.toLowerCase();

        if (isOwner && msg.business_connection_id && command !== "/pause" && command !== "/resume") {
            await markOwnerActive(chatid);
            return res.status(200).send("Ok");
        }

        const businessConnectionId = msg.business_connection_id;
        if (businessConnectionId && !isOwner && (await isOwnerActive(chatid) || await isBotPaused(chatid))) {
            console.log(`Owner active or bot paused in chat ${chatid}, skipping AI auto-reply`);
            return res.status(200).send("OK");
        }
        const dedupKey = `${chatid}:${msg.message_id}${msg.dedupSuffix || ""}`;
        try {
            await processedMessage.create({ key: dedupKey, chatId: String(chatid), messageId: msg.message_id });
        } catch (err) {
            if (err.code === 11000) {
                console.log(`Duplicate message ${dedupKey} skipped`);
                return res.status(200).send("OK");
            }
            console.error("dedup check failed:", err.message);
        }

        const sendReply = async (targetId, text, extra = {}) => {
            const options = { ...extra };
            if (businessConnectionId) {
                options.business_connection_id = businessConnectionId;
            }
            return await bot.sendMessage(targetId, text, options);
        };

        if (command === "/start") {
            await sendLanguagePicker(bot, chatid, businessConnectionId, true);
            return res.status(200).send("OK");
        }
        if (command === "/lang" || command === "/language") {
            const directLang = parseLanguageChoice(parts[1]);
            if (directLang) {
                await setUserLanguage(bot, chatid, directLang, businessConnectionId);
            } else {
                await sendLanguagePicker(bot, chatid, businessConnectionId, false);
            }
            return res.status(200).send("OK");
        }
        if (command === "/owner") {
            await sendReply(chatid, "Created by Narihito (Hein Htet Aung)");
            return res.status(200).send("OK");
        }
        if (command === "/clear" || command === "/reset") {
            const sess = await usersession.findOne({ userid: String(chatid) }).lean();
            const lang = sess?.language || "en";
            await userquery.findOneAndUpdate(
                { userid: chatid },
                { $set: { messages: [] } },
                { upsert: true }
            );
            await sendReply(chatid, CLEAR_CONFIRMATION[lang] || CLEAR_CONFIRMATION.en);
            return res.status(200).send("OK");
        }
        if (command === "/help") {
            const sess = await usersession.findOne({ userid: String(chatid) }).lean();
            const lang = sess?.language || "en";
            await sendReply(chatid, HELP_TEXT[lang] || HELP_TEXT.en);
            return res.status(200).send("OK");
        }
        if (command === "/mode") {
            const arg = String(parts[1] || "").trim().toLowerCase();
            if (["default", "formal", "casual"].includes(arg)) {
                await setUserMode(bot, chatid, arg, businessConnectionId);
            } else {
                await sendReply(chatid, "Choose reply tone mode:", { reply_markup: MODE_KEYBOARD });
            }
            return res.status(200).send("OK");
        }
        if (command === "/pause") {
            if (!isOwner) {
                await sendReply(chatid, "Only Narihito can use this command.");
                return res.status(200).send("OK");
            }
            const target = String(parts[1] || "").toLowerCase() === "all" ? "global" : String(chatid);
            await setBotPaused(target, true);
            await sendReply(chatid, target === "global" ? "AI auto-reply paused globally." : "AI auto-reply paused for this chat.");
            return res.status(200).send("OK");
        }
        if (command === "/resume") {
            if (!isOwner) {
                await sendReply(chatid, "Only Narihito can use this command.");
                return res.status(200).send("OK");
            }
            const target = String(parts[1] || "").toLowerCase() === "all" ? "global" : String(chatid);
            await setBotPaused(target, false);
            await sendReply(chatid, target === "global" ? "AI auto-reply resumed globally." : "AI auto-reply resumed for this chat.");
            return res.status(200).send("OK");
        }
        if (command === "/stats") {
            if (!isOwner) {
                await sendReply(chatid, "Only Narihito can use this command.");
                return res.status(200).send("OK");
            }
            const [userCount, sessionCount, pendingReminders, toolStats, openRouter, pausedGlobal] = await Promise.all([
                userquery.countDocuments(),
                usersession.countDocuments(),
                Reminder.countDocuments({ sent: false }),
                getToolStats(),
                fetchOpenRouterBalance(),
                isBotPaused("global")
            ]);
            const topTools = toolStats.length
                ? toolStats.slice(0, 6).map(([name, count]) => `- ${name}: ${count}`).join("\n")
                : "- No tool calls recorded yet";
            const summary = [
                "Bot Stats",
                `Users with history: ${userCount}`,
                `Active sessions: ${sessionCount}`,
                `Pending reminders: ${pendingReminders}`,
                `Global business auto-reply: ${pausedGlobal ? "Paused" : "Active"}`,
                `OpenRouter: ${openRouter}`,
                "",
                "Top tools:",
                topTools
            ].join("\n");
            await sendReply(chatid, summary);
            return res.status(200).send("OK");
        }

        let session;
        try {
            session = await usersession.findOne({ userid: String(chatid) });
            if (!session) {
                session = await usersession.findOneAndUpdate(
                    { userid: String(chatid) },
                    { $setOnInsert: { session: "chat", language: null, mode: "default" } },
                    { upsert: true, new: true }
                );
            }
        } catch (err) {
            console.error(err);
            return res.status(200).send("OK");
        }

        if (!session.language) {
            const textLang = parseLanguageChoice(msg.text);
            if (textLang) {
                await setUserLanguage(bot, chatid, textLang, businessConnectionId);
            } else {
                await sendLanguagePicker(bot, chatid, businessConnectionId, true);
            }
            return res.status(200).send("OK");
        }

        if (session.session === "chat") {
            const mode = session.mode || "default";
            try {
                if (msg.media_group_id) {
                    const album = await collectAlbum(msg);
                    if (!album) return res.status(200).send("OK");
                    if (album.length > 1) await messageBatch(bot)(album, businessConnectionId, 1, session.language, mode);
                    else await message(bot)(album[0], businessConnectionId, 1, session.language, mode);
                } else {
                    await message(bot)(msg, businessConnectionId, 1, session.language, mode);
                }
            } catch (err) {
                console.error("message handler failed:", err);
                try { await processedMessage.deleteOne({ key: dedupKey }); } catch {}
                throw err;
            }
        }
    }

    return res.status(200).send("OK");
}