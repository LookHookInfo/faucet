/**
 * Serverless tweet verifier for the Hash Faucet - Vercel Function.
 *
 * Flow (no paid X API):
 * 1) User posts a tweet containing their wallet address + @HashCoinFarm + #hashcoin.
 * 2) User submits the tweet URL.
 * 3) Server verifies the tweet via public oEmbed (author + text), enforces
 *    one-time bindings in KV (tweet/wallet/author), then signs an EIP-712
 *    Attestation so the user can call claimAccess() on-chain.
 *
 * Required env:
 *   VERIFIER_PRIVATE_KEY
 *   UPSTASH_REDIS_REST_URL
 *   UPSTASH_REDIS_REST_TOKEN
 * Optional:
 *   ANYMODEL_API_KEY / ANYMODEL_URL / ANYMODEL_MODEL  (friendly thank-you text)
 *   CONTRACT_ADDRESS
 */

import { ethers } from "ethers";
import { kvGet, kvSetNX, kvMode, requireKv } from "./_lib/kv.js";

const EIP712_DOMAIN_TYPES = {
  EIP712Domain: [
    { name: "name", type: "string" },
    { name: "version", type: "string" },
    { name: "chainId", type: "uint256" },
    { name: "verifyingContract", type: "address" },
  ],
};

const ATTESTATION_TYPES = {
  Attestation: [
    { name: "user", type: "address" },
    { name: "nonce", type: "uint256" },
    { name: "expiry", type: "uint256" },
  ],
};

const MANDATORY_HANDLE = "@hashcoinfarm"; // compare lowercased
const MANDATORY_HASHTAG = "#hashcoin";
const AI_KEY = process.env.ANYMODEL_API_KEY;
const AI_URL = process.env.ANYMODEL_URL || "https://anymodel.org/v1/chat/completions";
const AI_MODEL = process.env.ANYMODEL_MODEL || "ag/gemini-2.5-flash";
const THANK_YOU_FALLBACK =
  "Thank you for supporting Mining Hash! The team appreciates you - handshake received. Your access is ready.";

function normalizeAddress(addr) {
  return ethers.getAddress(addr);
}

function extractTweetId(input) {
  if (!input || typeof input !== "string") return null;
  const s = input.trim();
  // allow raw numeric id
  if (/^\d{5,25}$/.test(s)) return s;
  // allow full URLs: x.com/user/status/ID or twitter.com/user/status/ID
  const m = s.match(/(?:twitter\.com|x\.com)\/(?:i\/web\/)?[A-Za-z0-9_]+\/status(?:es)?\/(\d{5,25})/i);
  if (m) return m[1];
  return null;
}

function extractAuthorFromOembed(oembed) {
  // author_url like https://twitter.com/username
  const url = oembed?.author_url || "";
  const m = url.match(/(?:twitter\.com|x\.com)\/([A-Za-z0-9_]+)/i);
  if (m) return m[1].toLowerCase();
  // fallback: "Name (@handle)" in author_name is not reliable, skip
  return null;
}

function htmlToText(html) {
  if (!html || typeof html !== "string") return "";
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

async function fetchTweetOembed(tweetUrl) {
  const endpoint = `https://publish.twitter.com/oembed?url=${encodeURIComponent(tweetUrl)}&omit_script=true&dnt=true`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(endpoint, {
      signal: controller.signal,
      headers: { "User-Agent": "HashFaucetVerifier/1.0" },
    });
    clearTimeout(timer);
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return { ok: false, status: res.status, error: `oEmbed error ${res.status}${text ? ": " + text.slice(0, 120) : ""}` };
    }
    const data = await res.json();
    return { ok: true, data };
  } catch (e) {
    clearTimeout(timer);
    return { ok: false, error: `oEmbed fetch failed: ${e.message}` };
  }
}

