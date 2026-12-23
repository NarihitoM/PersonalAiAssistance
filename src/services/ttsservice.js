import crypto from "crypto";
import tls from "tls";

const HOST = "speech.platform.bing.com";
const TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const CHROMIUM_FULL_VERSION = "143.0.3650.75";
const CHROMIUM_MAJOR = CHROMIUM_FULL_VERSION.split(".")[0];
const SEC_MS_GEC_VERSION = `2-${CHROMIUM_FULL_VERSION}`;
const OUTPUT_FORMAT = "audio-24khz-48kbitrate-mono-mp3";

export const MYANMAR_VOICE = "my-MM-ThihaNeural";
export const ENGLISH_VOICE = "en-US-AndrewNeural";
export const JAPANESE_VOICE = "ja-JP-KeitaNeural";
export const THAI_VOICE = "th-TH-NiwatNeural";

const LANGUAGE_VOICE_MAP = {
    en: ENGLISH_VOICE,
    my: MYANMAR_VOICE,
    ja: JAPANESE_VOICE,
    th: THAI_VOICE
};

const WIN_EPOCH = 11644473600;

const SHA256_INITIAL = [
    0x6A09E667, 0xBB67AE85, 0x3C6EF372, 0xA54FF53A,
    0x510E527F, 0x9B05688C, 0x1F83D9AB, 0x5BE0CD19
];
const SHA256_STATE = [
    0xFD9FBEA2, 0x91243CE7, 0xBE499094, 0xCD2E1E0A,
    0x6C006F49, 0x04BD35AB, 0xFEB0A7E4, 0x03EFFBD2
];
const SHA256_SCHEDULE = [
    0xEB24BF9E, 0x1558691F, 0xA0C09EE2, 0x0CFA32BA,
    0xA622EE8C, 0xD1DD9491, 0xC0DD25A0, 0xF9E70AB6,
    0xF0C31573, 0x7058CE4E, 0x7188E606, 0x00E5AB33,
    0xD258B060, 0x72766564
];
const SHA256_ROUND_CONSTANTS = [
    0x428A2F98, 0x71374491, 0xB5C0FBCF, 0xE9B5DBA5,
    0x3956C25B, 0x59F111F1, 0x923F82A4, 0xAB1C5ED5,
    0xD807AA98, 0x12835B01, 0x243185BE, 0x550C7DC3,
    0x72BE5D74, 0x80DEB1FE, 0x9BDC06A7, 0xC19BF174,
    0xE49B69C1, 0xEFBE4786, 0x0FC19DC6, 0x240CA1CC,
    0x2DE92C6F, 0x4A7484AA, 0x5CB0A9DC, 0x76F988DA,
    0x983E5152, 0xA831C66D, 0xB00327C8, 0xBF597FC7,
    0xC6E00BF3, 0xD5A79147, 0x06CA6351, 0x14292967,
    0x27B70A85, 0x2E1B2138, 0x4D2C6DFC, 0x53380D13,
    0x650A7354, 0x766A0ABB, 0x81C2C92E, 0x92722C85,
    0xA2BFE8A1, 0xA81A664B, 0xC24B8B70, 0xC76C51A3,
    0xD192E819, 0xD6990624, 0xF40E3585, 0x106AA070,
    0x19A4C116, 0x1E376C08, 0x2748774C, 0x34B0BCB5,
    0x391C0CB3, 0x4ED8AA4A, 0x5B9CCA4F, 0x682E6FF3,
    0x748F82EE, 0x78A5636F, 0x84C87814, 0x8CC70208,
    0x90BEFFFA, 0xA4506CEB, 0xBEF9A3F7, 0xC67178F2
];
const SHA256_ADJUSTMENT = 0xC9DC06A7;
const SHA256_BLOCK_CONSTANTS = [
    ...SHA256_ROUND_CONSTANTS.slice(0, 14),
    SHA256_ADJUSTMENT,
    ...SHA256_ROUND_CONSTANTS.slice(15)
];
const SHA256_SIGMA0_ADJUSTMENT = 0x059C0B80;
const SHA256_SIGMA1_ADJUSTMENT = 0x000B92C0;

