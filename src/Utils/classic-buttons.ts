// @ts-nocheck
/**
 * ╔══════════════════════════════════════════════════════════════════════════╗
 * ║  supunfernando-bail — High-Speed WhatsApp Web Multi-Device API    ║
 * ║  Maintained by Mr. Supun Fernando                                        ║
 * ║  Website  : https://supunofc.site                                        ║
 * ║  YouTube  : https://youtube.com/@darkshadow_zap                          ║
 * ║  WhatsApp : https://whatsapp.com/channel/0029Vb76Ri8JkK7GrUmDbp1x        ║
 * ╚══════════════════════════════════════════════════════════════════════════╝
 */
import crypto from 'node:crypto';
import { generateWAMessageFromContent, prepareWAMessageMedia } from './messages.js';
import { generateMessageIDV2 } from './generics.js';
import { getBizBinaryNode } from '../WABinary/index.js';

function resolveSocketUserJid(sockOrJid) {
    if (!sockOrJid) return undefined;
    if (typeof sockOrJid === 'string') return sockOrJid;
    return sockOrJid.user?.id || sockOrJid.authState?.creds?.me?.id || sockOrJid.id || undefined;
}

export function normalizeClassicButton(btn, idx = 0) {
    if (typeof btn === 'string') {
        return {
            buttonId: `btn_${idx}`,
            buttonText: { displayText: btn },
            type: 1
        };
    }
    if (btn?.sections) {
        return {
            nativeFlowInfo: {
                name: 'single_select',
                paramsJson: JSON.stringify({
                    title: btn.text || btn.title || 'Select',
                    sections: btn.sections
                })
            },
            type: 2
        };
    }
    if (btn?.name && (btn?.paramsJson || btn?.params || btn?.buttonParamsJson)) {
        const raw = btn.paramsJson ?? btn.buttonParamsJson ?? btn.params;
        return {
            nativeFlowInfo: {
                name: btn.name,
                paramsJson: typeof raw === 'string' ? raw : JSON.stringify(raw ?? {})
            },
            type: 2
        };
    }
    const text = btn?.buttonText?.displayText ?? btn?.buttonText ?? btn?.text ?? btn?.displayText ?? `Option ${idx + 1}`;
    return {
        buttonId: String(btn?.buttonId ?? btn?.id ?? `btn_${idx}`),
        buttonText: { displayText: String(text) },
        type: btn?.type ?? 1
    };
}

export function normalizeNativeButton(btn = {}, idx = 0) {
    if (btn?.name && (btn?.buttonParamsJson !== undefined || btn?.params !== undefined)) {
        return {
            name: btn.name,
            buttonParamsJson: typeof btn.buttonParamsJson === 'string'
                ? btn.buttonParamsJson
                : JSON.stringify(btn.buttonParamsJson ?? btn.params ?? {})
        };
    }

    const type = btn.type || (btn.url ? 'cta_url' : btn.copy || btn.copyCode ? 'cta_copy' : btn.call || btn.phoneNumber ? 'cta_call' : btn.sections ? 'single_select' : 'quick_reply');
    const displayText = String(btn.displayText ?? btn.text ?? btn.buttonText ?? btn.title ?? `Button ${idx + 1}`);
    const icon = btn.icon ? String(btn.icon).toUpperCase() : undefined;

    switch (type) {
        case 'cta_url':
            return {
                name: 'cta_url',
                buttonParamsJson: JSON.stringify({
                    display_text: displayText,
                    url: btn.url,
                    merchant_url: btn.merchantUrl || btn.url,
                    ...(btn.useWebview ? { webview_interaction: true } : {}),
                    ...(icon ? { icon } : {})
                })
            };
        case 'cta_copy':
            return {
                name: 'cta_copy',
                buttonParamsJson: JSON.stringify({
                    display_text: displayText,
                    copy_code: String(btn.copyCode ?? btn.copy ?? ''),
                    ...(icon ? { icon } : {})
                })
            };
        case 'cta_call':
            return {
                name: 'cta_call',
                buttonParamsJson: JSON.stringify({
                    display_text: displayText,
                    phone_number: String(btn.phoneNumber ?? btn.call ?? ''),
                    ...(icon ? { icon } : {})
                })
            };
        case 'cta_reminder':
            return {
                name: 'cta_reminder',
                buttonParamsJson: JSON.stringify({
                    display_text: displayText,
                    id: String(btn.id ?? `rem_${idx}`)
                })
            };
        case 'single_select':
            return {
                name: 'single_select',
                buttonParamsJson: JSON.stringify({
                    title: displayText,
                    sections: (btn.sections || []).map((s) => ({
                        title: s.title || '',
                        highlight_label: s.highlightLabel || s.highlight_label || '',
                        rows: (s.rows || []).map((r, rIdx) => ({
                            header: r.header || '',
                            title: r.title || `Option ${rIdx + 1}`,
                            description: r.description || '',
                            id: String(r.id ?? r.rowId ?? `row_${rIdx}`)
                        }))
                    })),
                    ...(icon ? { icon } : {})
                })
            };
        case 'quick_reply':
        default:
            return {
                name: 'quick_reply',
                buttonParamsJson: JSON.stringify({
                    display_text: displayText,
                    id: String(btn.id ?? btn.buttonId ?? `qr_${idx}`),
                    ...(icon ? { icon } : {})
                })
            };
    }
}

