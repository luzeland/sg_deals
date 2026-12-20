/**
 * Free Cloudflare Worker bridge: lets Telegram /slash commands and inline buttons
 * trigger your GitHub Actions `daily_deals.yml` workflow instantly.
 *
 * Required Cloudflare Worker Secrets (Settings -> Variables and Secrets):
 *   - TELEGRAM_BOT_TOKEN  : your @BotFather token
 *   - TELEGRAM_CHAT_ID    : your numeric Telegram chat ID
 *   - GITHUB_TOKEN        : GitHub Fine-grained PAT with Actions: Read & Write on luzeland/sg_deals
 *   - GITHUB_REPO         : optional, defaults to "luzeland/sg_deals"
 */

const HELP_TEXT = [
  "<b>🍽️ SG Food Deals Bot — Commands</b>",
  "/today — Deals for today",
  "/tmr — Deals for tomorrow",
  "/week — Deals for this week",
  "/nextweek — Deals for next week",
  "/date 2026-12-25 — Specific date (or range: 2026-12-25..2026-12-31)",
  "/near Bugis — Deals & popular food near area or 6-digit SG postal (e.g. /near 188065)",
  "/cuisine japanese — Filter by cuisine (japanese, korean, halal, cafe, buffet, hotpot, hawker, etc.)",
  "/food japanese Bugis — Cuisine + location together (or /food ramen 188065)",
  "/price 15 — Deals $15 and under",
  "/cheap — 💸 Cheapest deals first (also add <code>cheap</code> to any command, e.g. <code>/cuisine japanese cheap</code>)",
  "/group double — Filter by single, double (1-for-1), or family",
  "/student — 🎓 Student-pass deals & cheap sets",
  "/random — 🎲 Surprise me with 3 random deals",
  "/clearance — 🛒 Supermarket, Donki & late-night clearance",
  "/weekend — 🎉 Weekend planner (1-for-1s, buffets & bundles)",
  "/watch matcha — 🔔 Search deals matching your craving",
  "/grocery milo — 🛒 Compare item prices across SG supermarkets",
  "/addsource @channel — ➕ Add a new Telegram channel or RSS URL",
  "/save note — ⭐ Pin a deal note inside this chat",
  "/all — Send latest unfiltered digest",
  "/help — Show this menu",
].join("\n");

const MORE_OPTIONS_KEYBOARD = {
  inline_keyboard: [
    [
      { text: "📅 Today", callback_data: "cmd:/today" },
      { text: "⏭️ Tomorrow", callback_data: "cmd:/tmr" },
      { text: "🗓️ This Week", callback_data: "cmd:/week" },
    ],
    [
      { text: "💸 Cheapest", callback_data: "cmd:/cheap" },
      { text: "🎓 Student", callback_data: "cmd:/student" },
      { text: "🎲 Surprise Me", callback_data: "cmd:/random" },
    ],
    [
      { text: "🎉 Weekend", callback_data: "cmd:/weekend" },
      { text: "🛒 Clearance", callback_data: "cmd:/clearance" },
      { text: "👥 1-for-1", callback_data: "cmd:/group double" },
    ],
    [
      { text: "💵 Under $15", callback_data: "cmd:/price 15" },
      { text: "🍣 Japanese", callback_data: "cmd:/cuisine japanese" },
      { text: "🇰🇷 Korean", callback_data: "cmd:/cuisine korean" },
    ],
    [
      { text: "☕ Cafe", callback_data: "cmd:/cuisine cafe" },
      { text: "🍲 Buffet", callback_data: "cmd:/cuisine buffet" },
      { text: "❓ Help", callback_data: "cmd:/help" },
    ],
  ],
};

async function replyTelegram(env, chatId, text, replyMarkup = null) {
  const body = { chat_id: chatId, text, parse_mode: "HTML" };
  if (replyMarkup) body.reply_markup = replyMarkup;
  const resp = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return resp.json().catch(() => null);
}

async function pinTelegramMessage(env, chatId, messageId) {
  await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/pinChatMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, message_id: messageId, disable_notification: true }),
  });
}

async function answerCallback(env, callbackId) {
  await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/answerCallbackQuery`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ callback_query_id: callbackId }),
  });
}

async function triggerWorkflow(env, inputs) {
  const repo = env.GITHUB_REPO || "luzeland/sg_deals";
  const url = `https://api.github.com/repos/${repo}/actions/workflows/daily_deals.yml/dispatches`;
  const resp = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "sg-deals-telegram-worker",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ ref: "main", inputs }),
  });
  return resp.ok;
}