function verifyTweetContent({ text, userAddress, author }) {
  const lower = (text || "").toLowerCase();
  const addrLower = userAddress.toLowerCase();
  const problems = [];
  if (!lower.includes(addrLower)) problems.push("tweet must contain your wallet address");
  if (!lower.includes(MANDATORY_HANDLE)) problems.push("tweet must mention @HashCoinFarm");
  if (!lower.includes(MANDATORY_HASHTAG)) problems.push("tweet must include #hashcoin");
  if (!author) problems.push("could not determine tweet author");
  return { ok: problems.length === 0, problems, lower, author };
}

async function reserveBindings({ tweetId, address, author }) {
  // Simple & reliable: one wallet = one verified identity.
  // If wallet was already verified, allow re-issuing signature (idempotent).
  const tweetKey = `tweet:${tweetId}`;
  const addrKey = `addr:${address.toLowerCase()}`;
  const authorKey = `author:${author}`;
  const addr = address.toLowerCase();

  const [existingTweet, existingAddr, existingAuthor] = await Promise.all([
    kvGet(tweetKey),
    kvGet(addrKey),
    kvGet(authorKey),
  ]);

  // Wallet already verified -> idempotent success (unblocks retries / redeploys).
  if (existingAddr) {
    return {
      ok: true,
      reused: true,
      binding: {
        tweetId: existingAddr.tweetId || tweetId,
        author: existingAddr.author || author,
      },
    };
  }

  // New wallet: prevent tweet/author reuse.
  if (existingAuthor && existingAuthor.address !== addr) {
    return { ok: false, error: "This X account is already linked to another wallet." };
  }
  if (existingTweet && existingTweet.address !== addr) {
    return { ok: false, error: "This tweet was already used by another wallet." };
  }

  // Reserve atomically; tolerate races by re-reading.
  const tweetSet = await kvSetNX(tweetKey, { address: addr, author, usedAt: Date.now() });
  if (!tweetSet) {
    const cur = await kvGet(tweetKey);
    if (!(cur && cur.address === addr)) return { ok: false, error: "This tweet was already used." };
  }

  const addrSet = await kvSetNX(addrKey, { tweetId, author, linkedAt: Date.now() });
  if (!addrSet) {
    const cur = await kvGet(addrKey);
    if (cur) return { ok: true, reused: true, binding: { tweetId: cur.tweetId || tweetId, author: cur.author || author } };
    return { ok: false, error: "Could not reserve wallet verification. Please retry." };
  }

  const authorSet = await kvSetNX(authorKey, { address: addr, tweetId, linkedAt: Date.now() });
  if (!authorSet) {
    const cur = await kvGet(authorKey);
    if (!(cur && cur.address === addr)) return { ok: false, error: "This X account is already linked to another wallet." };
  }

  return { ok: true, reused: false, binding: { tweetId, author } };
}