const CS64_COEFFICIENTS = [
    [0xE82E91B1, 0xB32700D0],
    [0x44DE24C6, 0x88DFF51D],
    [0x3BEB65BC, 0x29514038],
    [0xC89C5933, 0xB328CBDF],
    [0x8D1EC211, 0xD405B4D5],
    [0x314EF5D5, 0x26E55F3C],
    [0xE92491B1, 0x607801C6],
    [0xF0A5B9D5, 0x82B2C1FB],
    [0x06064CF3, 0xFA51A3DA],
    [0xDA79FA60, 0x207CC464],
    [0xBED20560, 0x3C3C74F3],
    [0x89F9C9F8, 0xD2D14B61],
    [0x35FA38C6, 0xBB04A2C1],
    [0xCB49E3C6, 0xC5626167]
];
const CS64_FACTOR = 0x82893933;
const CS64_ADJUSTMENT0 = 0xF2F90B1A;
const CS64_ADJUSTMENT1 = 0x0B1A0000;

let clockSkewSeconds = 0;

function rotr(v, n) {
    return ((v >>> n) | (v << (32 - n))) >>> 0;
}

function rol16(v) {
    return ((v << 16) | (v >>> 16)) >>> 0;
}

function sigma0(v) {
    return (rotr(v, 7) ^ rotr(v, 18) ^ (v >>> 3)) >>> 0;
}

function sigma1(v) {
    return (rotr(v, 17) ^ rotr(v, 19) ^ (v >>> 10)) >>> 0;
}

function expandSha256Schedule(words, firstWord = 16) {
    for (let i = firstWord; i < 64; i++) {
        words[i] = (sigma1(words[i - 2]) + words[i - 7] + sigma0(words[i - 15]) + words[i - 16]) >>> 0;
    }
}

function sha256Rounds(state, words, firstRound = 0) {
    let [a, b, c, d, e, f, g, h] = state;
    const constants = firstRound === 14 ? SHA256_BLOCK_CONSTANTS : SHA256_ROUND_CONSTANTS;
    for (let i = firstRound; i < 64; i++) {
        const s1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
        const ch = (g ^ (e & (f ^ g))) >>> 0;
        const t1 = (h + s1 + ch + constants[i] + words[i]) >>> 0;
        const s0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
        const maj = ((a & b) | (c & (a | b))) >>> 0;
        const t2 = (s0 + maj) >>> 0;
        h = g;
        g = f;
        f = e;
        e = (d + t1) >>> 0;
        d = c;
        c = b;
        b = a;
        a = (t1 + t2) >>> 0;
    }
    return [a, b, c, d, e, f, g, h];
}

function sha256Init(data) {
    const words = new Array(64).fill(0);
    words[14] = ((data[0] << 16) | (data[1] << 8) | data[2]) >>> 0;
    words[15] = data.readUInt32BE(3);
    for (let i = 16; i < 30; i++) {
        let value = SHA256_SCHEDULE[i - 16];
        if (i - 2 >= 14) {
            const s1 = sigma1(words[i - 2]);
            value = (value + (i === 16 ? ((s1 ^ SHA256_SIGMA1_ADJUSTMENT) >>> 0) : s1)) >>> 0;
        }
        if (i - 7 >= 14) {
            value = (value + words[i - 7]) >>> 0;
        }
        if (i - 15 >= 14) {
            const s0 = sigma0(words[i - 15]);
            value = (value + (i === 29 ? ((s0 ^ SHA256_SIGMA0_ADJUSTMENT) >>> 0) : s0)) >>> 0;
        }
        words[i] = value >>> 0;
    }
    words[30] = (
        sigma1(words[28]) +
        words[23] +
        sigma0(words[15]) +
        words[14] +
        SHA256_ADJUSTMENT -
        SHA256_ROUND_CONSTANTS[14]
    ) >>> 0;
    expandSha256Schedule(words, 31);
    const working = sha256Rounds(SHA256_STATE, words, 14);
    return SHA256_INITIAL.map((x, idx) => (x + working[idx]) >>> 0);
}

