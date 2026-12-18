const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function decodeHtmlEntities(str) {
    return str
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&nbsp;/g, " ")
        .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

function stripTags(html) {
    return decodeHtmlEntities(html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
}

function htmlToMarkdown(html, onlyMainContent = true) {
    let content = html;
    if (onlyMainContent) {
        const mainMatch = content.match(/<main[^>]*>([\s\S]*?)<\/main>/i)
            || content.match(/<article[^>]*>([\s\S]*?)<\/article>/i);
        if (mainMatch) content = mainMatch[1];
        content = content.replace(/<(nav|footer|header|aside)[^>]*>[\s\S]*?<\/\1>/gi, "");
    }

    content = content
        .replace(/<(script|style|noscript|svg)[^>]*>[\s\S]*?<\/\1>/gi, "")
        .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, lvl, text) => `\n${"#".repeat(Number(lvl))} ${stripTags(text)}\n`)
        .replace(/<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, text) => {
            const label = stripTags(text);
            return label ? `[${label}](${href})` : "";
        })
        .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, text) => `\n- ${stripTags(text)}`)
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/(p|div|section|tr|blockquote)>/gi, "\n\n")
        .replace(/<[^>]+>/g, "");

    return decodeHtmlEntities(content)
        .replace(/[ \t]+/g, " ")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

function extractTitle(html) {
    const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    return match ? stripTags(match[1]) : "";
}

