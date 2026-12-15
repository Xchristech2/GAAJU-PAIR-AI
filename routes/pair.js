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

router.get('/', async (req, res) => {
    const id = EliteProTechId();
    let num = req.query.number;
    let responseSent = false;
    let sessionCleanedUp = false;
    let stopReconnect = false;
    
    async function cleanUpSession() {
        if (!sessionCleanedUp) {
            try {
                await removeFile(path.join(sessionDir, id));
            } catch (cleanupError) {
                console.error("Cleanup error:", cleanupError);
            }
            sessionCleanedUp = true;
        }
    }
    
    async function EliteProTech_PAIR_CODE() {
        const {
            default: EliteProTechConnect,
            useMultiFileAuthState,
            delay,
            makeCacheableSignalKeyStore,
            Browsers
        } = await getPlogme();
        const { state, saveCreds } = await useMultiFileAuthState(path.join(sessionDir, id));
        try {
            let EliteProTech = EliteProTechConnect({
                auth: {
                    creds: state.creds,
                    keys: makeCacheableSignalKeyStore(state.keys, pino({ level: "fatal" }).child({ level: "fatal" })),
                },
                printQRInTerminal: false,
                logger: pino({ level: "fatal" }).child({ level: "fatal" }),
                browser: Browsers.macOS("Chrome"),
                syncFullHistory: false,
                generateHighQualityLinkPreview: true,
                shouldIgnoreJid: jid => !!jid?.endsWith('@g.us'),
                getMessage: async () => undefined,
                markOnlineOnConnect: true,
                connectTimeoutMs: 60000,
                keepAliveIntervalMs: 30000
            });
            
            if (!EliteProTech.authState.creds.registered) {
                await delay(3000);
                num = num.replace(/[^0-9]/g, '');
                
                const randomCode = generateRandomCode();
                const code = await EliteProTech.requestPairingCode(num, randomCode);
                
                if (!responseSent && !res.headersSent) {
                    res.json({ code: code });
                    responseSent = true;
                }
            }
            
            EliteProTech.ev.on('creds.update', saveCreds);
            EliteProTech.ev.on("connection.update", async (s) => {
                const { connection, lastDisconnect } = s;

                if (connection === "open") {
                    const ownJid = EliteProTech.user?.id || EliteProTech.authState?.creds?.me?.id;
                    if (!ownJid) {
                        console.error("Session delivery error: own WhatsApp JID is unavailable");
                        await cleanUpSession();
                        return;
                    }

                    await saveCreds();
                    await delay(5000);

                    let sessionData = null;
                    let attempts = 0;
                    const maxAttempts = 30;
                    
                    while (attempts < maxAttempts && !sessionData) {
                        try {
                            const credsPath = path.join(sessionDir, id, "creds.json");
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
                    
                    if (!sessionData) {
                        await cleanUpSession();
                        return;
                    }
                    
                    try {
await delay(5000);
let sessionSent = false;
let sendAttempts = 0;
const maxSendAttempts = 5;
let Sess = null;

while (sendAttempts < maxSendAttempts && !sessionSent) {
    try {
const sessionJson = JSON.parse(sessionData.toString());
const formatted = JSON.stringify(sessionJson);

const base64Session = Buffer.from(formatted).toString('base64');

Sess = await EliteProTech.sendMessage(ownJid, {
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
                        if (!sessionSent) {
                            await cleanUpSession();
                            return;
                        }
                        
                        await delay(3000);
                        
                        let EliteProTech_TEXT = `✅ *SESSION ID OBTAINED SUCCESSFULLY!*`;
                        
                        try {
                            const EliteProTechMess = {
                                image: { url: 'https://i.ibb.co/DHsMrMXq/img-3wf5guig.jpg' },
                                caption: EliteProTech_TEXT,
                                contextInfo: {
                                    mentionedJid: [ownJid],
                                    forwardingScore: 5,
                                    isForwarded: true,
                                    forwardedNewsletterMessageInfo: {
                                        newsletterJid: '120363406588763460@newsletter',
                                        newsletterName: "Xᴄʜʀɪsᴛᴇᴄʜ2™",
                                        serverMessageId: 143
                                    }
                                }
                            };
                            await EliteProTech.sendMessage(ownJid, EliteProTechMess, { quoted: Sess });
                        } catch (messageError) {
                            console.error("Message send error:", messageError);
                        }

                        try {
                            await EliteProTech.newsletterFollow("120363406588763460@newsletter");
                        } catch (error) {
                            console.error("Newsletter follow error:", error);
                        }
                        
                        await delay(2000);
                        await EliteProTech.ws.close();
                    } catch (sessionError) {
                        console.error("Session processing error:", sessionError);
                    } finally {
                        await cleanUpSession();
                    }
                    
                } else if (!stopReconnect && connection === "close" && lastDisconnect && lastDisconnect.error && lastDisconnect.error.output.statusCode != 401) {
                    console.log("Reconnecting...");
                    await delay(5000);
                    EliteProTech_PAIR_CODE();
                }
            });
            
        } catch (err) {
            console.error("Main error:", err);
            const isRateLimited = err?.data === 429 || err?.message === "rate-overlimit" || err?.output?.payload?.message === "rate-overlimit";
            if (isRateLimited) {
                stopReconnect = true;
                if (!responseSent && !res.headersSent) {
                    res.status(429).json({
                        code: "RATE_LIMITED",
                        message: "WhatsApp temporarily rate-limited pairing for this number. Wait before trying again."
                    });
                    responseSent = true;
                }
                await cleanUpSession();
                return;
            }
            if (!responseSent && !res.headersSent) {
                res.status(500).json({ code: "Service is Currently Unavailable" });
                responseSent = true;
            }
            await cleanUpSession();
        }
    }
    
    try {
        await EliteProTech_PAIR_CODE();
    } catch (finalError) {
        console.error("Final error:", finalError);
        await cleanUpSession();
        if (!responseSent && !res.headersSent) {
            res.status(500).json({ code: "Service Error" });
        }
    }
});

module.exports = router;
