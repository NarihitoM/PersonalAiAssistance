import { geminiChatCompletion, geminiChatModel } from "./geminiservice.js";
import { isModelFailed, markModelFailed, clearModelFailed } from "./rediscache.js";
import { groq, mistral, xkiro, uno, FALLBACK_MODELS, UNO_FALLBACK_MODELS, GROQ_FALLBACK_MODEL, mistralChatModel, modelaudio, transcriptmodel } from "../config/aiconfig.js";

export { modelaudio, transcriptmodel, groq, mistral, mistralChatModel, xkiro, uno, FALLBACK_MODELS, UNO_FALLBACK_MODELS, GROQ_FALLBACK_MODEL };
export const model = FALLBACK_MODELS[0];

export async function mistralChatCompletion({ tools, messages }) {
    const res = await mistral.chat.complete({
        model: mistralChatModel,
        messages,
        tools,
        toolChoice: "auto"
    });

    const choice = res.choices[0];
    const msg = choice.message;

    return {
        choices: [{
            message: {
                role: msg.role,
                content: typeof msg.content === "string" ? msg.content : "",
                tool_calls: (msg.toolCalls || []).map((tc) => ({
                    id: tc.id,
                    type: "function",
                    function: {
                        name: tc.function.name,
                        arguments: typeof tc.function.arguments === "string"
                            ? tc.function.arguments
                            : JSON.stringify(tc.function.arguments)
                    }
                }))
            },
            finish_reason: choice.finishReason
        }]
    };
}

function formatCurrentTime(timezone = "Asia/Yangon") {
    const now = new Date();
    const utcIso = now.toISOString().replace(/\.\d{3}Z$/, "Z");
    try {
        const localStr = new Intl.DateTimeFormat("en-CA", {
            timeZone: timezone,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            hour12: false
        }).format(now).replace(",", "");
        const offsetPart = new Intl.DateTimeFormat("en-US", {
            timeZone: timezone,
            timeZoneName: "shortOffset"
        }).formatToParts(now).find(p => p.type === "timeZoneName")?.value || "";
        return `[Current time: ${localStr} ${timezone}${offsetPart ? ` (${offsetPart})` : ""} | UTC: ${utcIso}]`;
    } catch {
        return `[Current time (UTC): ${utcIso}]`;
    }
}

function withCurrentTime(messages, timezone = "Asia/Yangon") {
    const idx = messages.findLastIndex(m => m.role === "user" && typeof m.content === "string");
    if (idx === -1) return messages;
    const copy = [...messages];
    copy[idx] = { ...copy[idx], content: `${copy[idx].content}\n\n${formatCurrentTime(timezone)}` };
    return copy;
}

function stripValueTags(str) {
    return typeof str === "string" ? str.replace(/<\/?value#[a-f0-9]+>/gi, "") : str;
}

function sanitizeToolArgs(value) {
    if (typeof value === "string") return stripValueTags(value);
    if (Array.isArray(value)) return value.map(sanitizeToolArgs);
    if (value && typeof value === "object") {
        const cleaned = {};
        for (const [k, v] of Object.entries(value)) {
            cleaned[k] = sanitizeToolArgs(v);
        }
        return cleaned;
    }
    return value;
}

function assertValidResponse(res) {
    const msg = res?.choices?.[0]?.message;
    if (!msg) {
        const err = new Error("Empty model response");
        err.isToolFormatError = true;
        throw err;
    }
    const content = typeof msg.content === "string" ? msg.content : "";
    if (!msg.tool_calls?.length && /Could not execute tool\(s\):/i.test(content)) {
        const err = new Error(`Malformed tool response from provider: ${content.slice(0, 200)}`);
        err.isToolFormatError = true;
        throw err;
    }
    if (typeof msg.content === "string") {
        msg.content = stripValueTags(msg.content);
    }
    if (Array.isArray(msg.tool_calls)) {
        for (const tc of msg.tool_calls) {
            if (typeof tc?.function?.arguments !== "string") continue;
            try {
                const parsed = JSON.parse(tc.function.arguments);
                tc.function.arguments = JSON.stringify(sanitizeToolArgs(parsed));
            } catch {
                tc.function.arguments = stripValueTags(tc.function.arguments);
            }
        }
    }
    return res;
}

export async function chatCompletion(params) {
    const { timezone = "Asia/Yangon", ...rest } = params;
    params = { ...rest, messages: withCurrentTime(rest.messages, timezone) };
    let lastErr;
    for (const fallbackModel of FALLBACK_MODELS) {
        if (await isModelFailed(fallbackModel)) {
            console.log(`skip cached failed xkiro ${fallbackModel}`);
            continue;
        }
        try {
            const res = assertValidResponse(await xkiro.chat.completions.create({ ...params, model: fallbackModel }));
            await clearModelFailed(fallbackModel);
            return res;
        } catch (err) {
            console.log(`xkiro model ${fallbackModel} failed:`, err.message);
            if (!err.isToolFormatError) await markModelFailed(fallbackModel);
            lastErr = err;
        }
    }
    for (const unoModel of UNO_FALLBACK_MODELS) {
        if (await isModelFailed(unoModel)) {
            console.log(`skip cached failed uno ${unoModel}`);
            continue;
        }
        try {
            console.log(`xkiro all models failed, trying Uno ${unoModel}`);
            const res = assertValidResponse(await uno.chat.completions.create({ ...params, model: unoModel }));
            await clearModelFailed(unoModel);
            return res;
        } catch (err) {
            console.log(`uno model ${unoModel} failed:`, err.message);
            if (!err.isToolFormatError) await markModelFailed(unoModel);
            lastErr = err;
        }
    }
    if (await isModelFailed(GROQ_FALLBACK_MODEL)) {
        console.log(`skip cached failed groq ${GROQ_FALLBACK_MODEL}`);
    } else {
        try {
            console.log("uno all models failed, falling back to Groq");
            const res = assertValidResponse(await groq.chat.completions.create({ ...params, model: GROQ_FALLBACK_MODEL }));
            await clearModelFailed(GROQ_FALLBACK_MODEL);
            return res;
        } catch (err) {
            console.log(`groq model ${GROQ_FALLBACK_MODEL} failed:`, err.message);
            if (!err.isToolFormatError) await markModelFailed(GROQ_FALLBACK_MODEL);
            lastErr = err;
        }
    }
    if (process.env.GEMINI) {
        if (await isModelFailed(geminiChatModel)) {
            console.log(`skip cached failed gemini ${geminiChatModel}`);
        } else {
            try {
                console.log("groq failed, falling back to Gemini");
                const res = assertValidResponse(await geminiChatCompletion(params));
                await clearModelFailed(geminiChatModel);
                return res;
            } catch (err) {
                console.log(`gemini model ${geminiChatModel} failed:`, err.message);
                if (!err.isToolFormatError) await markModelFailed(geminiChatModel);
                lastErr = err;
            }
        }
    }
    if (process.env.MISTRAL) {
        if (await isModelFailed(mistralChatModel)) {
            console.log(`skip cached failed mistral ${mistralChatModel}`);
        } else {
            try {
                console.log("gemini failed, falling back to Mistral");
                const res = assertValidResponse(await mistralChatCompletion(params));
                await clearModelFailed(mistralChatModel);
                return res;
            } catch (err) {
                console.log(`mistral model ${mistralChatModel} failed:`, err.message);
                if (!err.isToolFormatError) await markModelFailed(mistralChatModel);
                lastErr = err;
            }
        }
    }
    throw lastErr;
}
