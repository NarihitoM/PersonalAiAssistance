import dns from "dns/promises";
import net from "net";
import { PixefiedClient } from "pixefied";
import { visionModels, geminiChatModel as cfgGeminiChatModel, geminiOpenAI } from "../config/gemini.js";
import { OPENROUTER_BASE_URL, OPENROUTER_KEY } from "../config/image.js";
import { fetchUrlWithRetry } from "../utils/utils.js";

const pixefiedClient = new PixefiedClient();
const OPENROUTER_VISION_MODEL = "google/gemini-2.5-flash-lite";

export const geminiChatModel = cfgGeminiChatModel;

export async function geminiChatCompletion(params) {
    return geminiOpenAI.chat.completions.create({
        ...params,
        model: geminiChatModel,
        extra_body: {
            google: {
                thinking_config: { thinking_budget: 0 }
            }
        }
    });
}


function isPrivateIp(ip) {
    const normalized = ip.toLowerCase().startsWith("::ffff:") ? ip.slice(7) : ip;
    if (net.isIPv4(normalized)) {
        const [a, b] = normalized.split(".").map(Number);
        return a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a === 0;
    }
    const lower = normalized.toLowerCase();
    return lower === "::1" || lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe80") || lower === "::";
}

export async function assertPublicHttpsUrl(rawUrl) {
    const url = new URL(rawUrl);
    if (url.protocol !== "https:") throw new Error("Only https URLs are allowed");

    let addresses;
    for (let attempt = 1; attempt <= 2; attempt++) {
        try {
            addresses = await dns.lookup(url.hostname, { all: true });
            break;
        } catch (err) {
            if (attempt === 2 || (err.code !== "EAI_AGAIN" && err.code !== "ETIMEDOUT")) throw err;
            await new Promise(resolve => setTimeout(resolve, 300));
        }
    }
    if (!addresses || addresses.length === 0 || addresses.some(a => isPrivateIp(a.address))) {
        throw new Error("URL resolves to a disallowed address");
    }
}

function detectImageMimeFromBuffer(buffer) {
    if (buffer.length >= 4 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47) return "image/png";
    if (buffer.length >= 2 && buffer[0] === 0xFF && buffer[1] === 0xD8) return "image/jpeg";
    if (buffer.length >= 3 && buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46) return "image/gif";
    if (buffer.length >= 12 && buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50) return "image/webp";
    return "";
}

export async function analyzeImage(systemPrompt, imageUrl, captionText = "", knownMimeType = "") {
    const imageResponse = await fetchUrlWithRetry(imageUrl, { assertUrl: assertPublicHttpsUrl });
    const buffer = Buffer.from(await imageResponse.arrayBuffer());
    const headerType = (imageResponse.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    const magicType = detectImageMimeFromBuffer(buffer);

    let mimeType = knownMimeType || magicType || headerType;
    if (!mimeType || mimeType === "application/octet-stream") {
        const lower = imageUrl.toLowerCase().split("?")[0];
        if (lower.endsWith(".png")) mimeType = "image/png";
        else if (lower.endsWith(".webp")) mimeType = "image/webp";
        else if (lower.endsWith(".gif")) mimeType = "image/gif";
        else if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) mimeType = "image/jpeg";
    }
    if (!mimeType || !mimeType.startsWith("image/") || mimeType === "image/svg+xml") {
        const err = new Error(`URL did not return a supported image (content-type: ${headerType || "unknown"})`);
        err.code = "NOT_AN_IMAGE";
        throw err;
    }

    return analyzeImageBuffer(systemPrompt, buffer, captionText, mimeType);
}

async function analyzeImageWithOpenRouter(systemPrompt, buffer, captionText, mimeType) {
    if (!OPENROUTER_KEY) throw new Error("OpenRouter key not configured");
    const dataUrl = `data:${mimeType};base64,${buffer.toString("base64")}`;
    const prompt = captionText ? `${systemPrompt}\n\n${captionText}` : systemPrompt;
    const res = await fetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
        method: "POST",
        headers: {
            "Authorization": `Bearer ${OPENROUTER_KEY}`,
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            model: OPENROUTER_VISION_MODEL,
            messages: [{
                role: "user",
                content: [
                    { type: "text", text: prompt },
                    { type: "image_url", image_url: { url: dataUrl } }
                ]
            }]
        }),
        signal: AbortSignal.timeout(25000)
    });
    if (!res.ok) throw new Error(`OpenRouter vision failed: ${res.status}`);
    const data = await res.json();
    const text = String(data.choices?.[0]?.message?.content || "").trim();
    if (!text) throw new Error("OpenRouter vision returned empty content");
    return text;
}

export async function analyzeImageBuffer(systemPrompt, buffer, captionText = "", mimeType = "image/jpeg") {
    let lastErr;
    for (const { name, client } of visionModels) {
        try {
            const result = await client.generateContent([
                systemPrompt,
                captionText,
                { inlineData: { data: buffer.toString("base64"), mimeType } }
            ]);
            return result.response.text();
        } catch (err) {
            console.log(`Vision model ${name} failed:`, err.message.slice(0, 200));
            lastErr = err;
        }
    }
    try {
        console.log("All Gemini vision models failed, falling back to OpenRouter vision");
        return await analyzeImageWithOpenRouter(systemPrompt, buffer, captionText, mimeType);
    } catch (orErr) {
        console.log("OpenRouter vision fallback failed:", orErr.message?.slice(0, 200));
    }
    try {
        console.log("Falling back to pixefied");
        const result = await pixefiedClient.analyze(buffer, {
            tasks: ["analytics", "classify", "detect", "ocr"]
        });
        const promptText = typeof result?.toPrompt === "function"
            ? result.toPrompt({ format: "markdown", includeText: true })
            : result?.description;
        if (promptText && String(promptText).trim()) return String(promptText).trim();
    } catch (pixErr) {
        console.log("Pixefied fallback failed:", pixErr.message?.slice(0, 200));
    }
    throw lastErr;
}
