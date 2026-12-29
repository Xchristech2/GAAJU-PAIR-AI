const {
    EliteProTechId,
    removeFile,
    generateRandomCode
} = require('../ids');
const express = require('express');
const fs = require('fs');
const path = require('path');
let router = express.Router();
const pino = require("pino");
const getPlogme = require('../plogme');

const sessionDir = path.join(__dirname, "session");

const FALLBACK_WA_VERSION = [2, 3000, 1049983640];
let cachedWaVersion = null;

async function resolveWaVersion(lib) {
    if (cachedWaVersion) return cachedWaVersion;
    try {
        if (typeof lib?.fetchLatestWaWebVersion === 'function') {
            const result = await lib.fetchLatestWaWebVersion();
            const version = result?.version;
            if (Array.isArray(version) && version.length === 3) {
                cachedWaVersion = version.map(Number);
                return cachedWaVersion;
            }
        }
    } catch (err) {
        console.warn(`WhatsApp Web revision lookup failed (${err?.message || err})`);
    }
    const builtIn = lib?.DEFAULT_CONNECTION_CONFIG?.version;
    return Array.isArray(builtIn) && builtIn.length === 3 ? builtIn : FALLBACK_WA_VERSION;
}

function withDefaultMed(message, options) {
    const isMedia = Boolean(message && typeof message === 'object' && (message.image || message.video));
    if (!isMedia) return options;
    if (options && options.med === false) return options;
    const next = { ...(options || {}), med: true };
    if (!next.id) next.id = 'default';
    return next;
}

async function sendMessageWithDefaults(sock, jid, message, options) {
    return sock.sendMessage(jid, message, withDefaultMed(message, options));
}

function describePairSuccess(stanza) {
    const pairSuccess = (stanza?.content || []).find(node => node?.tag === 'pair-success');
    if (!pairSuccess) return 'pair-success node missing';
    const child = tag => (pairSuccess.content || []).find(node => node?.tag === tag);
    const platform = child('platform')?.attrs?.name;
    const biz = child('biz');
    const metadata = child('encryption-metadata');
    return [
        `platform=${platform || 'unknown'}`,
        `business=${biz ? 'yes' : 'no'}`,
        `encryption-metadata=${metadata ? (metadata.attrs?.algorithm || 'present') : 'no'}`,
    ].join(' ');
}