async function generateThankYou({ author, address }) {
  if (!AI_KEY) return THANK_YOU_FALLBACK;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const body = JSON.stringify({
      model: AI_MODEL,
      messages: [
        {
          role: "system",
          content:
            "Write a single short friendly thank-you note (max 220 chars) from the Mining Hash project team to a user who just verified their tweet. Include a warm handshake vibe. No hashtags, no links, no markdown, no quotes. Plain text only.",
        },
        { role: "user", content: `User @${author} (wallet ${address.slice(0, 6)}...${address.slice(-4)}) verified their tweet.` },
      ],
      temperature: 0.7,
      max_tokens: 80,
    });
    const res = await fetch(AI_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${AI_KEY}` },
      body,
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return THANK_YOU_FALLBACK;
    const data = await res.json().catch(() => null);
    const text = (data?.choices?.[0]?.message?.content || "").replace(/\s+/g, " ").trim();
    return text || THANK_YOU_FALLBACK;
  } catch {
    clearTimeout(timer);
    return THANK_YOU_FALLBACK;
  }
}

function signAttestation(userAddress, nonce, verifyingContract, chainId) {
  if (!process.env.VERIFIER_PRIVATE_KEY) {
    throw new Error("VERIFIER_PRIVATE_KEY not configured");
  }
  const verifier = new ethers.Wallet(process.env.VERIFIER_PRIVATE_KEY);
  const expiry = Math.floor(Date.now() / 1000) + 3600 * 24 * 7; // 7 days
  const attestation = { user: userAddress, nonce, expiry };
  const domain = {
    name: "HashFaucetV5",
    version: "1",
    chainId,
    verifyingContract,
  };
  return verifier.signTypedData(domain, ATTESTATION_TYPES, attestation).then((signature) => ({ attestation, signature }));
}

async function handle(reqBody) {
  const { userAddress, tweetUrl, nonce, verifyingContract, chainId } = reqBody || {};

  try {
    requireKv();
  } catch (e) {
    return { status: 500, body: { error: e.message } };
  }

  if (!userAddress) return { status: 400, body: { error: "userAddress required" } };
  if (!tweetUrl) return { status: 400, body: { error: "tweetUrl required" } };
  if (!verifyingContract) return { status: 400, body: { error: "verifyingContract required" } };

  let addr;
  try {
    addr = normalizeAddress(userAddress);
  } catch {
    return { status: 400, body: { error: "Invalid address" } };
  }

  const tweetId = extractTweetId(tweetUrl);
  if (!tweetId) {
    return { status: 400, body: { error: "Invalid tweet link. Paste a full x.com/twitter.com status URL." } };
  }

  // Build canonical URL for oEmbed (x.com works fine)
  const canonicalUrl = `https://x.com/i/status/${tweetId}`;
  const oembed = await fetchTweetOembed(canonicalUrl);
  if (!oembed.ok) {
    const msg = oembed.status === 404
      ? "Tweet not found. Make sure the tweet is public and the link is correct."
      : (oembed.error || "Could not verify the tweet right now.");
    return { status: 400, body: { error: msg } };
  }

  const author = extractAuthorFromOembed(oembed.data);
  const text = htmlToText(oembed.data.html || "");
  const check = verifyTweetContent({ text, userAddress: addr, author });
  if (!check.ok) {
    return {
      status: 403,
      body: {
        eligible: false,
        error: "Tweet check failed: " + check.problems.join("; "),
        details: { author, tweetId },
      },
    };
  }

  // One-time bindings (anti-reuse / basic anti-sybil)
  const reserved = await reserveBindings({ tweetId, address: addr, author });
  if (!reserved.ok) {
    return { status: 409, body: { eligible: false, error: reserved.error } };
  }

  // Sign attestation
  let signatureResult;
  try {
    signatureResult = await signAttestation(addr, nonce || 0, verifyingContract, chainId || 8453);
  } catch (error) {
    return { status: 500, body: { error: `Sign failed: ${error.message}` } };
  }

  const thankYou = await generateThankYou({ author, address: addr });
  const bound = reserved.binding || { tweetId, author };

  return {
    status: 200,
    body: {
      eligible: true,
      reused: Boolean(reserved.reused),
      ...signatureResult,
      tweet: { id: bound.tweetId, author: bound.author, url: `https://x.com/i/status/${bound.tweetId}` },
      thankYou,
      kv: kvMode(),
    },
  };
}

// ===== Vercel serverless entry =====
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

// ===== Local dev fallback (node api/verify.js) =====
const isDirectRun =
  process.argv[1] &&
  (process.argv[1].endsWith("api/verify.js") || process.argv[1].endsWith("api\\verify.js"));

if (isDirectRun) {
  const dotenv = (await import("dotenv")).default;
  dotenv.config();
  const express = (await import("express")).default;
  const cors = (await import("cors")).default;
  const app = express();
  app.use(cors());
  app.use(express.json());
  app.use("/api/verify", async (req, res) => {
    try {
      const result = await handle(req.body || {});
      res.status(result.status).json(result.body);
    } catch (e) {
      res.status(500).json({ error: `Internal error: ${e.message}` });
    }
  });
  app.get("/health", (req, res) => res.json({ status: "ok", endpoint: "/api/verify", kv: kvMode() }));
  const PORT = process.env.PORT || 3001;
  app.listen(PORT, () => console.log(`Local verifier on http://localhost:${PORT}/api/verify (kv=${kvMode()})`));
}
