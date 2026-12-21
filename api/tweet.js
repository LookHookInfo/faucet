/**
 * Serverless tweet generator for the Hash Faucet - Vercel Function.
 *
 * Generates a short promotional tweet that includes:
 *   - the user's wallet address (required for verification)
 *   - @HashCoinFarm and #hashcoin
 *   - faucet link
 *
 * Deployed as: /api/tweet
 */

export const config = { maxDuration: 30 };

const AI_KEY = process.env.ANYMODEL_API_KEY;
const AI_URL = process.env.ANYMODEL_URL || "https://anymodel.org/v1/chat/completions";
const AI_MODEL = process.env.ANYMODEL_MODEL || "ag/gemini-2.5-flash";
const FAUCET_URL = process.env.FAUCET_URL || "https://faucet.lookhook.info";
const TWEET_MAX_LEN = Number(process.env.TWEET_MAX_LEN || 320);
const AI_TIMEOUT_MS = Number(process.env.AI_TIMEOUT_MS || 6000);

const MANDATORY_HANDLE = "@HashCoinFarm";
const MANDATORY_HASHTAG = "#hashcoin";

const PROJECT_KNOWLEDGE = `
Mining Hash is a Web3 mining ecosystem built on the Base network by the LookHook team.
- HASH is the native utility token (max supply 10B), fully on-chain mining via NFT equipment and staking.
- 80% mining rewards, 10% partners, 10% marketing/community quests & airdrops.
- Products: GemFun, De-Vote DAO, .hash Name Service, Plasma Cat NFTs, Lock Staking, Pager.
`;

const LEARN_LINKS = [
  { url: "https://x.com/HashCoinFarm/status/2122265133569208776", featured: true },
  { url: "https://x.com/HashCoinFarm/status/2072581686655610985", featured: true },
];

const HASHTAG_POOL = ["#Base", "#Crypto", "#Airdrop", "#Web3", "#DeFi", "#NFT"];
const OPENERS = [
  "Faucet is live 🚰",
  "HASH faucet is live 🚰",
  "Mining Hash faucet is open 🚰",
  "Free HASH faucet is live 🚰",
];
const CTAS = [
  "Grab your #hashcoin from Mining Hash on Base.",
  "Claim your #hashcoin on Mining Hash (Base).",
  "Get your #hashcoin from Mining Hash on Base.",
  "Mine & grab #hashcoin with Mining Hash on Base.",
];

const CLAIM_OPENERS = [
  "Just claimed HASH from the faucet ✅",
  "I got my HASH from Mining Hash faucet ✅",
  "Claimed HASH on Base ✅",
  "HASH faucet claim received ✅",
];
const CLAIM_CTAS = [
  "Grab your #hashcoin from Mining Hash on Base.",
  "You can claim your #hashcoin too on Mining Hash (Base).",
  "Get your #hashcoin from Mining Hash on Base.",
  "Join and grab #hashcoin from Mining Hash on Base.",
];

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function pickHashtags() {
  const count = 2 + Math.floor(Math.random() * 3); // 2-4
  return shuffle(HASHTAG_POOL).slice(0, count);
}

function normalizeText(text) {
  return (text || "")
    .replace(/\r\n/g, "\n")
    .replace(/\*\*/g, "")
    .replace(/\$HASH\b/gi, "HASH")
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l, i, arr) => !(l === "" && arr[i - 1] === ""))
    .join("\n")
    .trim();
}

function fitTweet(text, hardLimit) {
  let clean = normalizeText(text);
  if (clean.length <= hardLimit) return clean;
  const lines = clean.split("\n");
  let out = "";
  for (const line of lines) {
    const next = out ? `${out}\n${line}` : line;
    if (next.length <= hardLimit) out = next;
    else break;
  }
  if (!out) {
    out = clean.slice(0, hardLimit);
    const lastSpace = out.lastIndexOf(" ");
    if (lastSpace > hardLimit * 0.6) out = out.slice(0, lastSpace);
  }
  return out.replace(/[.,;:!? ]+$/, "").trim();
}

function finalizeTweet(text, address, learnUrl, hashtags) {
  let out = normalizeText(text);
  const lower = out.toLowerCase();

  if (address && !lower.includes(address.toLowerCase())) {
    out += `\nWallet: ${address}`;
  }
  if (!out.toLowerCase().includes(MANDATORY_HASHTAG)) {
    out += ` ${MANDATORY_HASHTAG}`;
  }
  if (!out.includes(MANDATORY_HANDLE)) {
    out += `\n${MANDATORY_HANDLE}`;
  }
  if (!out.includes(FAUCET_URL)) {
    out += `\nFaucet: ${FAUCET_URL}`;
  }
  if (learnUrl && !out.includes(learnUrl)) {
    out += `\nLearn more: ${learnUrl}`;
  }
  // ensure at least a couple of useful hashtags are present
  const presentTags = hashtags.filter((t) => out.toLowerCase().includes(t.toLowerCase()));
  if (presentTags.length < 2) {
    const toAdd = hashtags.filter((t) => !out.toLowerCase().includes(t.toLowerCase())).slice(0, 2);
    if (toAdd.length) out += `\n${toAdd.join(" ")}`;
  }

  out = fitTweet(out, TWEET_MAX_LEN);

  // final safety: mandatory parts must survive truncation
  const mustHaveAddr = address && out.toLowerCase().includes(address.toLowerCase());
  const mustHaveHandle = out.includes(MANDATORY_HANDLE);
  const mustHaveTag = out.toLowerCase().includes(MANDATORY_HASHTAG);
  if (!mustHaveAddr || !mustHaveHandle || !mustHaveTag) {
    out = buildTemplateTweet(address, learnUrl, hashtags);
  }
  return out.trim();
}