router.get('/', async (req, res) => {
    const id = EliteProTechId();
    let num = req.query.number;
    let responseSent = false;
    let sessionCleanedUp = false;
    let stopped = false;
    let sessionDelivered = false;
    let sock = null;
    let saveCredsRef = null;
    let codeRequested = false;
    let socketRetries = 0;
    let restartRetries = 0;
    const MAX_OTHER_RETRIES = 3;
    const MAX_RESTART_RETRIES = 5;
    const dir = path.join(sessionDir, id);

    async function cleanUpSession() {
        if (!sessionCleanedUp) {
            try {
                await removeFile(dir);
            } catch (cleanupError) {
                console.error("Cleanup error:", cleanupError);
            }
            sessionCleanedUp = true;
        }
    }

    function safeSend(status, body) {
        if (!responseSent && !res.headersSent) {
            responseSent = true;
            res.status(status).json(body);
        }
    }

    async function requestPairingCodeOnce(currentSock) {
        if (stopped || sessionDelivered || codeRequested) return;
        if (!currentSock || currentSock.authState?.creds?.registered) return;
        codeRequested = true;

        const { delay } = await getPlogme();
        try {
            await delay(3000);
            if (stopped || sessionDelivered || currentSock !== sock) return;
            num = String(num || '').replace(/[^0-9]/g, '');

            const randomCode = generateRandomCode();
            const code = await currentSock.requestPairingCode(num, randomCode);

            if (!responseSent && !res.headersSent) {
                responseSent = true;
                res.json({ code: code });
            }
        } catch (err) {
            console.error("Pair code error:", err);
            const isRateLimited = err?.data === 429 || err?.message === "rate-overlimit" || err?.output?.payload?.message === "rate-overlimit";
            stopped = true;
            try { currentSock?.ws?.close(); } catch { /* socket already gone */ }
            if (isRateLimited) {
                safeSend(429, {
                    code: "RATE_LIMITED",
                    message: "WhatsApp temporarily rate-limited pairing for this number. Wait before trying again."
                });
            } else {
                safeSend(500, { code: "Service is Currently Unavailable" });
            }
            await cleanUpSession();
        }
    }

    async function deliverSession(currentSock) {
        if (sessionDelivered || stopped) return;
        sessionDelivered = true;
        const { delay, jidNormalizedUser } = await getPlogme();

        try {
            const rawOwnJid = currentSock.user?.id || currentSock.authState?.creds?.me?.id;
            const ownJid = rawOwnJid && jidNormalizedUser(rawOwnJid);
            if (!ownJid) {
                console.error("Session delivery error: own WhatsApp JID is unavailable");
                return;
            }

            if (saveCredsRef) await saveCredsRef();
            await delay(5000);

            let sessionData = null;
            let attempts = 0;
            const maxAttempts = 30;

            while (attempts < maxAttempts && !sessionData) {
                try {
                    const credsPath = path.join(dir, "creds.json");
                    if (fs.existsSync(credsPath)) {
                        const data = fs.readFileSync(credsPath);
                        if (data && data.length > 100) {
                            sessionData = data;
                            break;
                        }
                    }
                    await delay(2000);
                    attempts++;
                } catch (readError) {
                    console.error("Read error:", readError);
                    await delay(2000);
                    attempts++;
                }
            }

            if (!sessionData) return;

            await delay(5000);
            let sessionSent = false;
            let sendAttempts = 0;
            const maxSendAttempts = 5;

            while (sendAttempts < maxSendAttempts && !sessionSent) {
                try {
                    const sessionJson = JSON.parse(sessionData.toString());
                    const formatted = JSON.stringify(sessionJson);
                    const base64Session = Buffer.from(formatted).toString('base64');

                    await sendMessageWithDefaults(currentSock, ownJid, {
                        text: 'GAAJU-MD:' + base64Session
                    });
                    sessionSent = true;
                } catch (sendError) {
                    console.error("Send error:", sendError);
                    sendAttempts++;
                    if (sendAttempts < maxSendAttempts) {
                        await delay(3000);
                    }
                }
            }

            if (!sessionSent) return;

            await delay(3000);

            try {
                await sendMessageWithDefaults(currentSock, ownJid, {
                    text: '✅ SESSION ID OBTAINED SUCCESSFULLY!'
                });
            } catch (messageError) {
                console.error("Message send error:", messageError);
            }

            try {
                await currentSock.newsletterFollow("120363406588763460@newsletter");
            } catch (error) {
                console.error("Newsletter follow error:", error);
            }

            await delay(2000);
            await currentSock.ws.close();
        } catch (sessionError) {
            console.error("Session processing error:", sessionError);
        } finally {
            stopped = true;
            await cleanUpSession();
        }
    }

    async function openSocket() {
        const lib = await getPlogme();
        const {
            default: EliteProTechConnect,
            useMultiFileAuthState,
            delay,
            makeCacheableSignalKeyStore,
            Browsers
        } = lib;

        const { state, saveCreds } = await useMultiFileAuthState(dir);
        const version = await resolveWaVersion(lib);
        console.log(`WhatsApp Web revision: ${version.join('.')}`);

        const registered = Boolean(state.creds?.registered);
        const browser = registered ? Browsers.android('13') : Browsers.windows('Chrome');
        console.log(`Browser identity: ${browser.join(' / ')} ${registered ? '(registered)' : '(pairing)'}`);

        let currentSock;
        try {
            currentSock = EliteProTechConnect({
                auth: {
                    creds: state.creds,
                    keys: makeCacheableSignalKeyStore(state.keys, pino({ level: "fatal" }).child({ level: "fatal" })),
                },
                version,
                printQRInTerminal: false,
                logger: pino({ level: "fatal" }).child({ level: "fatal" }),
                browser,
                syncFullHistory: false,
                generateHighQualityLinkPreview: true,
                shouldIgnoreJid: jid => !!jid?.endsWith('@g.us'),
                getMessage: async () => undefined,
                markOnlineOnConnect: false,
                defaultQueryTimeoutMs: 30000,
                connectTimeoutMs: 30000,
                keepAliveIntervalMs: 30000,
                retryRequestDelayMs: 250,
                maxRetries: 5
            });
        } catch (err) {
            console.error("Main error:", err);
            const isRateLimited = err?.data === 429 || err?.message === "rate-overlimit" || err?.output?.payload?.message === "rate-overlimit";
            stopped = true;
            if (isRateLimited) {
                safeSend(429, {
                    code: "RATE_LIMITED",
                    message: "WhatsApp temporarily rate-limited pairing for this number. Wait before trying again."
                });
            } else {
                safeSend(500, { code: "Service is Currently Unavailable" });
            }
            await cleanUpSession();
            return null;
        }

        sock = currentSock;
        saveCredsRef = saveCreds;

        try {
            currentSock.ws?.on?.('CB:iq,,pair-success', stanza => {
                try {
                    console.log(`Pair-success details: ${describePairSuccess(stanza)}`);
                } catch (error) {
                    console.warn('Could not inspect pair-success:', error?.message || error);
                }
            });
        } catch { /* diagnostics only */ }

        currentSock.ev.on('creds.update', saveCreds);
        currentSock.ev.on("connection.update", async (s) => {
            if (currentSock !== sock) return;
            const { connection, lastDisconnect } = s;

            if (connection === "open") {
                if (stopped || sessionDelivered) return;
                if (currentSock.authState?.creds?.registered) {
                    await deliverSession(currentSock);
                }
                return;
            }

            if (connection !== "close") return;

            const statusCode = Number(lastDisconnect?.error?.output?.statusCode) || undefined;
            const registeredNow = Boolean(currentSock.authState?.creds?.registered);
            console.log(`Connection closed (status: ${statusCode ?? 'unknown'}, registered: ${registeredNow ? 'true' : 'false'})`);

            if (stopped || sessionDelivered) return;

            if (statusCode === 401) {
                stopped = true;
                safeSend(401, { code: "LOGIN_FAILED", message: "WhatsApp rejected the login. Please pair again." });
                await cleanUpSession();
                return;
            }

            if (statusCode === 516) {
                stopped = true;
                await cleanUpSession();
                safeSend(409, {
                    code: "LINK_REFUSED",
                    message: "WhatsApp refused the link server-side; wait a few hours, link official WhatsApp Web once from that phone, or use a personal non-Business number."
                });
                return;
            }

            const reconnect = async () => {
                try {
                    if (saveCredsRef) await saveCredsRef();
                } catch (error) {
                    console.warn("Creds save error:", error);
                }
                if (stopped || sessionDelivered) return;
                try {
                    await openSocket();
                } catch (err) {
                    console.error("Reconnect failed:", err);
                    stopped = true;
                    safeSend(500, { code: "Service is Currently Unavailable" });
                    await cleanUpSession();
                }
            };

            if (statusCode === 515 || statusCode === 503) {
                if (restartRetries >= MAX_RESTART_RETRIES) {
                    stopped = true;
                    safeSend(503, { code: "Connection failed. Please try again." });
                    return;
                }
                restartRetries += 1;
                console.log("Reconnecting...");
                await delay(3000);
                if (stopped || sessionDelivered) return;
                await reconnect();
                return;
            }

            if (socketRetries < MAX_OTHER_RETRIES) {
                socketRetries += 1;
                console.log("Reconnecting...");
                await delay(3000);
                if (stopped || sessionDelivered) return;
                await reconnect();
                return;
            }

            stopped = true;
            safeSend(503, { code: "Connection failed. Please try again." });
            await cleanUpSession();
        });

        if (!registered) {
            if (!responseSent) codeRequested = false;
            await requestPairingCodeOnce(currentSock);
        }

        return currentSock;
    }

    try {
        await openSocket();
    } catch (finalError) {
        console.error("Final error:", finalError);
        stopped = true;
        await cleanUpSession();
        safeSend(500, { code: "Service Error" });
    }
});

module.exports = router;
