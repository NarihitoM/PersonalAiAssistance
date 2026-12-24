import { configDotenv } from "dotenv";
import { createbot } from "../../src/config/botconfig.js";
import Reminder from "../../src/models/reminder.js";

configDotenv();

let lastFlushAt = 0;

export async function flushDueReminders(bot, { minIntervalMs = 0 } = {}) {
    const now = Date.now();
    if (minIntervalMs > 0 && now - lastFlushAt < minIntervalMs) return 0;
    lastFlushAt = now;

    const due = await Reminder.find({ sent: false, remindAt: { $lte: new Date(now) } })
        .sort({ remindAt: 1 })
        .limit(50);
    if (!due.length) return 0;

    let delivered = 0;
    for (const item of due) {
        const remaining = item.remainingCount ?? 1;
        const intervalMin = item.intervalMinutes ?? 0;
        let claimed;

        const isFinal = !(remaining > 1 && intervalMin > 0);
        if (!isFinal) {
            const nextRemindAt = new Date(Math.max(now, item.remindAt.getTime()) + intervalMin * 60 * 1000);
            claimed = await Reminder.findOneAndUpdate(
                { _id: item._id, sent: false, remindAt: item.remindAt },
                { $set: { remindAt: nextRemindAt }, $inc: { remainingCount: -1 } },
                { new: true }
            );
        } else {
            claimed = await Reminder.findOneAndDelete({ _id: item._id, sent: false });
        }

        if (!claimed) continue;
        try {
            const options = item.businessConnectionId ? { business_connection_id: item.businessConnectionId } : {};
            const cleanText = String(item.text || "").replace(/^reminder\s*:\s*/i, "").trim();
            if (cleanText) {
                await bot.sendMessage(item.chatId, cleanText, options);
                delivered++;
            }
            if (isFinal && item.pinnedMessageId) {
                try {
                    await bot.unpinChatMessage(item.chatId, {
                        message_id: item.pinnedMessageId,
                        ...(item.businessConnectionId ? { business_connection_id: item.businessConnectionId } : {})
                    });
                } catch {}
            }
        } catch (err) {
            console.error(`Failed to send reminder ${item._id}:`, err.message);
        }
    }
    return delivered;
}

export default async function handler(req, res) {
    if (process.env.CRON_SECRET) {
        const auth = req.headers.authorization || "";
        if (auth !== `Bearer ${process.env.CRON_SECRET}`) {
            return res.status(401).json({ ok: false, error: "Unauthorized" });
        }
    }

    try {
        const bot = await createbot(process.env.TOKEN);
        const delivered = await flushDueReminders(bot);
        return res.status(200).json({ ok: true, delivered });
    } catch (err) {
        console.error("Reminder cron failed:", err.message);
        return res.status(500).json({ ok: false, error: err.message });
    }
}