function sha256Digest(data) {
    const length = 57 + data.length;
    const rem = data.subarray(7);
    const padZeroLen = (((55 - length) % 64) + 64) % 64;
    const bitLen = BigInt(length) * 8n;
    const lenBuf = Buffer.alloc(8);
    lenBuf.writeBigUInt64BE(bitLen, 0);
    const padded = Buffer.concat([rem, Buffer.from([0x80]), Buffer.alloc(padZeroLen), lenBuf]);

    let state = sha256Init(data.subarray(0, 7));
    for (let offset = 0; offset < padded.length; offset += 64) {
        const words = new Array(64);
        for (let i = 0; i < 16; i++) {
            words[i] = padded.readUInt32BE(offset + i * 4);
        }
        expandSha256Schedule(words, 16);
        const working = sha256Rounds(state, words, 0);
        state = state.map((x, idx) => (x + working[idx]) >>> 0);
    }

    const out = Buffer.alloc(32);
    for (let i = 0; i < 8; i++) out.writeUInt32BE(state[i], i * 4);
    return out;
}

function wordsLe4Even(data) {
    const pad = (4 - (data.length % 4)) % 4;
    const padded = pad ? Buffer.concat([data, Buffer.alloc(pad)]) : data;
    const words = [];
    for (let i = 0; i < padded.length; i += 4) {
        words.push(padded.readUInt32LE(i));
    }
    if (words.length % 2 === 1) words.push(0);
    return words;
}

function cs64Digest(data, digest) {
    const keyA = (digest.readUInt32LE(0) | 1) >>> 0;
    const keyB = (digest.readUInt32LE(4) | 1) >>> 0;
    const factors = [Math.imul(keyA, CS64_FACTOR) >>> 0, Math.imul(keyB, CS64_FACTOR) >>> 0];

    const terms = CS64_COEFFICIENTS.map(([coeff], idx) => Math.imul(coeff, factors[idx % 2]) >>> 0);
    const offsets = CS64_COEFFICIENTS.map(([, offset]) => offset);

    const prefixed = Buffer.concat([Buffer.from([0]), data]);
    const words = wordsLe4Even(prefixed);
    for (let i = 0; i < words.length; i++) {
        const word = words[i];
        let term = Math.imul(word, i % 2 === 0 ? keyA : keyB) >>> 0;
        let offset = Math.imul(rol16(word), i % 2 === 0 ? 0xEF0569FB : 0xC31713DB) >>> 0;
        if (i === 0) {
            term = (term + (Math.imul(CS64_ADJUSTMENT0, factors[0]) >>> 0)) >>> 0;
            offset = (offset + CS64_ADJUSTMENT1) >>> 0;
        }
        terms.push(term);
        offsets.push(offset);
    }

    let swapAcc = 0;
    let swapLast = 0;
    let state = 0;
    let acc = 0;

    for (let i = 0; i < terms.length; i += 2) {
        const x = terms[i];
        const y = terms[i + 1];

        let t = rol16((offsets[i] + x) >>> 0);
        let q = Math.imul(t, 0x76F50F34) >>> 0;
        swapAcc = (swapAcc + (((Math.imul(rol16(q), 0xC3EFEA97) >>> 0) + q) >>> 0)) >>> 0;

        t = rol16((offsets[i + 1] + y) >>> 0);
        q = Math.imul(t, 0x1881CE3C) >>> 0;
        swapLast = ((Math.imul(rol16(q), 0x35BD1EC9) >>> 0) + q) >>> 0;
        swapAcc = (swapAcc + swapLast) >>> 0;

        state = ((Math.imul(state, keyA) >>> 0) + x) >>> 0;
        state = Math.imul(rol16(state), 0xCF98B111) >>> 0;
        state = Math.imul(rol16(state), 0x87085B9F) >>> 0;
        state = Math.imul(rol16(state), 0x12CEB96D) >>> 0;
        state = Math.imul(rol16(state), 0x257E1D83) >>> 0;
        acc = (acc + state) >>> 0;

        t = ((Math.imul(state, keyB) >>> 0) + y) >>> 0;
        t = Math.imul(rol16(t), 0xA27416F5) >>> 0;
        t = Math.imul(rol16(t), 0xD38396FF) >>> 0;
        state = Math.imul(rol16(Math.imul(rol16(t), 0x7C932B89) >>> 0), 0xBFA49F69) >>> 0;
        acc = (acc + state) >>> 0;
    }

    const out = Buffer.alloc(8);
    out.writeUInt32LE((swapLast ^ state) >>> 0, 0);
    out.writeUInt32LE((swapAcc ^ acc) >>> 0, 4);
    return out;
}

