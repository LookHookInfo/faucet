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
const TWEET_MAX_LEN = Number(process.env.TWEET_MAX_LEN || 270);
const AI_TIMEOUT_MS = Number(process.env.AI_TIMEOUT_MS || 5000);

const MANDATORY_HANDLE = "@HashCoinFarm";
const MANDATORY_HASHTAG = "#hashcoin";

const PROJECT_KNOWLEDGE = `
Mining Hash is a Web3 mining ecosystem built on the Base network by the LookHook team.
- HASH is the native utility token (max supply 10B), fully on-chain mining via NFT equipment and staking.
- 80% mining rewards, 10% partners, 10% marketing/community quests & airdrops.
- Products: GemFun, De-Vote DAO, .hash Name Service, Plasma Cat NFTs, Lock Staking, Pager.
`;

const TEMPLATES = [
  `Mining Hash on Base: mine HASH via NFT gear & staking. My wallet {ADDR} is joining the faucet. @HashCoinFarm #hashcoin ${FAUCET_URL}`,
  `I am claiming my spot in the Mining Hash ecosystem on Base. Wallet {ADDR} @HashCoinFarm #hashcoin ${FAUCET_URL}`,
  `Mining HASH on Base with @HashCoinFarm. My address {ADDR} #hashcoin ${FAUCET_URL}`,
  `Joining Mining Hash faucet on Base. Wallet {ADDR} @HashCoinFarm #hashcoin ${FAUCET_URL}`,
];

function stableHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function fitTweet(text, hardLimit) {
  let clean = (text || "").replace(/\s+/g, " ").trim();
  if (clean.length <= hardLimit) return clean;
  let cut = clean.slice(0, hardLimit);
  const lastSpace = cut.lastIndexOf(" ");
  if (lastSpace > hardLimit * 0.6) cut = cut.slice(0, lastSpace);
  return cut.replace(/[.,;:!? ]+$/, "").trim();
}

function finalizeTweet(text, address) {
  let out = (text || "")
    .replace(/\*\*/g, "")
    .replace(/\s+/g, " ")
    .replace(/\$HASH\b/gi, "HASH")
    .trim();
  // ensure address present
  if (address && !out.toLowerCase().includes(address.toLowerCase())) {
    out = `${out} ${address}`.trim();
  }
  out = fitTweet(out, TWEET_MAX_LEN);
  if (!out.includes(MANDATORY_HANDLE)) out += ` ${MANDATORY_HANDLE}`;
  if (!out.toLowerCase().includes(MANDATORY_HASHTAG)) out += ` ${MANDATORY_HASHTAG}`;
  if (!out.includes(FAUCET_URL)) out += ` ${FAUCET_URL}`;
  // final safety: address must survive truncation
  if (address && !out.toLowerCase().includes(address.toLowerCase())) {
    // rebuild compact form
    out = `Mining Hash faucet on Base. ${address} ${MANDATORY_HANDLE} ${MANDATORY_HASHTAG} ${FAUCET_URL}`;
  }
  return fitTweet(out.trim(), TWEET_MAX_LEN);
}

async function generateWithAI(address) {
  if (!AI_KEY) return null;
  const userHint = `${address.slice(0, 6)}...${address.slice(-4)}`;
  const system = [
    "You are a marketing copywriter for Mining Hash, a Web3 mining ecosystem on the Base network.",
    "Write ONE short promotional Tweet (well under 270 characters).",
    `You MUST include the exact handle "${MANDATORY_HANDLE}" and hashtag "${MANDATORY_HASHTAG}".`,
    `You MUST include this exact wallet address: ${address} (verbatim).`,
    "Never write the token with a dollar sign (no $HASH). Write HASH.",
    "Add 1 relevant hashtag max (e.g. #Web3 #Base).",
    `Include the faucet link: ${FAUCET_URL}.`,
    "Keep it natural and friendly. 1 emoji max. No markdown, no quotes.",
    "Output ONLY the tweet text.",
  ].join("\n");
  const user = `Ecosystem facts:\n${PROJECT_KNOWLEDGE}\n\nPersonalisation: wallet ${address} (${userHint}). Generate the tweet now.`;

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
        temperature: 0.8,
        max_tokens: 140,
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) return null;
    const data = await resp.json().catch(() => null);
    const text = data?.choices?.[0]?.message?.content || "";
    if (!text) return null;
    return finalizeTweet(text, address);
  } catch (e) {
    clearTimeout(timer);
    console.error("AI generate error", e.message);
    return null;
  }
}

function pickTemplate(address) {
  const idx = stableHash(address) % TEMPLATES.length;
  return TEMPLATES[idx].replace("{ADDR}", address);
}

async function handle(reqBody) {
  const { userAddress } = reqBody || {};
  if (!userAddress) return { status: 400, body: { error: "userAddress required" } };
  const addr = String(userAddress).trim();
  const aiTweet = await generateWithAI(addr);
  const tweet = aiTweet || finalizeTweet(pickTemplate(addr), addr);
  return { status: 200, body: { tweet, generatedBy: aiTweet ? "ai" : "template" } };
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
