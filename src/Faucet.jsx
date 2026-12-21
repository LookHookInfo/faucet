import React, { useState, useEffect, useCallback, useRef } from "react";
import { ConnectButton, useActiveAccount } from "thirdweb/react";
import { defineChain } from "thirdweb/chains";
import { ethers } from "ethers";
import { createWallet } from "thirdweb/wallets";

import {
  walletConnectProjectId,
  CONTRACT_ADDRESS,
  VERIFIER_SERVER,
  CHAIN_ID,
  CONTRACT_ABI,
  MULTICALL3_ADDRESS,
  MULTICALL3_ABI,
} from "./config";
import EcoGrid from "./EcoGrid";
import { useToast } from "./Toast";
import "./styles.css";

const TWEET_TIPS = [
  "Crafting the perfect words...",
  "AI is thinking about your project...",
  "Mixing hashtags with personality...",
  "Almost ready - polishing the text...",
  "Your tweet is taking shape...",
  "Great tweets take a moment...",
  "Optimizing for 280 characters...",
  "Adding some crypto flair...",
];

// Guaranteed local fallback tweets - used if the server ever returns an error.
const LEARN_LINKS = [
  "https://x.com/HashCoinFarm/status/2122265133569208776",
  "https://x.com/HashCoinFarm/status/2072581686655610985",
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
function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function pickFallback(address) {
  const addr = address || "0xYOUR_WALLET_ADDRESS";
  const tags = shuffle(HASHTAG_POOL).slice(0, 2 + Math.floor(Math.random() * 3)).join(" ");
  return [
    pick(OPENERS),
    pick(CTAS),
    `Learn more: ${pick(LEARN_LINKS)}`,
    "Faucet: https://faucet.lookhook.info/",
    `Wallet: ${addr}`,
    `@HashCoinFarm ${tags}`,
  ].join("\n");
}

// ===== Tweet cooldown + cache (localStorage) =====
const TWEET_COOLDOWN_MS = 4 * 60 * 60 * 1000; // 4 hours

function tweetStorageKey(address, kind) {
  return `hashfaucet:tweet:${kind}:${(address || "anon").toLowerCase()}`;
}

function readTweetCache(address) {
  try {
    const raw = localStorage.getItem(tweetStorageKey(address, "cache"));
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeTweetCache(address, tweet) {
  try {
    localStorage.setItem(
      tweetStorageKey(address, "cache"),
      JSON.stringify({ tweet, ts: Date.now() })
    );
  } catch {}
}

function readTweetCooldown(address) {
  try {
    const raw = localStorage.getItem(tweetStorageKey(address, "cooldown"));
    return raw ? Number(raw) : 0;
  } catch {
    return 0;
  }
}

function writeTweetCooldown(address) {
  try {
    localStorage.setItem(tweetStorageKey(address, "cooldown"), String(Date.now()));
  } catch {}
}

function formatCooldown(msLeft) {
  const total = Math.max(0, Math.ceil(msLeft / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

const wallets = [
  createWallet("io.metamask"),
  createWallet("io.rabby"),
  createWallet("com.coinbase.wallet"),
  createWallet("me.rainbow"),
  createWallet("com.trustwallet.app"),
  createWallet("app.phantom"),
];

function getWindowProvider() {
  if (window.ethereum) return window.ethereum;
  return null;
}

export default function Faucet({ client: clientProp }) {
  const account = useActiveAccount();
  const [status, setStatus] = useState(null); // { hasAccess, expiryTs, claimableAtTs }
  const [balance, setBalance] = useState(null);
  const [reward, setReward] = useState(null);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const [loading, setLoading] = useState(false);
  const [tweetLoading, setTweetLoading] = useState(false);
  const [generatedTweet, setGeneratedTweet] = useState("");
  const [tweetError, setTweetError] = useState("");
  const [tweetModalOpen, setTweetModalOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [tweetTip, setTweetTip] = useState(TWEET_TIPS[0]);
  const [tweetElapsed, setTweetElapsed] = useState(0);
  const [cooldownLeft, setCooldownLeft] = useState(0);
  const [contractCopied, setContractCopied] = useState(false);

  const [tweetUrl, setTweetUrl] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [thankYou, setThankYou] = useState("");
  const [verifiedTweet, setVerifiedTweet] = useState(null); // {id, author, url}

  const tweetTipIndex = useRef(0);
  const toast = useToast();

  const walletAddress = account?.address;

  const timeLeft = status?.hasAccess ? Math.max(0, (status?.expiryTs || 0) - now) : 0;
  const timeUntilClaim = status ? Math.max(0, (status?.claimableAtTs || 0) - now) : 0;
  const accessActive = Boolean(status?.hasAccess && timeLeft > 0);
  const canClaimNow = Boolean(accessActive && timeUntilClaim === 0);

  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!walletAddress) return;
    const tick = () => {
      const last = readTweetCooldown(walletAddress);
      const left = last ? Math.max(0, last + TWEET_COOLDOWN_MS - Date.now()) : 0;
      setCooldownLeft(left);
    };
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [walletAddress]);

  const hasCachedTweet = Boolean(walletAddress) && Boolean(readTweetCache(walletAddress));

  function restoreCachedTweet() {
    if (!walletAddress) return false;
    const cached = readTweetCache(walletAddress);
    if (cached && cached.tweet) {
      setGeneratedTweet(cached.tweet);
      setTweetError("");
      setCopied(false);
      setTweetModalOpen(true);
      return true;
    }
    return false;
  }

  const apiBase = VERIFIER_SERVER ? VERIFIER_SERVER.replace(/\/+$/, "") : "";

  async function getSigner() {
    const provider = getWindowProvider();
    if (!provider) throw new Error("No wallet found in browser. Install Rabby/MetaMask.");
    const browser = new ethers.BrowserProvider(provider);
    return await browser.getSigner();
  }

  const refreshStatus = useCallback(async () => {
    if (!walletAddress) {
      setStatus(null);
      setBalance(null);
      setReward(null);
      return;
    }
    try {
      const provider = new ethers.JsonRpcProvider("https://mainnet.base.org");
      const mcIface = new ethers.Interface(MULTICALL3_ABI);
      const faucetIface = new ethers.Interface(CONTRACT_ABI);

      const calls = [
        { target: CONTRACT_ADDRESS, callData: faucetIface.encodeFunctionData("getAccessStatus", [walletAddress]) },
        { target: CONTRACT_ADDRESS, callData: faucetIface.encodeFunctionData("getTimeUntilNextClaim", [walletAddress]) },
        { target: CONTRACT_ADDRESS, callData: faucetIface.encodeFunctionData("getFaucetBalance", []) },
        { target: CONTRACT_ADDRESS, callData: faucetIface.encodeFunctionData("rewardAmount", []) },
      ];
      const data = mcIface.encodeFunctionData("tryAggregate", [true, calls]);
      const hex = await provider.call({ to: MULTICALL3_ADDRESS, data });
      const [results] = mcIface.decodeFunctionResult("tryAggregate", hex);

      const [hasAccess, expiry] = faucetIface.decodeFunctionResult("getAccessStatus", results[0].returnData);
      const tUntil = faucetIface.decodeFunctionResult("getTimeUntilNextClaim", results[1].returnData)[0];
      const bal = faucetIface.decodeFunctionResult("getFaucetBalance", results[2].returnData)[0];
      const rew = faucetIface.decodeFunctionResult("rewardAmount", results[3].returnData)[0];

      const nowS = Math.floor(Date.now() / 1000);
      setStatus({
        hasAccess: Boolean(hasAccess),
        expiryTs: Number(expiry),
        claimableAtTs: nowS + Number(tUntil),
      });
      setBalance(Math.round((Number(bal) / 1e18) * 100) / 100);
      setReward(Math.round((Number(rew) / 1e18) * 100) / 100);
      setNow(nowS);
    } catch (e) {
      console.error("refreshStatus", e);
    }
  }, [walletAddress]);

  useEffect(() => {
    refreshStatus();
  }, [refreshStatus, walletAddress]);

  useEffect(() => {
    if (!tweetLoading) return;
    const interval = setInterval(() => {
      tweetTipIndex.current = (tweetTipIndex.current + 1) % TWEET_TIPS.length;
      setTweetTip(TWEET_TIPS[tweetTipIndex.current]);
    }, 2500);
    return () => clearInterval(interval);
  }, [tweetLoading]);

  useEffect(() => {
    if (!tweetLoading) { setTweetElapsed(0); return; }
    const interval = setInterval(() => setTweetElapsed((e) => e + 1), 1000);
    return () => clearInterval(interval);
  }, [tweetLoading]);

  function formatTime(seconds) {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    return `${h}h ${m}m ${s}s`;
  }

  function formatAmount(n) {
    if (n == null || !Number.isFinite(n)) return "-";
    return n.toFixed(2) + " HASH";
  }

  function parseReward(r) {
    if (r == null) return "";
    return formatAmount(r);
  }

  async function claimAccess() {
    if (!walletAddress) return;
    if (!tweetUrl.trim()) {
      toast("Paste your tweet link first", "error");
      return;
    }
    setVerifying(true);
    try {
      const signer = await getSigner();
      const base = VERIFIER_SERVER.replace(/\/+$/, "");
      const verifyUrl = base ? base + "/verify" : "/api/verify";
      const res = await fetch(verifyUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userAddress: walletAddress,
          tweetUrl: tweetUrl.trim(),
          nonce: 0,
          verifyingContract: CONTRACT_ADDRESS,
          chainId: CHAIN_ID,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast(data.error || "Tweet verification failed", "error");
        return;
      }

      const contract = new ethers.Contract(CONTRACT_ADDRESS, CONTRACT_ABI, signer);
      const tx = await contract.claimAccess(data.attestation, data.signature);
      await tx.wait();

      const nowS = Math.floor(Date.now() / 1000);
      setStatus({
        hasAccess: true,
        expiryTs: nowS + 7 * 24 * 3600,
        claimableAtTs: nowS,
      });
      setNow(nowS);
      setThankYou(data.thankYou || "Thank you! The team appreciates you. Handshake received.");
      setVerifiedTweet(data.tweet || null);

      toast("Access granted! 7 days active.", "success");
    } catch (e) {
      toast(e.reason || e.message || "Something went wrong", "error");
    } finally {
      setVerifying(false);
    }
  }

  async function claimTokens() {
    if (!walletAddress) return;
    setLoading(true);
    try {
      const signer = await getSigner();
      const contract = new ethers.Contract(CONTRACT_ADDRESS, CONTRACT_ABI, signer);
      const tx = await contract.claim();
      await tx.wait();

      const nowS = Math.floor(Date.now() / 1000);
      setStatus((s) =>
        s
          ? { ...s, claimableAtTs: nowS + 24 * 3600 }
          : { hasAccess: true, expiryTs: nowS + 7 * 24 * 3600, claimableAtTs: nowS + 24 * 3600 }
      );
      setBalance((b) => (b == null ? b : Math.max(0, Math.round((b - (reward ?? 0)) * 100) / 100)));
      setNow(nowS);

      toast("Tokens claimed!", "success");
    } catch (e) {
      toast(e.reason || e.message || "Something went wrong", "error");
    } finally {
      setLoading(false);
    }
  }

  async function generateTweet() {
    if (tweetLoading) return;
    if (!walletAddress) { toast("Connect your wallet first", "error"); return; }
    if (cooldownLeft > 0) {
      toast("You can generate again in " + formatCooldown(cooldownLeft), "info");
      return;
    }

    setTweetLoading(true);
    setTweetError("");
    setCopied(false);
    setTweetElapsed(0);
    setTweetModalOpen(true);

    let returnedTweet = "";
    try {
      const base = VERIFIER_SERVER.replace(/\/+$/, "");
      const tweetUrlApi = base ? base + "/tweet" : "/api/tweet";
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 20000);
      let res;
      try {
        res = await fetch(tweetUrlApi, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({ userAddress: walletAddress }),
        });
      } finally {
        clearTimeout(timeout);
      }
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.tweet) {
        returnedTweet = String(data.tweet).trim();
      } else {
        setTweetError(data.error || "The server could not generate a tweet.");
      }
    } catch (e) {
      if (e.name === "AbortError") setTweetError("Timed out - the server took too long.");
      else setTweetError(e.message || "Could not reach the server.");
    }

    if (!returnedTweet) {
      setTweetError((prev) => (prev ? prev + " Using a fallback tweet instead." : "Using a fallback tweet."));
      returnedTweet = pickFallback(walletAddress);
    }
    returnedTweet = returnedTweet.replace(/\$HASH\b/gi, "HASH");
    writeTweetCache(walletAddress, returnedTweet);
    writeTweetCooldown(walletAddress);
    setCooldownLeft(TWEET_COOLDOWN_MS);
    setGeneratedTweet(returnedTweet);
    setTweetLoading(false);
  }

  function handleGenerateClick() {
    if (!walletAddress) { toast("Connect your wallet first", "error"); return; }
    if (cooldownLeft > 0) {
      if (restoreCachedTweet()) {
        toast("Your saved tweet is shown. New one in " + formatCooldown(cooldownLeft), "info");
      } else {
        toast("You can generate again in " + formatCooldown(cooldownLeft), "info");
      }
      return;
    }
    generateTweet();
  }

  async function copyTweet() {
    if (!generatedTweet) return;
    try {
      await navigator.clipboard.writeText(generatedTweet);
      setCopied(true);
      toast("Tweet copied to clipboard!", "success");
      setTimeout(() => setCopied(false), 2000);
    } catch (e) {
      toast(generatedTweet.replace(/\s+/g, " ").slice(0, 90) + "...", "info");
    }
  }

  function closeTweetModal() {
    if (tweetLoading) return;
    setTweetModalOpen(false);
    setGeneratedTweet("");
    setTweetError("");
  }

  async function copyContract() {
    try {
      await navigator.clipboard.writeText(CONTRACT_ADDRESS);
      setContractCopied(true);
      toast("Contract address copied!", "success");
      setTimeout(() => setContractCopied(false), 2000);
    } catch (e) {
      toast(CONTRACT_ADDRESS, "info");
    }
  }

  function publishTweet() {
    if (!generatedTweet) return;
    window.open(
      "https://twitter.com/intent/tweet?text=" + encodeURIComponent(generatedTweet),
      "_blank",
      "noopener,noreferrer"
    );
  }

    async function shareAgain() {
    const base = VERIFIER_SERVER.replace(/\/+$/, "");
    const tweetUrlApi = base ? base + "/tweet" : "/api/tweet";
    let text = "";
    try {
      const res = await fetch(tweetUrlApi, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "claim", userAddress: walletAddress }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.tweet) text = String(data.tweet).trim();
    } catch (e) {
      // fallback below
    }
    if (!text) {
      const tags = shuffle(HASHTAG_POOL).slice(0, 2 + Math.floor(Math.random() * 3)).join(" ");
      text = [
        pick(["Just claimed HASH from the faucet ✅", "I got my HASH from Mining Hash faucet ✅"]),
        "Grab your #hashcoin from Mining Hash on Base.",
        `Learn more: ${pick(LEARN_LINKS)}`,
        "Faucet: https://faucet.lookhook.info/",
        `@HashCoinFarm ${tags}`,
      ].join("\n");
    }
    window.open("https://twitter.com/intent/tweet?text=" + encodeURIComponent(text), "_blank", "noopener,noreferrer");
  }

  return (
    <div className="page">
      {tweetModalOpen && (
        <div className="tweet-overlay" onClick={closeTweetModal}>
          <div className="tweet-overlay-card" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <button className="tweet-modal-close" onClick={closeTweetModal} disabled={tweetLoading} title="Close">x</button>
            {tweetLoading ? (
              <div className="tweet-overlay-body">
                <div className="tweet-overlay-bar"><div className="tweet-overlay-bar-fill" /></div>
                <div className="tweet-overlay-icon">
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M22 4s-.7 2.1-2 3.4c1.6 10-9.4 17.3-18 11.6 2.2.1 4.4-.6 6-2C3 15.5.5 9.6 3 5c2.2 2.6 5.6 4.1 9 4-.9-4.2 4-6.6 7-3.8 1.1 0 3-1.2 3-1.2z" />
                  </svg>
                </div>
                <div className="tweet-overlay-label">Generating Tweet</div>
                <div className="tweet-overlay-sub">AI is crafting your message</div>
                <div className="tweet-overlay-tip">{tweetTip}</div>
                <div className="tweet-overlay-timer">{tweetElapsed}s elapsed</div>
              </div>
            ) : (
              <div className="tweet-overlay-body">
                <div className="tweet-overlay-bar"><div className="tweet-overlay-bar-fill done" /></div>
                <div className="tweet-modal-head">
                  <span className="tweet-modal-title">Your tweet</span>
                  <span className={generatedTweet && generatedTweet.length > 280 ? "char-count over" : "char-count"}>
                    {generatedTweet ? generatedTweet.length + "/280" : ""}
                  </span>
                </div>
                {tweetError && (
                  <div className="tweet-modal-note"><span className="tweet-modal-note-dot" />{tweetError}</div>
                )}
                <div className="tweet-preview-text">{generatedTweet}</div>
                <div className="tweet-preview-actions">
                  <button className={`btn secondary${copied ? " copied" : ""}`} onClick={copyTweet}>{copied ? "Copied!" : "Copy tweet"}</button>
                  <button className="btn primary" onClick={publishTweet}>Publish on X</button>
                </div>
                <button className="regenerate" onClick={generateTweet} disabled={tweetLoading}>Regenerate</button>
              </div>
            )}
          </div>
        </div>
      )}

      <div className="container">
        <div className="card">
          <header>
            <div className="logo"><img src="/logo.webp" alt="Mining Hash" /></div>
            <h1>Hash Faucet</h1>
            <p>+ 7 days of Claim for each tweet</p>
          </header>

          <div className="connect">
            <ConnectButton
              client={clientProp}
              chain={defineChain(CHAIN_ID)}
              wallets={wallets}
              connectModal={{ size: "compact", title: "Connect Wallet", showAllWallets: true, walletConnect: { projectId: walletConnectProjectId } }}
            />
          </div>

          <div className="info-card">
            <div className="row">
              <span>Status</span>
              <b className={accessActive ? "status-on" : "status-off"}>
                {accessActive ? "Active" : "Inactive"}
                {accessActive && timeLeft > 0 && <span className="timer">{formatTime(timeLeft)}</span>}
              </b>
            </div>
            <Row label="Faucet balance" value={formatAmount(balance)} />
            <div className="row contract-row">
              <span>Contract</span>
              <div className="contract-copy">
                <code className="contract-address">{CONTRACT_ADDRESS.slice(0, 8)}...{CONTRACT_ADDRESS.slice(-6)}</code>
                <button className={`contract-btn${contractCopied ? " copied" : ""}`} onClick={copyContract} title="Copy contract address">
                  {contractCopied ? "Copied" : "Copy"}
                </button>
              </div>
            </div>
          </div>

          {!accessActive && (
            <div className="steps">
              <h3>Get 7 days of faucet access</h3>
              <ol>
                <li>Connect your wallet.</li>
                <li>
                  Generate a tweet with your <strong>wallet address (required)</strong>, <strong>@HashCoinFarm</strong> and <strong>#hashcoin</strong>{" "}
                  <a className="link-inline" onClick={handleGenerateClick} href="#">generate</a>
                </li>
                <li>Publish it on X, then paste the tweet link below and verify.</li>
              </ol>
              <p className="hint">
                1 wallet = 1 tweet. Your wallet address must be in the tweet (required). Eligible once - <strong>7 days</strong> of access, claim up to <strong>{reward != null ? formatAmount(reward) : "HASH"}</strong> daily.
              </p>
            </div>
          )}

          <div className="tweet-section">
            <div className="tweet-section-head">
              <h3>Tweet about the project</h3>
              <span className="tweet-tags">@HashCoinFarm #hashcoin</span>
            </div>
            {!walletAddress ? (
              <button className="btn primary" disabled>Connect wallet to generate</button>
            ) : cooldownLeft > 0 && !hasCachedTweet ? (
              <button className="btn primary" disabled>Next tweet in {formatCooldown(cooldownLeft)}</button>
            ) : (
              <button className="btn primary" onClick={handleGenerateClick} disabled={tweetLoading}>Generate a tweet</button>
            )}
            <p className="tweet-limit-note">
              {walletAddress && cooldownLeft > 0 && hasCachedTweet
                ? "Your last tweet is saved. New one in " + formatCooldown(cooldownLeft) + "."
                : walletAddress
                ? "One free generation every 4 hours. Your wallet address is included for verification."
                : "Connect your wallet to generate."}
            </p>
          </div>

          {walletAddress && !accessActive && (
            <div className="tweet-section verify-section">
              <div className="tweet-section-head">
                <h3>Verify your tweet</h3>
                <span className="tweet-tags">paste link</span>
              </div>
              <input
                className="tweet-link-input"
                type="url"
                placeholder="https://x.com/yourname/status/..."
                value={tweetUrl}
                onChange={(e) => setTweetUrl(e.target.value)}
                spellCheck={false}
                autoComplete="off"
              />
              <p className="tweet-limit-note">
                Tweet must be public and must include your wallet address (required) + @HashCoinFarm + #hashcoin.
              </p>
              <div className="actions" style={{ marginTop: 12 }}>
                <button className="btn primary" onClick={claimAccess} disabled={verifying || !tweetUrl.trim()}>
                  {verifying ? "Verifying..." : "Verify tweet - Get 7 days"}
                </button>
              </div>
            </div>
          )}

          {thankYou && (
            <div className="thankyou-card">
              <div className="thankyou-hand">🤝</div>
              <div className="thankyou-title">You're in!</div>
              <div className="thankyou-text">{thankYou}</div>
              {verifiedTweet && (
                <div className="thankyou-meta">Verified @{verifiedTweet.author} · tweet #{verifiedTweet.id}</div>
              )}
              <button className="btn secondary" onClick={shareAgain}>Share again (optional)</button>
            </div>
          )}

          {walletAddress && accessActive && (
            <div className="actions">
              <button className="btn primary" onClick={claimTokens} disabled={loading || !canClaimNow}>
                {loading ? "Processing..." : canClaimNow ? `Claim ${parseReward(reward)}` : `Claim ${parseReward(reward)} in ${formatTime(timeUntilClaim)}`}
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="container">
        <EcoGrid />
      </div>

      <footer>
        <div className="footer-inner">
          <span>Mining Hash - engaging with rewards.</span>
        </div>
      </footer>
    </div>
  );
}

function Row({ label, value }) {
  return (
    <div className="row">
      <span>{label}</span>
      <b>{value}</b>
    </div>
  );
}