function generateSecMsGecV2() {
    let ticks = BigInt(Math.floor(Date.now() / 1000 + clockSkewSeconds)) + BigInt(WIN_EPOCH);
    ticks -= ticks % 300n;
    ticks *= 10000000n;
    const payload = Buffer.from(`${ticks.toString()}${TRUSTED_CLIENT_TOKEN}`, "ascii");
    const digest = sha256Digest(payload);
    const cs64 = cs64Digest(payload, digest);
    return `${cs64.toString("hex").toUpperCase()}-${digest.toString("hex").toUpperCase()}`;
}

function escapeXml(text) {
    return String(text || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");
}

function encodeWsTextFrame(text) {
    const payload = Buffer.from(text, "utf-8");
    const mask = crypto.randomBytes(4);
    let header;
    if (payload.length < 126) {
        header = Buffer.alloc(2);
        header[0] = 0x81;
        header[1] = 0x80 | payload.length;
    } else if (payload.length < 65536) {
        header = Buffer.alloc(4);
        header[0] = 0x81;
        header[1] = 0x80 | 126;
        header.writeUInt16BE(payload.length, 2);
    } else {
        header = Buffer.alloc(10);
        header[0] = 0x81;
        header[1] = 0x80 | 127;
        header.writeBigUInt64BE(BigInt(payload.length), 2);
    }
    const masked = Buffer.alloc(payload.length);
    for (let i = 0; i < payload.length; i++) {
        masked[i] = payload[i] ^ mask[i & 3];
    }
    return Buffer.concat([header, mask, masked]);
}

function encodeWsControlFrame(opcode, payload = Buffer.alloc(0)) {
    const mask = crypto.randomBytes(4);
    const header = Buffer.from([0x80 | opcode, 0x80 | payload.length]);
    const masked = Buffer.alloc(payload.length);
    for (let i = 0; i < payload.length; i++) {
        masked[i] = payload[i] ^ mask[i & 3];
    }
    return Buffer.concat([header, mask, masked]);
}

function synthesizeOnce(text, voice, timeoutMs) {
    return new Promise((resolve, reject) => {
        const connId = crypto.randomUUID().replace(/-/g, "");
        const requestId = crypto.randomUUID().replace(/-/g, "");
        const muid = crypto.randomBytes(16).toString("hex").toUpperCase();
        const wsKey = crypto.randomBytes(16).toString("base64");
        const secMsGec = generateSecMsGecV2();
        const wsPath = `/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}&Sec-MS-GEC=${secMsGec}&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}&ConnectionId=${connId}`;

        const audioChunks = [];
        let handshakeDone = false;
        let buffer = Buffer.alloc(0);
        let settled = false;

        const finish = (err, result) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            try { socket.destroy(); } catch {}
            if (err) reject(err);
            else resolve(result);
        };

        const socket = tls.connect(443, HOST, {
            servername: HOST,
            ALPNProtocols: ["http/1.1"],
            minVersion: "TLSv1.2"
        }, () => {
            const req = [
                `GET ${wsPath} HTTP/1.1`,
                `Host: ${HOST}`,
                "Upgrade: websocket",
                "Connection: Upgrade",
                `Sec-WebSocket-Key: ${wsKey}`,
                "Sec-WebSocket-Version: 13",
                "Pragma: no-cache",
                "Cache-Control: no-cache",
                `Cookie: muid=${muid};`,
                "Origin: chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold",
                `User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROMIUM_MAJOR}.0.0.0 Safari/537.36 Edg/${CHROMIUM_MAJOR}.0.0.0`,
                "Accept-Language: en-US,en;q=0.9",
                "\r\n"
            ].join("\r\n");
            socket.write(req);
        });

        const timer = setTimeout(() => finish(new Error("Edge TTS timed out")), timeoutMs);

        socket.on("error", (err) => {
            if (audioChunks.length > 0 && /ECONNRESET/i.test(err.message || "")) {
                finish(null, Buffer.concat(audioChunks));
            } else {
                finish(err);
            }
        });

        socket.on("close", () => {
            if (!settled) {
                if (audioChunks.length > 0) finish(null, Buffer.concat(audioChunks));
                else finish(new Error("Edge TTS closed without audio"));
            }
        });

        socket.on("data", (chunk) => {
            buffer = Buffer.concat([buffer, chunk]);

            if (!handshakeDone) {
                const headerEnd = buffer.indexOf("\r\n\r\n");
                if (headerEnd === -1) return;
                const headerText = buffer.subarray(0, headerEnd).toString("utf-8");
                buffer = buffer.subarray(headerEnd + 4);

                if (!headerText.startsWith("HTTP/1.1 101")) {
                    const dateMatch = headerText.match(/^Date:\s*(.+)$/im);
                    const err = new Error(`Edge TTS handshake failed: ${headerText.split("\r\n")[0]}`);
                    if (dateMatch?.[1]) err.serverDate = dateMatch[1].trim();
                    finish(err);
                    return;
                }

                handshakeDone = true;
                const now = new Date().toUTCString();
                const configMsg =
                    `X-Timestamp:${now}\r\n` +
                    "Content-Type:application/json; charset=utf-8\r\n" +
                    "Path:speech.config\r\n\r\n" +
                    JSON.stringify({
                        context: {
                            synthesis: {
                                audio: {
                                    metadataoptions: { sentenceBoundaryEnabled: "false", wordBoundaryEnabled: "false" },
                                    outputFormat: OUTPUT_FORMAT
                                }
                            }
                        }
                    });
                const xmlLang = voice.slice(0, 5);
                const ssml =
                    `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${xmlLang}'>` +
                    `<voice name='${voice}'>` +
                    `<prosody pitch='+0Hz' rate='+0%' volume='+0%'>${escapeXml(text)}</prosody>` +
                    `</voice></speak>`;
                const ssmlMsg =
                    `X-RequestId:${requestId}\r\n` +
                    "Content-Type:application/ssml+xml\r\n" +
                    `X-Timestamp:${now}\r\n` +
                    "Path:ssml\r\n\r\n" +
                    ssml;

                socket.write(encodeWsTextFrame(configMsg));
                socket.write(encodeWsTextFrame(ssmlMsg));
            }

            while (buffer.length >= 2) {
                const opcode = buffer[0] & 0x0F;
                const masked = (buffer[1] & 0x80) !== 0;
                let payloadLen = buffer[1] & 0x7F;
                let offset = 2;

                if (payloadLen === 126) {
                    if (buffer.length < 4) return;
                    payloadLen = buffer.readUInt16BE(2);
                    offset = 4;
                } else if (payloadLen === 127) {
                    if (buffer.length < 10) return;
                    payloadLen = Number(buffer.readBigUInt64BE(2));
                    offset = 10;
                }

                const maskLen = masked ? 4 : 0;
                if (buffer.length < offset + maskLen + payloadLen) return;

                let payload = buffer.subarray(offset + maskLen, offset + maskLen + payloadLen);
                if (masked) {
                    const maskKey = buffer.subarray(offset, offset + 4);
                    payload = Buffer.from(payload);
                    for (let i = 0; i < payload.length; i++) payload[i] ^= maskKey[i & 3];
                }
                buffer = buffer.subarray(offset + maskLen + payloadLen);

                if (opcode === 0x08) {
                    if (audioChunks.length > 0) finish(null, Buffer.concat(audioChunks));
                    else finish(new Error("Edge TTS closed before sending audio"));
                    return;
                }
                if (opcode === 0x09) {
                    socket.write(encodeWsControlFrame(0x0A, payload));
                    continue;
                }
                if (opcode === 0x01) {
                    const textMsg = payload.toString("utf-8");
                    if (textMsg.includes("Path:turn.end")) {
                        if (audioChunks.length > 0) finish(null, Buffer.concat(audioChunks));
                        else finish(new Error("Edge TTS returned empty audio"));
                        return;
                    }
                } else if (opcode === 0x02 && payload.length >= 2) {
                    const headerLen = payload.readUInt16BE(0);
                    const headerStr = payload.subarray(2, 2 + headerLen).toString("utf-8");
                    if (headerStr.includes("Path:audio")) {
                        const audioData = payload.subarray(2 + headerLen);
                        if (audioData.length > 0) audioChunks.push(audioData);
                    }
                }
            }
        });
    });
}