async function handleCommand(env, chatId, text) {
  const tokens = text.trim().split(/\s+/);
  const rawCmd = tokens.shift() || "";
  const cmd = rawCmd.toLowerCase().split("@")[0];

  // Optional trailing "cheap" modifier works on ANY command (e.g. "/cuisine japanese cheap")
  let sortBy = "balanced";
  if (tokens.length > 0 && tokens[tokens.length - 1].toLowerCase() === "cheap" && cmd !== "/save" && cmd !== "/grocery" && cmd !== "/addsource") {
    sortBy = "cheapest";
    tokens.pop();
  }

  const arg = tokens.join(" ").trim();

  if (cmd === "/start" || cmd === "/help") {
    await replyTelegram(env, chatId, HELP_TEXT, MORE_OPTIONS_KEYBOARD);
    return;
  }

  if (cmd === "/grocery" && arg) {
    const q = encodeURIComponent(arg);
    const kb = {
      inline_keyboard: [
        [
          { text: "🔵 FairPrice", url: `https://www.fairprice.com.sg/search?query=${q}` },
          { text: "🟢 Sheng Siong", url: `https://shengsiong.com.sg/search?q=${q}` },
        ],
        [
          { text: "🔴 Cold Storage", url: `https://coldstorage.com.sg/search?q=${q}` },
          { text: "🟠 Giant", url: `https://giant.sg/search?q=${q}` },
        ],
        [
          { text: "💜 RedMart", url: `https://redmart.lazada.sg/catalog/?q=${q}` },
          { text: "🛍️ Shopee", url: `https://shopee.sg/search?keyword=${q}` },
        ],
        [
          { text: "📦 Amazon Fresh", url: `https://www.amazon.sg/s?k=${q}&i=fresh` },
          { text: "📱 PriceKaki App", url: "https://pricekaki.sg/" },
        ],
      ],
    };
    await replyTelegram(env, chatId, `<b>🛒 Compare Prices for "${arg}"</b>\nTap any store below to jump straight to search results (or use PriceKaki for unit-price history):`, kb);
    return;
  }

  if (cmd === "/save" && arg) {
    const sent = await replyTelegram(env, chatId, `<b>⭐ Saved Deal:</b>\n${arg}`);
    const msgId = sent?.result?.message_id;
    if (msgId) await pinTelegramMessage(env, chatId, msgId);
    return;
  }

  const inputs = {
    date_mode: "all",
    custom_date: "",
    region: "",
    cuisine: "",
    group_size: "all",
    max_price: "",
    include_popular_food: "false",
    mode: "normal",
    sort_by: sortBy,
    watch_keywords: "",
    add_source: "",
  };

  if (cmd === "/today") {
    inputs.date_mode = "today";
  } else if (cmd === "/tmr" || cmd === "/tomorrow") {
    inputs.date_mode = "tomorrow";
  } else if (cmd === "/week") {
    inputs.date_mode = "this_week";
  } else if (cmd === "/nextweek") {
    inputs.date_mode = "next_week";
  } else if (cmd === "/date" && arg) {
    inputs.custom_date = arg;
  } else if (cmd === "/near" && arg) {
    inputs.region = arg;
    inputs.include_popular_food = "true";
  } else if (cmd === "/cuisine" && arg) {
    inputs.cuisine = arg.toLowerCase();
    inputs.include_popular_food = "true";
  } else if (cmd === "/food" && tokens.length >= 2) {
    inputs.cuisine = tokens[0].toLowerCase();
    inputs.region = tokens.slice(1).join(" ").trim();
    inputs.include_popular_food = "true";
  } else if (cmd === "/price" && arg) {
    inputs.max_price = arg.replace(/[^0-9.]/g, "");
  } else if (cmd === "/cheap") {
    inputs.sort_by = "cheapest";
  } else if (cmd === "/group" && ["single", "double", "family"].includes(arg.toLowerCase())) {
    inputs.group_size = arg.toLowerCase();
  } else if (cmd === "/student") {
    inputs.mode = "student";
  } else if (cmd === "/random") {
    inputs.mode = "random";
  } else if (cmd === "/clearance") {
    inputs.mode = "clearance";
  } else if (cmd === "/weekend") {
    inputs.mode = "weekend";
  } else if (cmd === "/watch" && arg) {
    inputs.mode = "watch";
    inputs.watch_keywords = arg;
  } else if (cmd === "/addsource" && arg) {
    inputs.add_source = arg;
  } else if (cmd === "/all") {
    inputs.date_mode = "all";
  } else {
    await replyTelegram(env, chatId, `Unknown command.\n\n${HELP_TEXT}`, MORE_OPTIONS_KEYBOARD);
    return;
  }

  const ok = await triggerWorkflow(env, inputs);
  if (ok) {
    const note = cmd === "/addsource" ? "➕ Adding source to sources.json (~20s)..." : "🔎 Searching deals now—give it ~15–20 seconds!";
    await replyTelegram(env, chatId, note);
  } else {
    await replyTelegram(env, chatId, "⚠️ Couldn't trigger GitHub Actions. Check GITHUB_TOKEN permissions.");
  }
}

export default {
  async fetch(request, env) {
    if (request.method !== "POST") {
      return new Response("SG Deals Bot Worker is running.", { status: 200 });
    }

    const update = await request.json().catch(() => null);
    const allowedId = String(env.TELEGRAM_CHAT_ID || "").trim();

    if (update?.callback_query) {
      const cq = update.callback_query;
      const chatId = String(cq.message?.chat?.id || "");
      await answerCallback(env, cq.id);
      if (!chatId || (allowedId && chatId !== allowedId)) {
        return new Response("ok", { status: 200 });
      }
      const data = String(cq.data || "");
      if (data === "more_options") {
        await replyTelegram(env, chatId, "<b>🔎 Pick your next search:</b>", MORE_OPTIONS_KEYBOARD);
      } else if (data.startsWith("cmd:")) {
        await handleCommand(env, chatId, data.slice(4));
      }
      return new Response("ok", { status: 200 });
    }

    const msg = update?.message;
    const text = (msg?.text || "").trim();
    const chatId = String(msg?.chat?.id || "");

    if (!chatId || (allowedId && chatId !== allowedId)) {
      return new Response("ok", { status: 200 });
    }

    await handleCommand(env, chatId, text);
    return new Response("ok", { status: 200 });
  },
};
