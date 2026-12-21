import { configDotenv } from "dotenv";
import { createbot } from "../src/config/botconfig.js";
import { message, messageBatch } from "../src/controllers/messagecontroller.js";
import usersession from "../src/models/usersession.js";
import userquery from "../src/models/userquery.js";
import processedMessage from "../src/models/processedMessage.js";
import { markOwnerActive, isOwnerActive, collectAlbum } from "../src/services/rediscache.js";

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

export default async function handler(req, res) {
    if (req.method !== "POST") return res.status(200).send("Bot running ✅");

    if (!botInstance) botInstance = await createbot(token);
    const bot = botInstance;

    const cq = req.body.callback_query;
    if (cq) {
        const data = String(cq.data || "");
        const lang = data.startsWith("lang:") ? data.slice(5) : "";
        if (LANGUAGE_CONFIRMATION[lang]) {
            const chatid = cq.message?.chat?.id || cq.from?.id;
            const businessConnectionId = cq.message?.business_connection_id;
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
        } else {
            try { await bot.answerCallbackQuery(cq.id); } catch {}
        }
        return res.status(200).send("OK");
    }

    const msg = req.body.message || req.body.business_message || toEditedMessage(req.body) || toReactionMessage(req.body.message_reaction);

    if (msg) {
        const chatid = msg.chat.id;

        if (msg.from.id === Number(process.env.CHATID) && msg.business_connection_id) {
            await markOwnerActive(chatid);
            return res.status(200).send("Ok")
        }

        const businessConnectionId = msg.business_connection_id;
        if (businessConnectionId && await isOwnerActive(chatid)) {
            console.log(`Owner active in chat ${chatid}, skipping AI auto-reply`);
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

        const sendReply = async (targetId, text) => {
            const options = {};
            if (businessConnectionId) {
                options.business_connection_id = businessConnectionId;
            }
            return await bot.sendMessage(targetId, text, options);
        };

        const parts = (msg.text || "").trim().split(/\s+/);
        const command = parts[0]?.split("@")[0]?.toLowerCase();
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

        let session;
        try {
            session = await usersession.findOne({ userid: String(chatid) });
            if (!session) {
                session = await usersession.findOneAndUpdate(
                    { userid: String(chatid) },
                    { $setOnInsert: { session: "chat", language: null } },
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
            try {
                if (msg.media_group_id) {
                    const album = await collectAlbum(msg);
                    if (!album) return res.status(200).send("OK");
                    if (album.length > 1) await messageBatch(bot)(album, businessConnectionId, 1, session.language);
                    else await message(bot)(album[0], businessConnectionId, 1, session.language);
                } else {
                    await message(bot)(msg, businessConnectionId, 1, session.language);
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