function extractLinks(html, baseUrl) {
    const links = [];
    const seen = new Set();
    const regex = /<a[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let match;
    while ((match = regex.exec(html)) !== null) {
        try {
            const resolved = new URL(match[1], baseUrl).href;
            if (!resolved.startsWith("http") || seen.has(resolved)) continue;
            seen.add(resolved);
            links.push({ url: resolved, title: stripTags(match[2]), description: "" });
        } catch {}
    }
    return links;
}

export async function webSearch(query) {
    const results = [];
    try {
        const res = await fetch(`https://www.bing.com/search?q=${encodeURIComponent(query)}`, {
            headers: {
                "User-Agent": USER_AGENT,
                "Accept-Language": "en-US,en;q=0.9"
            },
            signal: AbortSignal.timeout(15000)
        });
        const html = await res.text();
        const algoRegex = /<li[^>]*class="[^"]*b_algo[^"]*"[^>]*>([\s\S]*?)<\/li>/gi;
        let match;
        while ((match = algoRegex.exec(html)) !== null && results.length < 5) {
            const block = match[1];
            const linkMatch = block.match(/<h2[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
            if (!linkMatch) continue;
            const snippetMatch = block.match(/<p[^>]*>([\s\S]*?)<\/p>/i) || block.match(/<div[^>]*class="[^"]*b_caption[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
            results.push({
                title: stripTags(linkMatch[2]),
                url: decodeHtmlEntities(linkMatch[1]),
                description: snippetMatch ? stripTags(snippetMatch[1]) : ""
            });
        }
    } catch {}

    if (results.length > 0) return results;

    try {
        const wikiRes = await fetch(`https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(query)}&limit=5&format=json`, {
            headers: { "User-Agent": USER_AGENT },
            signal: AbortSignal.timeout(10000)
        });
        const [, titles = [], descriptions = [], urls = []] = await wikiRes.json();
        for (let i = 0; i < titles.length && results.length < 5; i++) {
            results.push({
                title: titles[i],
                url: urls[i],
                description: descriptions[i] || ""
            });
        }
    } catch {}

    return results;
}

function extractOgImage(html, baseUrl) {
    const match = html.match(/<meta[^>]+(?:property|name)=["'](?:og:image|twitter:image)["'][^>]+content=["']([^"']+)["']/i)
        || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:og:image|twitter:image)["']/i);
    if (!match?.[1]) return null;
    try {
        const resolved = new URL(match[1], baseUrl).toString();
        return resolved.startsWith("https://") ? resolved : null;
    } catch {
        return null;
    }
}

export async function webScrape(url, { onlyMainContent = true, formats = ["markdown"] } = {}) {
    const mainOnly = onlyMainContent !== false && onlyMainContent !== "false";
    const formatList = Array.isArray(formats) ? formats : [String(formats || "markdown")];
    const res = await fetch(url, {
        headers: { "User-Agent": USER_AGENT },
        signal: AbortSignal.timeout(30000)
    });
    if (!res.ok) throw new Error(`Failed to fetch ${url}: ${res.status}`);
    const html = await res.text();
    const title = extractTitle(html);
    const finalUrl = res.url || url;
    const ogImage = extractOgImage(html, finalUrl);
    const raw = formatList.includes("markdown") ? htmlToMarkdown(html, mainOnly) : html;
    const truncated = raw.length > 15000 ? raw.slice(0, 15000) + "\n\n[truncated - content too long]" : raw;
    return {
        url: finalUrl,
        content: truncated,
        metadata: { title, sourceURL: finalUrl, ...(ogImage ? { imageUrl: ogImage } : {}) },
        truncated: raw.length > 15000
    };
}

export async function webCrawl(url, { limit = 10, maxDiscoveryDepth = 2 } = {}) {
    const origin = new URL(url).origin;
    const visited = new Set();
    const queue = [{ url, depth: 0 }];
    const pages = [];

    while (queue.length > 0 && pages.length < limit) {
        const { url: currentUrl, depth } = queue.shift();
        if (visited.has(currentUrl)) continue;
        visited.add(currentUrl);

        try {
            const res = await fetch(currentUrl, {
                headers: { "User-Agent": USER_AGENT },
                signal: AbortSignal.timeout(15000)
            });
            if (!res.ok) continue;
            const html = await res.text();
            const title = extractTitle(html);
            const raw = htmlToMarkdown(html, true);
            const truncated = raw.length > 8000 ? raw.slice(0, 8000) + "\n\n[truncated]" : raw;
            pages.push({ url: res.url || currentUrl, title, content: truncated, truncated: raw.length > 8000 });

            if (depth < maxDiscoveryDepth) {
                for (const link of extractLinks(html, currentUrl)) {
                    if (link.url.startsWith(origin) && !visited.has(link.url)) {
                        queue.push({ url: link.url, depth: depth + 1 });
                    }
                }
            }
        } catch {}
    }

    return pages;
}

export async function webMap(url, { limit = 20 } = {}) {
    const res = await fetch(url, {
        headers: { "User-Agent": USER_AGENT },
        signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) throw new Error(`Failed to fetch ${url}: ${res.status}`);
    const html = await res.text();
    return extractLinks(html, res.url || url).slice(0, limit);
}

export async function youtubeSearch(query, { limit = 5 } = {}) {
    const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
    try {
        const html = await fetch(searchUrl, {
            headers: { "User-Agent": USER_AGENT },
            signal: AbortSignal.timeout(15000)
        }).then(r => r.text());

        const dataMatch = html.match(/var ytInitialData = (\{[\s\S]*?\});<\/script>/);
        if (dataMatch) {
            const data = JSON.parse(dataMatch[1]);
            const contents = data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
            const videos = [];
            for (const section of contents) {
                for (const item of section?.itemSectionRenderer?.contents || []) {
                    const v = item?.videoRenderer;
                    if (!v?.videoId) continue;
                    videos.push({
                        title: v.title?.runs?.[0]?.text || v.videoId,
                        url: `https://www.youtube.com/watch?v=${v.videoId}`,
                        description: v.detailedMetadataSnippets?.[0]?.snippetText?.runs?.map(r => r.text).join("") || v.ownerText?.runs?.[0]?.text || ""
                    });
                    if (videos.length >= limit) return videos;
                }
            }
        }
    } catch {}

    const fallback = await webSearch(`${query} site:youtube.com`);
    if (fallback.length > 0) return fallback.slice(0, limit);
    return [{ title: "No results", url: searchUrl, description: `No direct results, try searching YouTube directly for "${query}"` }];
}

export async function youtubeTranscript(urlOrId) {
    const videoId = (() => {
        const m = String(urlOrId).match(/(?:v=|\/)([0-9A-Za-z_-]{11})/);
        return m ? m[1] : String(urlOrId).trim();
    })();
    const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;

    const html = await fetch(watchUrl, { headers: { "User-Agent": USER_AGENT } }).then(r => r.text());
    const captionMatch = html.match(/"captionTracks":\s*(\[.*?\])/s);
    if (captionMatch) {
        try {
            const tracks = JSON.parse(captionMatch[1].replace(/\\u0026/g, "&").replace(/\\/g, ""));
            const track = tracks.find(t => t.languageCode === "en") || tracks[0];
            if (track?.baseUrl) {
                const xml = await fetch(track.baseUrl).then(r => r.text());
                const texts = [...xml.matchAll(/<text[^>]*>(.*?)<\/text>/g)].map(m => m[1].replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/<[^>]+>/g, ""));
                const transcript = texts.join(" ");
                if (transcript.length > 0) {
                    const truncated = transcript.length > 15000 ? transcript.slice(0, 15000) + "\n\n[truncated]" : transcript;
                    return { videoId, url: watchUrl, transcript: truncated, source: "captions" };
                }
            }
        } catch {}
    }
    throw new Error("Transcript not available for this video");
}
