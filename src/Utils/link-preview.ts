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
import { readFile } from 'node:fs/promises';
import { prepareWAMessageMedia } from './messages.js';
import { extractImageThumb, getHttpStream } from './messages-media.js';
const THUMBNAIL_WIDTH_PX = 192;
const NEWSLETTER_THUMB_PX = 48;

export const extractUrlFromText = (text) => {
    if (typeof text !== 'string') return undefined;
    const match = text.match(/https?:\/\/[^\s<>()]+/i);
    return match ? match[0] : undefined;
};

const loadImageBuffer = async (source, fetchOpts = {}) => {
    if (!source) return undefined;
    if (Buffer.isBuffer(source)) return source;
    if (typeof source === 'object' && source.url) {
        source = source.url;
    }
    if (typeof source === 'string') {
        if (/^https?:\/\//i.test(source)) {
            const stream = await getHttpStream(source, fetchOpts);
            const chunks = [];
            for await (const chunk of stream) {
                chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
            }
            return Buffer.concat(chunks);
        }
        return await readFile(source);
    }
    return undefined;
};

const getCompressedJpegThumbnail = async (url, { thumbnailWidth, fetchOpts }) => {
    const stream = await getHttpStream(url, fetchOpts);
    const result = await extractImageThumb(stream, thumbnailWidth);
    return result;
};

export const getUrlInfo = async (text, opts = {
    thumbnailWidth: THUMBNAIL_WIDTH_PX,
    fetchOpts: { timeout: 3000 }
}) => {
    try {

        let retries = 0;
        const maxRetry = 5;
        const { getLinkPreview } = await import('link-preview-js');
        let previewLink = text;
        if (!text.startsWith('https://') && !text.startsWith('http://')) {
            previewLink = 'https://' + previewLink;
        }
        const info = await getLinkPreview(previewLink, {
            ...opts.fetchOpts,
            followRedirects: 'follow',
            handleRedirects: (baseURL, forwardedURL) => {
                const urlObj = new URL(baseURL);
                const forwardedURLObj = new URL(forwardedURL);
                if (retries >= maxRetry) {
                    return false;
                }
                if (forwardedURLObj.hostname === urlObj.hostname ||
                    forwardedURLObj.hostname === 'www.' + urlObj.hostname ||
                    'www.' + forwardedURLObj.hostname === urlObj.hostname) {
                    retries += 1;
                    return true;
                }
                else {
                    return false;
                }
            },
            headers: opts.fetchOpts?.headers
        });
        if (info && 'title' in info && info.title) {
            const [image] = info.images;
            const urlInfo = {
                'canonical-url': info.url,
                'matched-text': text,
                title: info.title,
                description: info.description,
                originalThumbnailUrl: image
            };
            if (opts.uploadImage) {
                const { imageMessage } = await prepareWAMessageMedia({ image: { url: image } }, {
                    upload: opts.uploadImage,
                    mediaTypeOverride: 'thumbnail-link',
                    options: opts.fetchOpts
                });
                urlInfo.jpegThumbnail = imageMessage?.jpegThumbnail ? Buffer.from(imageMessage.jpegThumbnail) : undefined;
                urlInfo.highQualityThumbnail = imageMessage || undefined;
            }
            else {
                try {
                    urlInfo.jpegThumbnail = image ? (await getCompressedJpegThumbnail(image, opts)).buffer : undefined;
                }
                catch (error) {
                    opts.logger?.debug({ err: error.stack, url: previewLink }, 'error in generating thumbnail');
                }
            }
            return urlInfo;
        }
    }
    catch (error) {
        if (!error.message.includes('receive a valid')) {
            throw error;
        }
    }
};

export const buildLinkPreview = async (link, custom = {}, opts = {}) => {
    const { timeout = 3000, headers, upload, logger, newsletter = false } = opts;
    const hasAll = Boolean(custom.title && custom.thumbnail !== undefined);
    let meta = {};
    if (!hasAll) {
        try {
            const { getLinkPreview } = await import('link-preview-js');
            const previewLink = /^https?:\/\//i.test(link) ? link : `https://${link}`;
            const info = await getLinkPreview(previewLink, { timeout, headers, followRedirects: 'follow' });
            if (info && 'title' in info) {
                meta = {
                    url: info.url,
                    title: info.title,
                    description: info.description,
                    image: Array.isArray(info.images) ? info.images[0] : undefined,
                    favicon: Array.isArray(info.favicons) ? info.favicons[0] : undefined
                };
            }
        }
        catch (error) {
            if (!custom.title) {
                throw error;
            }
            logger?.debug?.({ err: error?.message }, 'metadata fetch failed, using custom data');
        }
    }

    const canonical = custom.canonicalUrl ?? meta.url ?? link;
    const title = custom.title ?? meta.title;
    if (!title) {
        return undefined;
    }

    const urlInfo = {
        'canonical-url': canonical,
        'matched-text': custom.matchedText ?? link,
        title,
        description: custom.description ?? meta.description,
        originalThumbnailUrl: typeof custom.thumbnail === 'string' && /^https?:\/\//i.test(custom.thumbnail)
            ? custom.thumbnail
            : meta.image,
        'preview-type': custom.previewType ?? 0,
        ...(custom.linkPreviewMetadata ? { linkPreviewMetadata: custom.linkPreviewMetadata } : {})
    };

    const imageSource = custom.thumbnail ?? meta.image;
    if (imageSource) {
        try {
            const raw = await loadImageBuffer(imageSource, { timeout, headers });
            if (raw) {
                const thumbWidth = custom.thumbnailSize ?? (newsletter ? NEWSLETTER_THUMB_PX : THUMBNAIL_WIDTH_PX);
                try {
                    const thumb = await extractImageThumb(raw, thumbWidth);
                    urlInfo.jpegThumbnail = thumb.buffer;
                }
                catch {
                    urlInfo.jpegThumbnail = raw;
                }
                if (upload && !newsletter && custom.highQuality !== false) {
                    const { imageMessage } = await prepareWAMessageMedia(
                        { image: raw, jpegThumbnail: urlInfo.jpegThumbnail },
                        { upload, mediaTypeOverride: 'thumbnail-link', options: { timeout } }
                    );
                    if (imageMessage) {
                        urlInfo.highQualityThumbnail = imageMessage;
                    }
                }
            }
        }
        catch (error) {
            logger?.debug?.({ err: error?.message, url: link }, 'error in generating thumbnail');
        }
    }

    const faviconSource = custom.favicon ?? meta.favicon;
    if (faviconSource && upload && !newsletter) {
        try {
            const rawFavicon = await loadImageBuffer(faviconSource, { timeout, headers });
            if (rawFavicon) {
                const { imageMessage } = await prepareWAMessageMedia(
                    { image: rawFavicon },
                    { upload, mediaTypeOverride: 'thumbnail-link', options: { timeout } }
                );
                if (imageMessage) {
                    urlInfo.favicon = imageMessage;
                }
            }
        }
        catch (error) {
            logger?.debug?.({ err: error?.message }, 'favicon skipped');
        }
    }

    return urlInfo;
};