function buildTemplateTweet(address, learnUrl, hashtags, mode = "verify") {
  const learn = learnUrl || pick(LEARN_LINKS).url;
  const tags = (hashtags && hashtags.length ? hashtags : pickHashtags()).join(" ");
  const isClaim = mode === "claim";
  const opener = pick(isClaim ? CLAIM_OPENERS : OPENERS);
  const cta = pick(isClaim ? CLAIM_CTAS : CTAS);
  const lines = [
    opener,
    cta,
    `Learn more: ${learn}`,
    `Faucet: ${FAUCET_URL}`,
  ];
  if (address) lines.push(`Wallet: ${address}`);
  lines.push(`${MANDATORY_HANDLE} ${tags}`);
  return lines.join("\n");
}

async function generateWithAI(address, learnUrl, hashtags, mode = "verify") {
  if (!AI_KEY) return null;
  const tagLine = hashtags.join(" ");
  const isClaim = mode === "claim";

  const structure = isClaim
    ? [
        "Just claimed HASH from the faucet ✅",
        "Grab your #hashcoin from Mining Hash on Base.",
        `Learn more: ${learnUrl}`,
        `Faucet: ${FAUCET_URL}`,
        `@HashCoinFarm ${tagLine}`,
      ]
    : [
        "Faucet is live 🚰",
        "Grab your #hashcoin from Mining Hash on Base.",
        `Learn more: ${learnUrl}`,
        `Faucet: ${FAUCET_URL}`,
        `Wallet: ${address}`,
        `@HashCoinFarm ${tagLine}`,
      ];

  const rules = [
    `- MUST include ${MANDATORY_HANDLE} and ${MANDATORY_HASHTAG}`,
    `- MUST include the learn link: ${learnUrl}`,
    `- MUST include the faucet link: ${FAUCET_URL}`,
    `- Include these extra hashtags: ${tagLine}`,
    "- Never write $HASH. Write HASH.",
    "- No markdown, no quotes. 1 emoji max total.",
    "- Keep total length under 320 characters.",
  ];
  if (!isClaim && address) rules.unshift(`- MUST include the exact wallet address: ${address}`);
  if (isClaim) {
    rules.unshift("- MUST clearly state the user already claimed/received HASH from the Mining Hash faucet (past tense).");
    rules.push("- Do NOT include a wallet address.");
  }

  const system = [
    "You are a marketing copywriter for Mining Hash, a Web3 mining ecosystem on the Base network.",
    "Write ONE useful, structured promotional tweet. Make it readable with line breaks.",
    "Use this exact structure (you may vary opener/CTA wording slightly but keep it clear):",
    ...structure,
    "",
    "Rules:",
    ...rules,
    "Output ONLY the tweet text.",
  ].join("\n");

  const user = isClaim
    ? `Ecosystem facts:\n${PROJECT_KNOWLEDGE}\n\nContext: the user already claimed HASH from the Mining Hash faucet on Base. Generate the tweet now.`
    : `Ecosystem facts:\n${PROJECT_KNOWLEDGE}\n\nPersonalisation: wallet ${address} (${address.slice(0, 6)}...${address.slice(-4)}). Generate the tweet now.`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);
  try {
    const resp = await fetch(AI_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${AI_KEY}` },
      body: JSON.stringify({
        model: AI_MODEL,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        temperature: 0.9,
        max_tokens: 220,
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) return null;
    const data = await resp.json().catch(() => null);
    const text = data?.choices?.[0]?.message?.content || "";
    if (!text) return null;
    return finalizeTweet(text, address, learnUrl, hashtags);
  } catch (e) {
    clearTimeout(timer);
    console.error("AI generate error", e.message);
    return null;
  }
}

async function handle(reqBody) {
  const { userAddress, mode } = reqBody || {};
  const tweetMode = mode === "claim" ? "claim" : "verify";
  if (tweetMode === "verify" && !userAddress) {
    return { status: 400, body: { error: "userAddress required" } };
  }
  const addr = userAddress ? String(userAddress).trim() : "";
  const learnUrl = pick(LEARN_LINKS).url;
  const hashtags = pickHashtags();
  const aiTweet = await generateWithAI(addr, learnUrl, hashtags, tweetMode);
  const tweet = aiTweet || buildTemplateTweet(addr, learnUrl, hashtags, tweetMode);
  return { status: 200, body: { tweet, generatedBy: aiTweet ? "ai" : "template", mode: tweetMode } };
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  try {
    const result = await handle(body || {});
    return res.status(result.status).json(result.body);
  } catch (error) {
    console.error("Unhandled error:", error);
    return res.status(500).json({ error: `Internal error: ${error.message}` });
  }
}

const isDirectRun =
  process.argv[1] &&
  (process.argv[1].endsWith("api/tweet.js") || process.argv[1].endsWith("api\\tweet.js"));

if (isDirectRun) {
  const dotenv = (await import("dotenv")).default;
  dotenv.config();
  const express = (await import("express")).default;
  const cors = (await import("cors")).default;
  const app = express();
  app.use(cors());
  app.use(express.json());
  app.post("/api/tweet", async (req, res) => {
    try {
      const result = await handle(req.body || {});
      res.status(result.status).json(result.body);
    } catch (e) {
      res.status(500).json({ error: `Internal error: ${e.message}` });
    }
  });
  app.get("/health", (req, res) => res.json({ status: "ok", endpoint: "/api/tweet" }));
  const PORT = process.env.PORT || 3002;
  app.listen(PORT, () => console.log(`Local tweet generator on http://localhost:${PORT}/api/tweet`));
}
