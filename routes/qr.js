const { 
    EliteProTechId,
    removeFile
} = require('../ids');
const QRCode = require('qrcode');
const express = require('express');
const path = require('path');
const fs = require('fs');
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
    const dir = path.join(sessionDir, id);
    let responseSent = false;
    let sessionCleanedUp = false;
    let stopped = false;
    let sessionDelivered = false;
    let sock = null;
    let saveCredsRef = null;
    let qrGenerated = false;
    let socketRetries = 0;
    let restartRetries = 0;
    const MAX_OTHER_RETRIES = 3;
    const MAX_RESTART_RETRIES = 5;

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

    async function sendQRPage(qr) {
        if (responseSent) return;
        try {
            const qrImage = await QRCode.toDataURL(qr);
            if (!responseSent && !res.headersSent) {
                responseSent = true;
                res.send(`
                            <!DOCTYPE html>
                            <html>
                            <head>
                                <title>EliteProTech-MD | QR CODE</title>
                                <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
                                <style>
                                    body {
                                        display: flex;
                                        justify-content: center;
                                        align-items: center;
                                        min-height: 100vh;
                                        margin: 0;
                                        background-color: #000;
                                        font-family: Arial, sans-serif;
                                        color: #fff;
                                        text-align: center;
                                        padding: 20px;
                                        box-sizing: border-box;
                                    }
                                    .container {
                                        width: 100%;
                                        max-width: 600px;
                                    }
                                    .qr-container {
                                        position: relative;
                                        margin: 20px auto;
                                        width: 300px;
                                        height: 300px;
                                        display: flex;
                                        justify-content: center;
                                        align-items: center;
                                    }
                                    .qr-code {
                                        width: 300px;
                                        height: 300px;
                                        padding: 10px;
                                        background: white;
                                        border-radius: 20px;
                                        box-shadow: 0 0 0 10px rgba(255,255,255,0.1),
                                                    0 0 0 20px rgba(255,255,255,0.05),
                                                    0 0 30px rgba(255,255,255,0.2);
                                    }
                                    .qr-code img {
                                        width: 100%;
                                        height: 100%;
                                    }
                                    h1 {
                                        color: #fff;
                                        margin: 0 0 15px 0;
                                        font-size: 28px;
                                        font-weight: 800;
                                        text-shadow: 0 0 10px rgba(255,255,255,0.3);
                                    }
                                    p {
                                        color: #ccc;
                                        margin: 20px 0;
                                        font-size: 16px;
                                    }
                                    .back-btn {
                                        display: inline-block;
                                        padding: 12px 25px;
                                        margin-top: 15px;
                                        background: linear-gradient(135deg, #6e48aa 0%, #9d50bb 100%);
                                        color: white;
                                        text-decoration: none;
                                        border-radius: 30px;
                                        font-weight: bold;
                                        border: none;
                                        cursor: pointer;
                                        transition: all 0.3s ease;
                                        box-shadow: 0 4px 15px rgba(0,0,0,0.2);
                                    }
                                    .back-btn:hover {
                                        transform: translateY(-2px);
                                        box-shadow: 0 6px 20px rgba(0,0,0,0.3);
                                    }
                                    .pulse {
                                        animation: pulse 2s infinite;
                                    }
                                    @keyframes pulse {
                                        0% {
                                            box-shadow: 0 0 0 0 rgba(255,255,255,0.4);
                                        }
                                        70% {
                                            box-shadow: 0 0 0 15px rgba(255,255,255,0);
                                        }
                                        100% {
                                            box-shadow: 0 0 0 0 rgba(255,255,255,0);
                                        }
                                    }
                                    @media (max-width: 480px) {
                                        .qr-container {
                                            width: 260px;
                                            height: 260px;
                                        }
                                        .qr-code {
                                            width: 220px;
                                            height: 220px;
                                        }
                                        h1 {
                                            font-size: 24px;
                                        }
                                    }
                                </style>
                            </head>
                            <body>
                                <div class="container">
                                    <h1>EliteProTech QR CODE</h1>
                                    <div class="qr-container">
                                        <div class="qr-code pulse">
                                            <img src="${qrImage}" alt="QR Code"/>
                                        </div>
                                    </div>
                                    <p>Scan this QR code with your phone to connect</p>
                                    <a href="./" class="back-btn">Back</a>
                                </div>
                                <script>
                                    document.querySelector('.back-btn').addEventListener('mousedown', function(e) {
                                        this.style.transform = 'translateY(1px)';
                                        this.style.boxShadow = '0 2px 10px rgba(0,0,0,0.2)';
                                    });
                                    document.querySelector('.back-btn').addEventListener('mouseup', function(e) {
                                        this.style.transform = 'translateY(-2px)';
                                        this.style.boxShadow = '0 6px 20px rgba(0,0,0,0.3)';
                                    });
                                </script>
                            </body>
                            </html>
                        `);
            }
        } catch (qrError) {
            console.error("QR generation error:", qrError);
            safeSend(500, { code: "Failed to generate QR code" });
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
            const maxAttempts = 10;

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

            const sessionJson = JSON.parse(sessionData.toString());
            const oneLineJson = JSON.stringify(sessionJson);
            const base64Session = Buffer.from(oneLineJson).toString('base64');

            await sendMessageWithDefaults(currentSock, ownJid, {
                text: 'GAAJU-MD:' + base64Session
            });

            await sendMessageWithDefaults(currentSock, ownJid, {
                text: '✅ SESSION ID OBTAINED SUCCESSFULLY!'
            });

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
            Browsers,
            delay
        } = lib;

        const { state, saveCreds } = await useMultiFileAuthState(dir);
        const version = await resolveWaVersion(lib);
        console.log(`WhatsApp Web revision: ${version.join('.')}`);

        const registered = Boolean(state.creds?.registered);
        const browser = registered ? Browsers.android('13') : Browsers.windows('Chrome');
        console.log(`Browser identity: ${browser.join(' / ')} ${registered ? '(registered)' : '(pairing)'}`);

        const currentSock = EliteProTechConnect({
            auth: state,
            version,
            printQRInTerminal: false,
            logger: pino({ level: "silent" }),
            browser,
            markOnlineOnConnect: false,
            defaultQueryTimeoutMs: 30000,
            connectTimeoutMs: 30000,
            keepAliveIntervalMs: 30000,
            retryRequestDelayMs: 250,
            maxRetries: 5
        });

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
            const { connection, lastDisconnect, qr } = s;

            if (qr && !qrGenerated) {
                qrGenerated = true;
                await sendQRPage(qr);
            }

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
                    safeSend(500, { code: "QR Service is Currently Unavailable" });
                    await cleanUpSession();
                }
            };

            if (statusCode === 515 || statusCode === 503) {
                if (restartRetries >= MAX_RESTART_RETRIES) {
                    stopped = true;
                    safeSend(503, { code: "Connection failed. Please refresh." });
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
            safeSend(503, { code: "Connection failed. Please refresh." });
            await cleanUpSession();
        });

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
