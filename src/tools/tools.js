export const tools = [
    {
        type: "function",
        function: {
            name: "create_file",
            description: "Create a file for the user and send it as a document. Supports text-based formats, pdf, and real xlsx spreadsheets",
            parameters: {
                type: "object",
                properties: {
                    message: { type: "string", description: "Message to send along with the file" },
                    filename: { type: "string", description: "Filename with extension, e.g. report.pdf, data.xlsx, data.csv, script.js" },
                    filetype: { type: "string", description: "File type: text, txt, html, pdf, xlsx, csv, json, markdown, js, css, py, xml, yaml, or sql" },
                    filecontent: { type: "string", description: "Full file content. For xlsx, provide clean comma-separated CSV rows (header row first). If a video transcript, include timestamps and an overall summary." }
                },
                required: ["message", "filename", "filetype", "filecontent"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "edit_file",
            description: "Edit the most recent file (one you created or a txt/pdf the user sent) and send it back with the same filename. Use this instead of create_file when the user asks to change, update, fix, add to, or remove something from an existing file.",
            parameters: {
                type: "object",
                properties: {
                    message: { type: "string", description: "Message to send along with the edited file" },
                    instruction: { type: "string", description: "Exactly what to change in the file, in detail" }
                },
                required: ["message", "instruction"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "create_voice",
            description: "Generate a natural neutral spoken voice message for the user using Neural TTS (supports English, Myanmar, Japanese, and Thai)",
            parameters: {
                type: "object",
                properties: {
                    message: { type: "string", description: "Clean readable caption to show with the audio (normal English/Burmese spelling, no [bracket] tags)" },
                    audioname: { type: "string", description: "Short title for the audio clip" },
                    audiocontent: { type: "string", description: "Plain neutral spoken script with NO [bracket] tags or markdown. Follow strict script-matched phonetics: (1) For Myanmar voice, write 100% in Myanmar script with ZERO raw English/Latin words — spell EVERY English word, name, acronym, and tech term phonetically in Burmese (e.g. Hello -> ဟယ်လို, Okay -> အိုကေ, Narihito -> နာရီဟီတို, API -> အေပီအိုင်, AI -> အေအိုင်, React -> ရီအက်, Server -> ဆာဗာ). (2) For English voice, write 100% in English with ZERO Myanmar script — spell every Myanmar word or non-English name in smooth English phonetics (e.g. မင်္ဂလာပါ -> Min-ga-la-ba, Narihito -> Na-ri-hee-toe)." }
                },
                required: ["message", "audioname", "audiocontent"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "generate_image",
            description: "Generate a brand new image from a text prompt (text-to-image). Use ONLY when user wants a new image from scratch and did NOT send a photo to edit. 1 minute cooldown per user.",
            parameters: {
                type: "object",
                properties: {
                    message: { type: "string", description: "Caption/message to send along with the image" },
                    prompt: { type: "string", description: "Detailed image generation prompt, be specific about style, composition, and details" }
                },
                required: ["message", "prompt"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "edit_image",
            description: "Edit/transform an existing image that the user sent (now or earlier in this chat) or the last generated/edited image. Use whenever user asks to edit, change, remove, add, filter, restyle, cartoonify, or transform a photo. Pass the exact tg-file:... image_url from the user's message or from 'Most recent image in this chat: ...'.",
            parameters: {
                type: "object",
                properties: {
                    image_url: { type: "string", description: "Exact tg-file:... reference from the user's message or from 'Most recent image in this chat: ...' - copy it verbatim" },
                    prompt: { type: "string", description: "Detailed edit instruction, e.g. 'make background blur, add sunglasses, change to anime style while keeping face identity'" },
                    message: { type: "string", description: "Caption/message to send along with the edited image" }
                },
                required: ["image_url", "prompt", "message"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "web_search",
            description: "Search the web for current or up-to-date information",
            parameters: {
                type: "object",
                properties: {
                    query: { type: "string", description: "The search query" }
                },
                required: ["query"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "web_scrape",
            description: "Scrape and extract content from a specific URL. Use when user provides a URL or asks to fetch/read content from a webpage",
            parameters: {
                type: "object",
                properties: {
                    url: { type: "string", description: "The URL to scrape and extract content from" }
                },
                required: ["url"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "web_crawl",
            description: "Crawl a website starting from a URL to discover and scrape multiple pages at once",
            parameters: {
                type: "object",
                properties: {
                    url: { type: "string", description: "Root URL to start crawling from" },
                    limit: { type: "integer", description: "Max number of pages to crawl (1-20, default 10)" },
                    maxDiscoveryDepth: { type: "integer", description: "Max crawl depth (1-3, default 2)" }
                },
                required: ["url"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "web_map",
            description: "Discover all URLs on a website (sitemap-aware) without scraping content",
            parameters: {
                type: "object",
                properties: {
                    url: { type: "string", description: "Root URL to map/discover links from" },
                    limit: { type: "integer", description: "Max number of URLs to discover (default 20)" }
                },
                required: ["url"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "create_poll",
            description: "Create a Telegram poll in the chat. Use when user asks to create a poll, vote, or survey",
            parameters: {
                type: "object",
                properties: {
                    question: { type: "string", description: "Poll question" },
                    options: { type: "array", items: { type: "string" }, description: "Poll options, 2-10 items" },
                    is_anonymous: { type: "boolean", description: "Anonymous poll, default true" },
                    allows_multiple_answers: { type: "boolean", description: "Allow multiple answers, default false" },
                    message: { type: "string", description: "Message to send along with the poll" }
                },
                required: ["question", "options"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "send_location",
            description: "Send a location/venue on the map. ALWAYS use this tool when you have latitude/longitude coordinates to share - never just write coordinates as text. Use when user asks for a location, coordinates, address, or you need to share any place on the map",
            parameters: {
                type: "object",
                properties: {
                    latitude: { type: "number", description: "Latitude" },
                    longitude: { type: "number", description: "Longitude" },
                    title: { type: "string", description: "Venue title, e.g. Malaysia Central Point" },
                    address: { type: "string", description: "Venue address, optional" },
                    message: { type: "string", description: "Message to send along with location - will be sent before the map" }
                },
                required: ["latitude", "longitude"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "youtube_search",
            description: "Search YouTube videos. Use when user asks to find YouTube videos",
            parameters: {
                type: "object",
                properties: {
                    query: { type: "string", description: "YouTube search query" },
                    limit: { type: "integer", description: "Max results (1-10, default 5)" }
                },
                required: ["query"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "youtube_transcript",
            description: "Get transcript/text from a YouTube video. Use when user provides a YouTube URL or video ID and asks for transcript, summary, or content",
            parameters: {
                type: "object",
                properties: {
                    url: { type: "string", description: "YouTube URL or 11-char video ID" }
                },
                required: ["url"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "analyze_image",
            description: "Analyze an image at a public URL using Gemini vision. Use when user sends an image, provides an image URL, or asks to describe/answer about an image. Returns detailed visual description.",
            parameters: {
                type: "object",
                properties: {
                    image_url: { type: "string", description: "Image to analyze: a tg-file:... reference from the user's message copied verbatim, or any public https URL" },
                    prompt: { type: "string", description: "Optional question or instruction about what to focus on in the image" }
                },
                required: ["image_url"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "transcribe_audio",
            description: "Transcribe an audio/voice file at a public URL using Whisper. Use when user sends a voice message, audio file, or provides an audio URL and you need the spoken text. Returns transcribed text.",
            parameters: {
                type: "object",
                properties: {
                    audio_url: { type: "string", description: "Audio or voice file to transcribe: a tg-file:... reference from the user's message copied verbatim, or any public https URL" },
                    prompt: { type: "string", description: "Optional prompt to guide transcription (e.g. language hint)" }
                },
                required: ["audio_url"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "reply_to_message",
            description: "Send your text reply as a Telegram quote-reply directly on top of the user's message. Use this when replying about a specific attachment (photo, video, document, voice) or a specific earlier message, so it's clear what you're responding to. Not needed for normal back-and-forth chat.",
            parameters: {
                type: "object",
                properties: {
                    message: { type: "string", description: "The reply text" }
                },
                required: ["message"]
            }
        }
    },

    {
        type: "function",
        function: {
            name: "transcribe_video",
            description: "Transcribe a video file at a public URL by extracting audio and using Whisper. Use when user sends a video or provides a video URL and you need transcript with timestamps. Returns segments with start, end, text.",
            parameters: {
                type: "object",
                properties: {
                    video_url: { type: "string", description: "Video file to transcribe: a tg-file:... reference from the user's message copied verbatim, or any public https URL" },
                    caption: { type: "string", description: "Optional caption or question about the video" }
                },
                required: ["video_url"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "save_memory",
            description: "Save an important long-term fact about this user (such as their name, preferences, timezone, interests, or ongoing project) so you remember it in future chats.",
            parameters: {
                type: "object",
                properties: {
                    fact: { type: "string", description: "Concise, self-contained fact to remember about the user (max 150 chars)" }
                },
                required: ["fact"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "forget_memory",
            description: "Remove saved long-term memories about this user that match a keyword when they ask you to forget something.",
            parameters: {
                type: "object",
                properties: {
                    keyword: { type: "string", description: "Keyword or phrase to match memories to delete" }
                },
                required: ["keyword"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "set_reminder",
            description: "Schedule a message/reminder for this user at a future UTC time. Always compute remind_at_iso in UTC using the current time tag. Supports one-time or repeating reminders if the user asks for multiple times.",
            parameters: {
                type: "object",
                properties: {
                    text: { type: "string", description: "The exact natural message to send directly to the user when the time arrives (in their chosen language, spoken directly to them — NO 'Reminder:' prefix and NO third-person phrasing)" },
                    remind_at_iso: { type: "string", description: "First reminder timestamp in strict ISO-8601 UTC format, e.g. 2026-12-24T13:30:00Z" },
                    repeat_count: { type: "integer", description: "Optional number of times to send (default 1, max 20). Only set > 1 if the user explicitly asks to be reminded multiple times." },
                    interval_minutes: { type: "number", description: "Optional minutes between repeated reminders when repeat_count > 1 (e.g. 10 for every 10 minutes, 60 for hourly, 1440 for daily)." },
                    message: { type: "string", description: "Confirmation message to send to the user right now in their chosen language" }
                },
                required: ["text", "remind_at_iso", "message"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "list_reminders",
            description: "List all upcoming unsent reminders scheduled for this user (returns id, text, remindAtUtc, remainingCount, intervalMinutes).",
            parameters: {
                type: "object",
                properties: {}
            }
        }
    },
    {
        type: "function",
        function: {
            name: "update_reminder",
            description: "Edit/reschedule an existing upcoming reminder for this user instead of creating a duplicate. Use whenever the user asks to change the time, message, or repeat count of a reminder they already set.",
            parameters: {
                type: "object",
                properties: {
                    reminder_id: { type: "string", description: "Optional reminder id from list_reminders. Omit to update the user's most recently created reminder." },
                    text: { type: "string", description: "Optional updated direct message text" },
                    remind_at_iso: { type: "string", description: "Optional updated future UTC ISO-8601 timestamp" },
                    repeat_count: { type: "integer", description: "Optional updated repeat count (1-20)" },
                    interval_minutes: { type: "number", description: "Optional updated minutes between repeats" },
                    message: { type: "string", description: "Confirmation message to send to the user right now in their chosen language" }
                },
                required: ["message"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "cancel_reminder",
            description: "Delete/cancel an existing upcoming reminder (or all reminders) for this user when they ask to cancel or stop a reminder.",
            parameters: {
                type: "object",
                properties: {
                    reminder_id: { type: "string", description: "Optional reminder id from list_reminders, or 'all' to cancel all reminders. Omit to cancel the most recently created reminder." },
                    message: { type: "string", description: "Confirmation message to send to the user right now in their chosen language" }
                },
                required: ["message"]
            }
        }
    }
];