export async function buildClassicButtons(sock, {
    text = '',
    footer = '',
    buttons = [],
    image,
    video,
    document,
    location,
    mentions = [],
    contextInfo = {}
} = {}) {
    if (!Array.isArray(buttons) || buttons.length === 0) {
        throw new Error('At least 1 button is required for sendClassicButtons');
    }

    const buttonsMessage = {
        contentText: String(text || ''),
        buttons: buttons.map((b, i) => normalizeClassicButton(b, i)),
        headerType: 1
    };

    if (footer) buttonsMessage.footerText = String(footer);

    if (image && sock?.waUploadToServer) {
        const media = await prepareWAMessageMedia({ image }, { upload: sock.waUploadToServer, logger: sock.logger });
        buttonsMessage.imageMessage = media.imageMessage;
        buttonsMessage.headerType = 4;
    } else if (video && sock?.waUploadToServer) {
        const media = await prepareWAMessageMedia({ video }, { upload: sock.waUploadToServer, logger: sock.logger });
        buttonsMessage.videoMessage = media.videoMessage;
        buttonsMessage.headerType = 5;
    } else if (document && sock?.waUploadToServer) {
        const media = await prepareWAMessageMedia({ document }, { upload: sock.waUploadToServer, logger: sock.logger });
        buttonsMessage.documentMessage = media.documentMessage;
        buttonsMessage.headerType = 3;
    } else if (location) {
        buttonsMessage.locationMessage = location;
        buttonsMessage.headerType = 6;
    }

    if (mentions.length || Object.keys(contextInfo).length) {
        buttonsMessage.contextInfo = {
            ...contextInfo,
            ...(mentions.length ? { mentionedJid: mentions } : {})
        };
    }

    return {
        messageContextInfo: { messageSecret: crypto.randomBytes(32) },
        buttonsMessage
    };
}

export function buildClassicList({
    title = '',
    description = '',
    text = '',
    footer = '',
    buttonText = 'View options',
    sections = [],
    listType = 2,
    mentions = [],
    contextInfo = {}
} = {}) {
    if (!Array.isArray(sections) || sections.length === 0) {
        throw new Error('At least 1 section is required for sendClassicList');
    }
    const listMessage = {
        title: String(title || ''),
        description: String(description || text || ''),
        buttonText: String(buttonText || 'View options'),
        listType,
        sections: sections.map((s) => ({
            title: String(s.title || ''),
            rows: (s.rows || []).map((r, i) => ({
                title: String(r.title || `Option ${i + 1}`),
                description: String(r.description || ''),
                rowId: String(r.rowId ?? r.id ?? `row_${i}`)
            }))
        }))
    };
    if (footer) listMessage.footerText = String(footer);
    if (mentions.length || Object.keys(contextInfo).length) {
        listMessage.contextInfo = {
            ...contextInfo,
            ...(mentions.length ? { mentionedJid: mentions } : {})
        };
    }
    return {
        messageContextInfo: { messageSecret: crypto.randomBytes(32) },
        listMessage
    };
}

async function relayClassicContent(sock, jid, content, options = {}) {
    const userJid = resolveSocketUserJid(options.userJid ?? sock);
    const msg = generateWAMessageFromContent(jid, content, {
        userJid,
        ...(options.quoted ? { quoted: options.quoted } : {}),
        ...(options.ephemeralExpiration ? { ephemeralExpiration: options.ephemeralExpiration } : {}),
        messageId: options.messageId || generateMessageIDV2(userJid)
    });
    const isGroup = jid.endsWith('@g.us');
    const nodes = [getBizBinaryNode(content)];
    if (!isGroup && options.botNode !== false) {
        nodes.push({ tag: 'bot', attrs: { biz_bot: '1' } });
    }
    await sock.relayMessage(jid, msg.message, {
        messageId: msg.key.id,
        additionalNodes: [...nodes, ...(options.additionalNodes || [])]
    });
    return msg;
}

export async function sendClassicButtons(sock, jid, config = {}, options = {}) {
    const content = await buildClassicButtons(sock, config);
    return relayClassicContent(sock, jid, content, options);
}

export async function sendClassicList(sock, jid, config = {}, options = {}) {
    const content = buildClassicList(config);
    return relayClassicContent(sock, jid, content, options);
}