const EN_TO_MY_PHONETICS = [
    [/\bNext\.js\b/gi, "နက်စ်ဂျေအက်စ်"],
    [/\bNode\.js\b/gi, "နုတ်ဂျေအက်စ်"],
    [/\bVue\.js\b/gi, "ဗျူးဂျေအက်စ်"],
    [/\bJavaScript\b/gi, "ဂျာဗားစခရစ်"],
    [/\bTypeScript\b/gi, "တိုက်ပ်စခရစ်"],
    [/\bNarihito\b/gi, "နာရီဟီတို"],
    [/\bTelegram\b/gi, "တယ်လီဂရမ်"],
    [/\bYouTube\b/gi, "ယူကျု"],
    [/\bFacebook\b/gi, "ဖေ့စ်ဘွတ်"],
    [/\bGitHub\b/gi, "ဂစ်ဟပ်"],
    [/\bGoogle\b/gi, "ဂူဂယ်"],
    [/\bMongoDB\b/gi, "မွန်ဂိုဒီဘီ"],
    [/\bPostgreSQL\b/gi, "ပို့စ်ဂရက်အက်စ်ကျူအယ်"],
    [/\bDatabase\b/gi, "ဒေတာဘေ့စ်"],
    [/\bPython\b/gi, "ပိုင်သွန်"],
    [/\bReact\b/gi, "ရီအက်"],
    [/\bDocker\b/gi, "ဒေါ့ကာ"],
    [/\bServer\b/gi, "ဆာဗာ"],
    [/\bCloud\b/gi, "ကလောက်ဒ်"],
    [/\bWebsite\b/gi, "ဝက်ဘ်ဆိုက်"],
    [/\bAssistant\b/gi, "အကူအညီပေးသူ"],
    [/\bVideo\b/gi, "ဗီဒီယို"],
    [/\bAudio\b/gi, "အော်ဒီယို"],
    [/\bPhoto\b/gi, "ဖိုတို"],
    [/\bImage\b/gi, "အီးမေ့ဂျ်"],
    [/\bFile\b/gi, "ဖိုင်"],
    [/\bLink\b/gi, "လင့်ခ်"],
    [/\bCode\b/gi, "ကုဒ်"],
    [/\bError\b/gi, "အဲရာ"],
    [/\bHello\b/gi, "ဟယ်လို"],
    [/\bOkay\b/gi, "အိုကေ"],
    [/\bOK\b/g, "အိုကေ"],
    [/\bSorry\b/gi, "ဆောရီး"],
    [/\bThanks\b/gi, "ကျေးဇူးပါ"],
    [/\bPDF\b/gi, "ပီဒီအက်ဖ်"],
    [/\bCSV\b/gi, "စီအက်စ်ဗီ"],
    [/\bJSON\b/gi, "ဂျေဆန်"],
    [/\bHTML\b/gi, "အိတ်ချ်တီအမ်အယ်"],
    [/\bCSS\b/gi, "စီအက်စ်အက်စ်"],
    [/\bSQL\b/gi, "အက်စ်ကျူအယ်"],
    [/\bYAML\b/gi, "ယမ်မယ်"],
    [/\bURL\b/gi, "ယူအာအယ်"],
    [/\bAPI\b/gi, "အေပီအိုင်"],
    [/\bAI\b/gi, "အေအိုင်"]
];

