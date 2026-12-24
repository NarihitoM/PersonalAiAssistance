import mongoose from "mongoose";

const ReminderSchema = new mongoose.Schema({
    chatId: { type: String, required: true, index: true },
    businessConnectionId: { type: String, default: null },
    text: { type: String, required: true },
    remindAt: { type: Date, required: true, index: true },
    remainingCount: { type: Number, default: 1 },
    intervalMinutes: { type: Number, default: 0 },
    pinnedMessageId: { type: Number, default: null },
    sent: { type: Boolean, default: false, index: true },
    createdAt: { type: Date, default: Date.now }
});

ReminderSchema.index({ sent: 1, remindAt: 1 });

export default mongoose.model("Reminder", ReminderSchema);
