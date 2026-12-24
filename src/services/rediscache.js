import { getRedisClient } from "../config/redis.js";

const FAIL_TTL_SECONDS = 600;
const memoryCache = new Map();

export async function isModelFailed(model) {
    const key = `fail:model:${model}`;
    const mem = memoryCache.get(key);
    if (mem && mem > Date.now()) return true;
    if (mem && mem <= Date.now()) memoryCache.delete(key);
    const c = await getRedisClient();
    if (!c) return false;
    try {
        const val = await c.get(key);
        return Boolean(val);
    } catch {
        return false;
    }
}

export async function markModelFailed(model) {
    const key = `fail:model:${model}`;
    memoryCache.set(key, Date.now() + FAIL_TTL_SECONDS * 1000);
    const c = await getRedisClient();
    if (!c) return;
    try { await c.set(key, "1", { EX: FAIL_TTL_SECONDS }); } catch {}
}

const OWNER_ACTIVE_TTL_SECONDS = 5 * 60;

export async function markOwnerActive(chatid) {
    const key = `owner:active:${chatid}`;
    memoryCache.set(key, Date.now() + OWNER_ACTIVE_TTL_SECONDS * 1000);
    const c = await getRedisClient();
    if (!c) return;
    try { await c.set(key, "1", { EX: OWNER_ACTIVE_TTL_SECONDS }); } catch {}
}

export async function isOwnerActive(chatid) {
    const key = `owner:active:${chatid}`;
    const mem = memoryCache.get(key);
    if (mem && mem > Date.now()) return true;
    const c = await getRedisClient();
    if (!c) return false;
    try {
        return Boolean(await c.get(key));
    } catch {
        return false;
    }
}

const ALBUM_WAIT_MS = 2000;

export async function collectAlbum(msg) {
    const c = await getRedisClient();
    if (!c) return [msg];
    const key = `album:${msg.chat.id}:${msg.media_group_id}`;
    try {
        const position = await c.rPush(key, JSON.stringify(msg));
        await c.expire(key, 60);
        await new Promise(resolve => setTimeout(resolve, ALBUM_WAIT_MS));
        if (await c.lLen(key) > position) return null;
        const [items] = await c.multi().lRange(key, 0, -1).del(key).exec();
        if (!items?.length) return null;
        return items.map(item => JSON.parse(item)).sort((a, b) => a.message_id - b.message_id);
    } catch {
        return [msg];
    }
}

export async function clearModelFailed(model) {
    const key = `fail:model:${model}`;
    memoryCache.delete(key);
    const c = await getRedisClient();
    if (!c) return;
    try { await c.del(key); } catch {}
}

export const DAILY_IMAGE_LIMIT = 10;
const dailyImageFallback = new Map();
const toolStatsFallback = new Map();
const pausedFallback = new Set();

function utcDayKey() {
    return new Date().toISOString().slice(0, 10);
}

function secondsUntilUtcMidnight() {
    const now = new Date();
    const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
    return Math.max(60, Math.ceil((next - now.getTime()) / 1000));
}

export async function checkDailyImageLimit(chatid, isOwner = false) {
    if (isOwner) return { allowed: true, used: 0, limit: DAILY_IMAGE_LIMIT };
    const key = `limit:img:${utcDayKey()}:${chatid}`;
    const c = await getRedisClient();
    if (c) {
        try {
            const used = Number(await c.get(key)) || 0;
            return { allowed: used < DAILY_IMAGE_LIMIT, used, limit: DAILY_IMAGE_LIMIT };
        } catch {}
    }
    const used = dailyImageFallback.get(key) || 0;
    return { allowed: used < DAILY_IMAGE_LIMIT, used, limit: DAILY_IMAGE_LIMIT };
}

export async function incrementDailyImageUsage(chatid, isOwner = false) {
    if (isOwner) return;
    const key = `limit:img:${utcDayKey()}:${chatid}`;
    const c = await getRedisClient();
    if (c) {
        try {
            const count = await c.incr(key);
            if (count === 1) await c.expire(key, secondsUntilUtcMidnight());
            return;
        } catch {}
    }
    dailyImageFallback.set(key, (dailyImageFallback.get(key) || 0) + 1);
}

export async function incrementToolStat(toolName) {
    if (!toolName) return;
    toolStatsFallback.set(toolName, (toolStatsFallback.get(toolName) || 0) + 1);
    const c = await getRedisClient();
    if (!c) return;
    try { await c.hIncrBy("stats:tools", toolName, 1); } catch {}
}

export async function getToolStats() {
    const c = await getRedisClient();
    if (c) {
        try {
            const raw = await c.hGetAll("stats:tools");
            const entries = Object.entries(raw || {}).map(([k, v]) => [k, Number(v) || 0]);
            if (entries.length) return entries.sort((a, b) => b[1] - a[1]);
        } catch {}
    }
    return [...toolStatsFallback.entries()].sort((a, b) => b[1] - a[1]);
}

export async function setBotPaused(target, paused) {
    const key = `bot:paused:${target}`;
    if (paused) pausedFallback.add(key);
    else pausedFallback.delete(key);
    const c = await getRedisClient();
    if (!c) return;
    try {
        if (paused) await c.set(key, "1");
        else await c.del(key);
    } catch {}
}

export async function isBotPaused(chatid) {
    const keys = ["bot:paused:global", `bot:paused:${chatid}`];
    if (keys.some(k => pausedFallback.has(k))) return true;
    const c = await getRedisClient();
    if (!c) return false;
    try {
        const vals = await c.mGet(keys);
        return vals.some(Boolean);
    } catch {
        return false;
    }
}