function applyMyanmarPhonetics(text) {
    let out = text;
    for (const [pattern, replacement] of EN_TO_MY_PHONETICS) {
        out = out.replace(pattern, replacement);
    }
    return out;
}

export function selectNeuralVoice(text, language = "en") {
    const str = String(text || "");
    const myanmarCount = (str.match(/[\u1000-\u109F]/g) || []).length;
    const thaiCount = (str.match(/[\u0E00-\u0E7F]/g) || []).length;
    const japaneseCount = (str.match(/[\u3040-\u30FF]/g) || []).length;
    const latinCount = (str.match(/[A-Za-z]/g) || []).length;

    const counts = [
        [MYANMAR_VOICE, myanmarCount],
        [THAI_VOICE, thaiCount],
        [JAPANESE_VOICE, japaneseCount]
    ].sort((a, b) => b[1] - a[1]);

    if (counts[0][1] > 0 && counts[0][1] >= latinCount) return counts[0][0];
    if (latinCount > 0 && latinCount > counts[0][1] * 2) return ENGLISH_VOICE;
    return LANGUAGE_VOICE_MAP[language] || ENGLISH_VOICE;
}

function splitTtsChunks(text, maxLen = 180) {
    if (text.length <= maxLen) return [text];
    const chunks = [];
    let rest = text;
    while (rest.length > maxLen) {
        let splitAt = -1;
        for (const sep of ["။", "。", "!", "?", ".", "\n", ",", " "]) {
            const idx = rest.lastIndexOf(sep, maxLen);
            if (idx >= Math.floor(maxLen * 0.4)) {
                splitAt = idx + sep.length;
                break;
            }
        }
        if (splitAt <= 0) splitAt = maxLen;
        chunks.push(rest.slice(0, splitAt).trim());
        rest = rest.slice(splitAt).trim();
    }
    if (rest) chunks.push(rest);
    return chunks.filter(Boolean);
}

async function synthesizeWithGoogleFallback(text, voice, timeoutMs) {
    const tl = voice.slice(0, 2).toLowerCase();
    const chunks = splitTtsChunks(text, 180);
    const buffers = [];
    for (const chunk of chunks) {
        const url = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(tl)}&q=${encodeURIComponent(chunk)}`;
        let lastErr;
        for (let attempt = 1; attempt <= 2; attempt++) {
            try {
                const res = await fetch(url, {
                    headers: { "User-Agent": `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROMIUM_MAJOR}.0.0.0 Safari/537.36` },
                    signal: AbortSignal.timeout(timeoutMs)
                });
                if (!res.ok) throw new Error(`Google TTS failed: ${res.status}`);
                const buf = Buffer.from(await res.arrayBuffer());
                if (!buf.length) throw new Error("Google TTS returned empty audio");
                buffers.push(buf);
                lastErr = null;
                break;
            } catch (err) {
                lastErr = err;
                if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 400));
            }
        }
        if (lastErr) throw lastErr;
    }
    return Buffer.concat(buffers);
}

export async function synthesizeSpeech(text, { language = "en", voice, timeoutMs = 25000 } = {}) {
    let cleanText = String(text || "")
        .replace(/\[[^\]]*\]/g, "")
        .replace(/[*_`#]/g, "")
        .replace(/\s{2,}/g, " ")
        .trim();
    if (!cleanText) throw new Error("Empty speech text");

    const chosenVoice = voice || selectNeuralVoice(cleanText, language);
    if (chosenVoice === MYANMAR_VOICE) {
        cleanText = applyMyanmarPhonetics(cleanText);
    }

    let lastErr;
    for (let attempt = 1; attempt <= 3; attempt++) {
        try {
            return await synthesizeOnce(cleanText, chosenVoice, timeoutMs);
        } catch (err) {
            lastErr = err;
            if (attempt === 1 && err.serverDate) {
                const parsed = Date.parse(err.serverDate);
                if (!Number.isNaN(parsed)) {
                    clockSkewSeconds += (parsed - Date.now()) / 1000;
                    continue;
                }
            }
            if (attempt < 3) {
                await new Promise(resolve => setTimeout(resolve, 500 * attempt));
            }
        }
    }

    console.log(`Edge TTS failed (${lastErr?.message}), falling back to Google TTS`);
    return synthesizeWithGoogleFallback(cleanText, chosenVoice, timeoutMs);
}
