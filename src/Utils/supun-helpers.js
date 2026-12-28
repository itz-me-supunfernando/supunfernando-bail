/* supunfernando-baileys — Maintained by Mr. Supun Fernando (https://supunofc.site). */
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { gzipSync, gunzipSync, deflateSync } from 'zlib'
import { useMultiFileAuthState } from './use-multi-file-auth-state.js'
import { getInteractiveResponse } from './interactive.js'
import { sendStickerAudio } from './sticker-audio.js'

const execFileAsync = promisify(execFile)

const unwrapMessage = (raw) => {
	let m = raw
	for (let i = 0; i < 5 && m; i++) {
		if (m.ephemeralMessage?.message) m = m.ephemeralMessage.message
		else if (m.viewOnceMessage?.message) m = m.viewOnceMessage.message
		else if (m.viewOnceMessageV2?.message) m = m.viewOnceMessageV2.message
		else if (m.viewOnceMessageV2Extension?.message) m = m.viewOnceMessageV2Extension.message
		else break
	}
	return m
}

export const getViewOnceText = (msg) => {
	const raw = msg?.message || msg
	if (!raw) return null
	const isViewOnceWrapper = !!(raw.viewOnceMessage || raw.viewOnceMessageV2 || raw.viewOnceMessageV2Extension)
	const inner = unwrapMessage(raw)
	if (!inner) return null
	const text = inner.conversation || inner.extendedTextMessage?.text || null
	const hasFlag = !!(inner.extendedTextMessage?.contextInfo?.isViewOnce || inner.messageContextInfo?.isViewOnce)
	if (isViewOnceWrapper || hasFlag) return text
	return null
}

export const parseButtonReply = (msg) => {
	const res = getInteractiveResponse(msg)
	if (!res) return null
	return {
		id: res.id || '',
		text: res.text || res.title || '',
		kind: res.type
	}
}

export const parseDelayMs = (when) => {
	if (when instanceof Date) return Math.max(0, when.getTime() - Date.now())
	if (typeof when === 'number') {
		const ms = when < 1e12 ? when * 1000 : when
		return ms > Date.now() ? ms - Date.now() : Math.max(0, when)
	}
	if (typeof when === 'string') {
		const m = when.trim().match(/^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)$/i)
		if (m) {
			const n = Number(m[1])
			const mult = { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000 }[m[2].toLowerCase()] || 1000
			return Math.round(n * mult)
		}
		const ts = Date.parse(when)
		if (!Number.isNaN(ts)) return Math.max(0, ts - Date.now())
	}
	return 0
}

export const makeJsonFileScheduleStore = (filePath) => {
	const abs = path.resolve(filePath)
	return {
		load: async () => {
			try {
				if (!fs.existsSync(abs)) return []
				const raw = await fs.promises.readFile(abs, 'utf8')
				const parsed = JSON.parse(raw)
				return Array.isArray(parsed) ? parsed : []
			} catch {
				return []
			}
		},
		save: async (items) => {
			await fs.promises.mkdir(path.dirname(abs), { recursive: true })
			await fs.promises.writeFile(abs, JSON.stringify(items, null, 2), 'utf8')
		}
	}
}

export const useSupunAuthState = async (folder, { onRecover } = {}) => {
	const abs = path.resolve(folder)
	const backupDir = path.join(abs, '.supun-bak')
	await fs.promises.mkdir(backupDir, { recursive: true })

	const files = await fs.promises.readdir(abs).catch(() => [])
	for (const f of files) {
		if (!f.endsWith('.json')) continue
		const full = path.join(abs, f)
		const bak = path.join(backupDir, f)
		try {
			JSON.parse(await fs.promises.readFile(full, 'utf8'))
			await fs.promises.copyFile(full, bak).catch(() => {})
		} catch {
			if (fs.existsSync(bak)) {
				await fs.promises.copyFile(bak, full)
				onRecover?.({ action: 'restored-from-backup', file: f })
			} else {
				const q = `${full}.corrupt-${Date.now()}`
				await fs.promises.rename(full, q).catch(() => {})
				onRecover?.({ action: 'quarantined', file: f })
			}
		}
	}

	const base = await useMultiFileAuthState(abs)
	return {
		...base,
		saveCreds: async () => {
			await base.saveCreds()
			const credsFile = path.join(abs, 'creds.json')
			if (fs.existsSync(credsFile)) {
				await fs.promises.copyFile(credsFile, path.join(backupDir, 'creds.json')).catch(() => {})
			}
		}
	}
}

export const exportSessionBackup = async (folder, password) => {
	const abs = path.resolve(folder)
	const entries = await fs.promises.readdir(abs).catch(() => [])
	const payload = {}
	for (const name of entries) {
		if (!name.endsWith('.json')) continue
		payload[name] = await fs.promises.readFile(path.join(abs, name), 'utf8')
	}
	const gz = gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'))
	if (!password) return Buffer.concat([Buffer.from('SUP0'), gz])

	const salt = crypto.randomBytes(16)
	const iv = crypto.randomBytes(12)
	const key = crypto.scryptSync(String(password), salt, 32)
	const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
	const enc = Buffer.concat([cipher.update(gz), cipher.final()])
	const tag = cipher.getAuthTag()
	return Buffer.concat([Buffer.from('SUP1'), salt, iv, tag, enc])
}

export const importSessionBackup = async (backup, folder, password) => {
	const buf = Buffer.isBuffer(backup) ? backup : Buffer.from(backup)
	const magic = buf.subarray(0, 4).toString('utf8')
	let gz
	if (magic === 'SUP0') {
		gz = buf.subarray(4)
	} else if (magic === 'SUP1') {
		if (!password) throw new Error('Password required for encrypted backup')
		const salt = buf.subarray(4, 20)
		const iv = buf.subarray(20, 32)
		const tag = buf.subarray(32, 48)
		const enc = buf.subarray(48)
		const key = crypto.scryptSync(String(password), salt, 32)
		const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
		decipher.setAuthTag(tag)
		gz = Buffer.concat([decipher.update(enc), decipher.final()])
	} else {
		throw new Error('Invalid session backup format')
	}

	const data = JSON.parse(gunzipSync(gz).toString('utf8'))
	const abs = path.resolve(folder)
	await fs.promises.mkdir(abs, { recursive: true })
	let count = 0
	for (const [name, content] of Object.entries(data)) {
		if (!name.endsWith('.json') || name.includes('/') || name.includes('\\')) continue
		await fs.promises.writeFile(path.join(abs, name), String(content), 'utf8')
		count++
	}
	return count
}

export const canRenderHtmlPreview = async () => {
	try {
		await execFileAsync('ffmpeg', ['-version'])
	} catch {
		return false
	}
	try {
		await import('playwright')
		return true
	} catch {
		try {
			await import('puppeteer')
			return true
		} catch {
			return false
		}
	}
}

export const renderHtmlPreview = async (html, { quality = 'high', scale = 2, outputWidth = 720 } = {}) => {
	const hasTools = await canRenderHtmlPreview()
	if (!hasTools) {
		throw new Error('Headless browser (playwright/puppeteer) and ffmpeg are required for renderHtmlPreview')
	}
	let browser
	const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'supun-html-'))
	const imgPath = path.join(tmpDir, 'frame.png')
	const mp4Path = path.join(tmpDir, 'preview.mp4')
	try {
		try {
			const pw = await import('playwright')
			browser = await pw.chromium.launch({ headless: true })
			const page = await browser.newPage({ viewport: { width: outputWidth, height: Math.round(outputWidth * 0.75) }, deviceScaleFactor: scale })
			await page.setContent(String(html), { waitUntil: 'networkidle' })
			await page.screenshot({ path: imgPath })
		} catch {
			const pup = await import('puppeteer')
			browser = await pup.default.launch({ headless: 'new', args: ['--no-sandbox'] })
			const page = await browser.newPage()
			await page.setViewport({ width: outputWidth, height: Math.round(outputWidth * 0.75), deviceScaleFactor: scale })
			await page.setContent(String(html), { waitUntil: 'networkidle0' })
			await page.screenshot({ path: imgPath })
		}
		const crf = quality === 'high' ? '20' : '28'
		await execFileAsync('ffmpeg', [
			'-y', '-loop', '1', '-i', imgPath, '-t', '3',
			'-vf', `scale=${outputWidth}:-2`, '-c:v', 'libx264', '-crf', crf, '-pix_fmt', 'yuv420p', mp4Path
		])
		return await fs.promises.readFile(mp4Path)
	} finally {
		await browser?.close?.().catch(() => {})
		await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
	}
}

const wrapTextLines = (text, maxChars = 32) => {
	const lines = []
	for (const paragraph of String(text ?? '').split(/\r?\n/)) {
		if (!paragraph) {
			lines.push('')
			continue
		}
		let current = ''
		for (const word of paragraph.split(/(\s+)/)) {
			if ((current + word).length <= maxChars) {
				current += word
			} else {
				if (current.trimEnd()) lines.push(current.trimEnd())
				let rest = word.trimStart()
				while (rest.length > maxChars) {
					lines.push(rest.slice(0, maxChars))
					rest = rest.slice(maxChars)
				}
				current = rest
			}
		}
		if (current.trimEnd() || !paragraph.trim()) {
			lines.push(current.trimEnd())
		}
	}
	return lines.length ? lines : ['']
}

const escapeXml = (s) =>
	String(s)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&apos;')

// Compact 5x7 bitmap font for printable ASCII (0x20..0x7E), 5 bytes per char (columns, LSB = top)
const FONT_5X7 = {
	' ': [0, 0, 0, 0, 0], '!': [0, 0, 95, 0, 0], '"': [0, 7, 0, 7, 0], '#': [20, 127, 20, 127, 20],
	'$': [36, 42, 127, 42, 18], '%': [35, 19, 8, 100, 98], '&': [54, 73, 85, 34, 80], "'": [0, 5, 3, 0, 0],
	'(': [0, 28, 34, 65, 0], ')': [0, 65, 34, 28, 0], '*': [20, 8, 62, 8, 20], '+': [8, 8, 62, 8, 8],
	',': [0, 80, 48, 0, 0], '-': [8, 8, 8, 8, 8], '.': [0, 96, 96, 0, 0], '/': [32, 16, 8, 4, 2],
	'0': [62, 81, 73, 69, 62], '1': [0, 66, 127, 64, 0], '2': [66, 97, 81, 73, 70], '3': [33, 65, 69, 75, 49],
	'4': [24, 20, 18, 127, 16], '5': [39, 69, 69, 69, 57], '6': [60, 74, 73, 73, 48], '7': [1, 113, 9, 5, 3],
	'8': [54, 73, 73, 73, 54], '9': [6, 73, 73, 41, 30], ':': [0, 54, 54, 0, 0], ';': [0, 86, 54, 0, 0],
	'<': [8, 20, 34, 65, 0], '=': [20, 20, 20, 20, 20], '>': [0, 65, 34, 20, 8], '?': [2, 1, 81, 9, 6],
	'@': [50, 73, 121, 65, 62], 'A': [126, 17, 17, 17, 126], 'B': [127, 73, 73, 73, 54], 'C': [62, 65, 65, 65, 34],
	'D': [127, 65, 65, 34, 28], 'E': [127, 73, 73, 73, 65], 'F': [127, 9, 9, 9, 1], 'G': [62, 65, 73, 73, 122],
	'H': [127, 8, 8, 8, 127], 'I': [0, 65, 127, 65, 0], 'J': [32, 64, 65, 63, 1], 'K': [127, 8, 20, 34, 65],
	'L': [127, 64, 64, 64, 64], 'M': [127, 2, 12, 2, 127], 'N': [127, 4, 8, 16, 127], 'O': [62, 65, 65, 65, 62],
	'P': [127, 9, 9, 9, 6], 'Q': [62, 65, 81, 33, 94], 'R': [127, 9, 25, 41, 70], 'S': [70, 73, 73, 73, 49],
	'T': [1, 1, 127, 1, 1], 'U': [63, 64, 64, 64, 63], 'V': [31, 32, 64, 32, 31], 'W': [63, 64, 56, 64, 63],
	'X': [99, 20, 8, 20, 99], 'Y': [7, 8, 112, 8, 7], 'Z': [97, 81, 73, 69, 67], '[': [0, 127, 65, 65, 0],
	'\\': [2, 4, 8, 16, 32], ']': [0, 65, 65, 127, 0], '^': [4, 2, 1, 2, 4], '_': [64, 64, 64, 64, 64],
	'`': [0, 1, 2, 4, 0], 'a': [32, 84, 84, 84, 120], 'b': [127, 72, 68, 68, 56], 'c': [56, 68, 68, 68, 32],
	'd': [56, 68, 68, 72, 127], 'e': [56, 84, 84, 84, 24], 'f': [8, 126, 9, 1, 2], 'g': [12, 82, 82, 82, 62],
	'h': [127, 8, 4, 4, 120], 'i': [0, 68, 125, 64, 0], 'j': [32, 64, 68, 61, 0], 'k': [127, 16, 40, 68, 0],
	'l': [0, 65, 127, 64, 0], 'm': [124, 4, 24, 4, 120], 'n': [124, 8, 4, 4, 120], 'o': [56, 68, 68, 68, 56],
	'p': [124, 20, 20, 20, 8], 'q': [8, 20, 20, 24, 124], 'r': [124, 8, 4, 4, 8], 's': [72, 84, 84, 84, 32],
	't': [4, 63, 68, 64, 32], 'u': [60, 64, 64, 32, 124], 'v': [28, 32, 64, 32, 28], 'w': [60, 64, 48, 64, 60],
	'x': [68, 40, 16, 40, 68], 'y': [12, 80, 80, 80, 60], 'z': [68, 100, 84, 76, 68], '{': [0, 8, 54, 65, 0],
	'|': [0, 0, 127, 0, 0], '}': [0, 65, 54, 8, 0], '~': [8, 4, 8, 16, 8]
}

const crc32 = (buf) => {
	let c = 0xffffffff
	for (let i = 0; i < buf.length; i++) {
		c ^= buf[i]
		for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0)
	}
	return (c ^ 0xffffffff) >>> 0
}

const pngChunk = (type, data) => {
	const typeBuf = Buffer.from(type, 'ascii')
	const len = Buffer.alloc(4)
	len.writeUInt32BE(data.length, 0)
	const crc = Buffer.alloc(4)
	crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
	return Buffer.concat([len, typeBuf, data, crc])
}

const encodePngRgba = (width, height, rgba) => {
	const stride = width * 4
	const raw = Buffer.alloc((stride + 1) * height)
	for (let y = 0; y < height; y++) {
		raw[y * (stride + 1)] = 0
		rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
	}
	const ihdr = Buffer.alloc(13)
	ihdr.writeUInt32BE(width, 0)
	ihdr.writeUInt32BE(height, 4)
	ihdr[8] = 8
	ihdr[9] = 6
	return Buffer.concat([
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
		pngChunk('IHDR', ihdr),
		pngChunk('IDAT', deflateSync(raw)),
		pngChunk('IEND', Buffer.alloc(0))
	])
}

const renderBitmapTextPng = (text) => {
	const lines = wrapTextLines(text, 28)
	const scale = 4
	const charW = 6 * scale
	const lineH = 10 * scale
	const padX = 48
	const padY = 56
	const headerH = 44
	const maxLen = Math.max(10, ...lines.map(l => l.length))
	const width = Math.max(480, Math.min(960, maxLen * charW + padX * 2))
	const height = Math.max(260, padY * 2 + headerH + lines.length * lineH)
	const rgba = Buffer.alloc(width * height * 4)

	const fillRect = (x0, y0, w, h, r, g, b, a = 255) => {
		const x1 = Math.min(width, Math.max(0, x0 + w))
		const y1 = Math.min(height, Math.max(0, y0 + h))
		for (let y = Math.max(0, y0); y < y1; y++) {
			for (let x = Math.max(0, x0); x < x1; x++) {
				const idx = (y * width + x) * 4
				rgba[idx] = r
				rgba[idx + 1] = g
				rgba[idx + 2] = b
				rgba[idx + 3] = a
			}
		}
	}

	fillRect(0, 0, width, height, 15, 23, 42)
	fillRect(20, 20, width - 40, height - 40, 30, 41, 59)

	const drawString = (str, startX, startY, s, r, g, b) => {
		for (let i = 0; i < str.length; i++) {
			const glyph = FONT_5X7[str[i]] || FONT_5X7['?']
			const gx = startX + i * 6 * s
			for (let col = 0; col < 5; col++) {
				const bits = glyph[col]
				for (let row = 0; row < 7; row++) {
					if (bits & (1 << row)) {
						fillRect(gx + col * s, startY + row * s, s, s, r, g, b)
					}
				}
			}
		}
	}

	drawString('VIEW ONCE', padX, 40, 2, 148, 163, 184)
	lines.forEach((line, idx) => {
		const lineW = line.length * charW
		const x = Math.max(padX, Math.floor((width - lineW) / 2))
		const y = padY + headerH + idx * lineH
		drawString(line, x, y, scale, 248, 250, 252)
	})

	return encodePngRgba(width, height, rgba)
}

const renderViewOnceTextImage = async (text, opts = {}) => {
	const bg = opts.background || '#0f172a'
	const card = opts.card || '#1e293b'
	const color = opts.color || '#f8fafc'
	const title = opts.title || 'VIEW ONCE MESSAGE'
	const lines = wrapTextLines(text, 32)
	const lineHeight = 46
	const width = 800
	const height = Math.max(360, 180 + lines.length * lineHeight)
	const startY = Math.round((height - lines.length * lineHeight) / 2) + 46

	const sharpMod = await import('sharp').catch(() => null)
	const sharpFn = sharpMod?.default || sharpMod
	if (typeof sharpFn === 'function') {
		const tspans = lines
			.map((line, i) => `<tspan x="400" dy="${i === 0 ? 0 : lineHeight}">${escapeXml(line || ' ')}</tspan>`)
			.join('')
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
			<rect width="100%" height="100%" fill="${escapeXml(bg)}"/>
			<rect x="32" y="32" width="${width - 64}" height="${height - 64}" rx="28" fill="${escapeXml(card)}" stroke="#334155" stroke-width="2"/>
			<text x="400" y="84" text-anchor="middle" font-family="sans-serif" font-size="18" font-weight="600" letter-spacing="3" fill="#94a3b8">${escapeXml(title)}</text>
			<text x="400" y="${startY}" text-anchor="middle" font-family="sans-serif" font-size="34" font-weight="600" fill="${escapeXml(color)}">${tspans}</text>
		</svg>`
		return sharpFn(Buffer.from(svg)).png().toBuffer()
	}

	return renderBitmapTextPng(text)
}

export const attachSupunHelpers = (sock) => {
	const scheduledJobs = new Map()
	let scheduleStore = null
	let sendQueue = Promise.resolve()

	const persistSchedule = async () => {
		if (!scheduleStore) return
		const items = Array.from(scheduledJobs.values()).map(({ id, jid, content, runAt, options }) => ({
			id, jid, content, runAt, options
		}))
		await scheduleStore.save(items).catch(() => {})
	}

	const scheduleEntry = (entry) => {
		const delay = Math.max(0, entry.runAt - Date.now())
		const timer = setTimeout(async () => {
			scheduledJobs.delete(entry.id)
			await persistSchedule()
			try {
				await sock.sendMessage(entry.jid, entry.content, entry.options || {})
			} catch {}
		}, delay)
		timer.unref?.()
		scheduledJobs.set(entry.id, { ...entry, timer })
	}

	sock.sendViewOnceText = async (jid, text, options = {}) => {
		const { wrap = true, background, card, color, title, ...rest } = options
		const str = String(text ?? '')
		if (!wrap) {
			return sock.sendMessage(jid, { text: str }, rest)
		}
		const image = await renderViewOnceTextImage(str, { background, card, color, title })
		return sock.sendMessage(jid, { image, viewOnce: true }, rest)
	}

	sock.sendViewOnceSticker = async (jid, sticker, options = {}) => {
		const { asImage = true, ...rest } = options
		let input = sticker
		if (sticker && typeof sticker === 'object' && !Buffer.isBuffer(sticker) && !sticker.url && !sticker.stream) {
			if (typeof sticker.download === 'function') {
				input = await sticker.download()
			}
		} else if (typeof sticker === 'string') {
			input = /^https?:\/\//i.test(sticker)
				? Buffer.from(await (await fetch(sticker)).arrayBuffer())
				: await fs.promises.readFile(sticker)
		} else if (sticker && typeof sticker === 'object' && typeof sticker.url === 'string') {
			input = /^https?:\/\//i.test(sticker.url)
				? Buffer.from(await (await fetch(sticker.url)).arrayBuffer())
				: await fs.promises.readFile(sticker.url)
		}

		if (asImage && Buffer.isBuffer(input)) {
			const isPng = input.length >= 4 && input[0] === 0x89 && input[1] === 0x50 && input[2] === 0x4e && input[3] === 0x47
			const isJpg = input.length >= 3 && input[0] === 0xff && input[1] === 0xd8 && input[2] === 0xff
			if (isPng || isJpg) {
				return sock.sendMessage(jid, { image: input, viewOnce: true }, rest)
			}
			try {
				const sharpMod = await import('sharp').catch(() => null)
				const sharpFn = sharpMod?.default || sharpMod
				if (typeof sharpFn === 'function') {
					const png = await sharpFn(input, { animated: false }).png().toBuffer()
					return sock.sendMessage(jid, { image: png, viewOnce: true }, rest)
				}
			} catch {}
			try {
				const jimpMod = await import('jimp').catch(() => null)
				const JimpCls = jimpMod?.Jimp || jimpMod?.default
				if (JimpCls?.read) {
					const img = await JimpCls.read(input)
					const png = await img.getBuffer('image/png')
					return sock.sendMessage(jid, { image: png, viewOnce: true }, rest)
				}
			} catch {}
			try {
				const tmpDir = os.tmpdir()
				const id = crypto.randomUUID()
				const inPath = path.join(tmpDir, `vosticker_${id}.webp`)
				const outPath = path.join(tmpDir, `vosticker_${id}.png`)
				await fs.promises.writeFile(inPath, input)
				try {
					await execFileAsync('ffmpeg', ['-y', '-i', inPath, '-frames:v', '1', outPath])
					const png = await fs.promises.readFile(outPath)
					return sock.sendMessage(jid, { image: png, viewOnce: true }, rest)
				} finally {
					await fs.promises.unlink(inPath).catch(() => {})
					await fs.promises.unlink(outPath).catch(() => {})
				}
			} catch {}
		}
		return sock.sendMessage(jid, { sticker: input, viewOnce: true }, rest)
	}

	const origSchedule = sock.scheduleMessage?.bind(sock)
	sock.scheduleMessage = async (jid, content, when, options = {}) => {
		if (options?.serverSide && origSchedule) {
			return origSchedule(jid, content, when, options)
		}
		const delayMs = parseDelayMs(when)
		const id = crypto.randomUUID()
		const runAt = Date.now() + delayMs
		const entry = { id, jid, content, runAt, options }
		scheduleEntry(entry)
		await persistSchedule()
		return { id, jid, runAt, cancel: () => sock.cancelScheduled(id) }
	}

	sock.listScheduled = (jid) => {
		const list = Array.from(scheduledJobs.values())
			.filter(j => !jid || j.jid === jid)
			.sort((a, b) => a.runAt - b.runAt)
			.map(({ id, jid: chat, content, runAt }) => ({ id, jid: chat, content, runAt }))
		return list
	}

	sock.cancelScheduled = async (id) => {
		const job = scheduledJobs.get(id)
		if (!job) return false
		clearTimeout(job.timer)
		scheduledJobs.delete(id)
		await persistSchedule()
		return true
	}

	sock.cancelAllScheduled = async (jid) => {
		let count = 0
		for (const [id, job] of scheduledJobs.entries()) {
			if (!jid || job.jid === jid) {
				clearTimeout(job.timer)
				scheduledJobs.delete(id)
				count++
			}
		}
		await persistSchedule()
		return count
	}

	sock.setScheduleStore = async (store) => {
		scheduleStore = store
		const items = await store.load()
		for (const item of items) {
			if (item && item.id && item.jid && item.content) {
				scheduleEntry(item)
			}
		}
	}

	sock.waitForReply = (jid, fromJid, { timeout = 20000 } = {}) => new Promise((resolve) => {
		const timer = setTimeout(() => {
			sock.ev.off('messages.upsert', handler)
			resolve(null)
		}, timeout)
		const handler = ({ messages }) => {
			for (const msg of messages || []) {
				if (msg.key?.remoteJid !== jid || msg.key?.fromMe) continue
				const sender = msg.key?.participant || msg.key?.remoteJid
				if (fromJid && sender !== fromJid) continue
				const inner = unwrapMessage(msg.message)
				const text = inner?.conversation || inner?.extendedTextMessage?.text
				if (typeof text === 'string') {
					clearTimeout(timer)
					sock.ev.off('messages.upsert', handler)
					resolve({ text, message: msg })
					return
				}
			}
		}
		sock.ev.on('messages.upsert', handler)
	})

	sock.waitForButton = (jid, fromJid, { timeout = 30000 } = {}) => new Promise((resolve) => {
		const timer = setTimeout(() => {
			sock.ev.off('messages.upsert', handler)
			resolve(null)
		}, timeout)
		const handler = ({ messages }) => {
			for (const msg of messages || []) {
				if (msg.key?.remoteJid !== jid || msg.key?.fromMe) continue
				const sender = msg.key?.participant || msg.key?.remoteJid
				if (fromJid && sender !== fromJid) continue
				const tap = parseButtonReply(msg)
				if (tap) {
					clearTimeout(timer)
					sock.ev.off('messages.upsert', handler)
					resolve({ id: tap.id, text: tap.text, kind: tap.kind, message: msg })
					return
				}
			}
		}
		sock.ev.on('messages.upsert', handler)
	})

	sock.waitForReaction = (msgKey, { emoji, timeout = 8000 } = {}) => new Promise((resolve) => {
		const timer = setTimeout(() => {
			sock.ev.off('messages.reaction', handler)
			resolve(null)
		}, timeout)
		const handler = (reactions) => {
			for (const item of reactions || []) {
				if (item.key?.id !== msgKey?.id) continue
				const text = item.reaction?.text
				if (!text) continue
				if (emoji && text !== emoji) continue
				clearTimeout(timer)
				sock.ev.off('messages.reaction', handler)
				resolve({ emoji: text, from: item.reaction?.key?.participant || item.key?.remoteJid })
				return
			}
		}
		sock.ev.on('messages.reaction', handler)
	})

	const waitForChoice = (jid, fromJid, buttons = [], { timeout = 30000, pollMsgId = null } = {}) => new Promise((resolve) => {
		const normalized = buttons.map((b, i) => ({
			index: i,
			id: String(b.id ?? b.buttonId ?? b.text ?? b.title ?? i + 1),
			text: String(b.text ?? b.title ?? b.displayText ?? b.id ?? i + 1)
		}))
		const hashToBtn = new Map()
		for (const btn of normalized) {
			const h = crypto.createHash('sha256').update(Buffer.from(btn.text)).digest().toString()
			hashToBtn.set(h, btn)
		}

		let done = false
		const finish = (res) => {
			if (done) return
			done = true
			clearTimeout(timer)
			sock.ev.off('messages.upsert', onMsg)
			sock.ev.off('messages.update', onUpdate)
			resolve(res)
		}
		const timer = setTimeout(() => finish(null), timeout)

		const matchText = (rawText) => {
			const t = String(rawText || '').trim().toLowerCase()
			if (!t) return null
			const num = Number(t)
			if (Number.isInteger(num) && num >= 1 && num <= normalized.length) {
				return normalized[num - 1]
			}
			return normalized.find(b => b.id.toLowerCase() === t || b.text.toLowerCase() === t) || null
		}

		const onMsg = ({ messages }) => {
			for (const msg of messages || []) {
				if (msg.key?.remoteJid !== jid) continue
				const sender = msg.key?.participant || msg.key?.remoteJid
				if (fromJid && sender !== fromJid) continue
				if (!fromJid && msg.key?.fromMe) continue
				const tap = parseButtonReply(msg)
				if (tap) {
					finish({ id: tap.id, text: tap.text, kind: tap.kind, message: msg })
					return
				}
				if (msg.key?.fromMe) continue
				const txt = msg.message?.conversation || msg.message?.extendedTextMessage?.text
				const matched = matchText(txt)
				if (matched) {
					finish({ id: matched.id, text: matched.text, kind: 'text', message: msg })
					return
				}
			}
		}

		const onUpdate = (updates) => {
			if (!pollMsgId) return
			for (const u of updates || []) {
				if (u.key?.id !== pollMsgId || !u.update?.pollUpdates) continue
				for (const p of u.update.pollUpdates) {
					const voter = p.pollUpdateMessageKey?.participant || p.pollUpdateMessageKey?.remoteJid
					if (fromJid && voter && voter !== fromJid) continue
					for (const opt of p.vote?.selectedOptions || []) {
						const btn = hashToBtn.get(opt.toString())
						if (btn) {
							finish({ id: btn.id, text: btn.text, kind: 'poll', message: u })
							return
						}
					}
				}
			}
		}

		sock.ev.on('messages.upsert', onMsg)
		sock.ev.on('messages.update', onUpdate)
	})

	sock.askButtons = async (jid, opts, { from, timeout = 30000, quoted, mode } = {}) => {
		const buttons = Array.isArray(opts?.buttons) ? opts.buttons : []
		const usePoll = mode === 'poll' || (mode !== 'buttons' && typeof jid === 'string' && jid.endsWith('@g.us'))
		let pollMsgId = null
		if (usePoll && buttons.length >= 2) {
			const promptText = [opts?.title, opts?.text ?? opts?.caption ?? 'Choose an option:', opts?.footer].filter(Boolean).join('\n')
			const sent = await sock.sendMessage(
				jid,
				{ poll: { name: promptText, values: buttons.map(b => String(b.text ?? b.title ?? b.id ?? 'Option')), selectableCount: 1 } },
				quoted ? { quoted } : {}
			)
			pollMsgId = sent?.key?.id || null
		} else {
			await sock.sendButtons(jid, opts, quoted ? { quoted } : {})
		}
		const tap = await waitForChoice(jid, from, buttons, { timeout, pollMsgId })
		return tap ? { id: tap.id, text: tap.text, message: tap.message } : { id: null, text: null, message: null }
	}

	sock.sendConfirm = async (jid, { text, yes = 'Yes', no = 'No', footer } = {}, { from, timeout = 30000, quoted, mode } = {}) => {
		const yesId = `confirm_yes_${Date.now()}`
		const noId = `confirm_no_${Date.now()}`
		const buttons = [{ id: yesId, text: yes }, { id: noId, text: no }]
		const usePoll = mode === 'poll' || (mode !== 'buttons' && typeof jid === 'string' && jid.endsWith('@g.us'))
		let pollMsgId = null
		if (usePoll) {
			const promptText = [text || 'Confirm?', footer].filter(Boolean).join('\n')
			const sent = await sock.sendMessage(
				jid,
				{ poll: { name: promptText, values: [yes, no], selectableCount: 1 } },
				quoted ? { quoted } : {}
			)
			pollMsgId = sent?.key?.id || null
		} else {
			await sock.sendButtons(
				jid,
				{ text, footer, buttons },
				quoted ? { quoted } : {}
			)
		}
		const tap = await waitForChoice(jid, from, buttons, { timeout, pollMsgId })
		if (!tap) return null
		if (tap.id === yesId || tap.text === yes) return true
		if (tap.id === noId || tap.text === no) return false
		return null
	}

	sock.sendSlides = async (jid, slides = [], { mode = 'carousel', text = '', footer = '', quoted } = {}) => {
		if (mode === 'album') {
			const album = slides.map(s => ({
				image: s.image,
				caption: [s.title, s.caption, s.footer].filter(Boolean).join('\n')
			}))
			return sock.sendMessage(jid, { album }, quoted ? { quoted } : {})
		}
		const cards = slides.map(s => ({
			image: s.image,
			title: s.title,
			body: s.caption,
			footer: s.footer,
			buttons: (s.buttons || []).map(b => {
				if (b.url) return { name: 'cta_url', displayText: b.text || 'Open', url: b.url, merchantUrl: b.url }
				if (b.copy) return { name: 'cta_copy', displayText: b.text || 'Copy', copyCode: b.copy }
				return { name: 'quick_reply', displayText: b.text || 'Select', id: b.id || b.text }
			})
		}))
		return sock.sendMessage(jid, { text, footer, cards }, quoted ? { quoted } : {})
	}

	sock.sendLiveTicker = async (jid, getText, { intervalMs = 5000, rounds = 30, finalText } = {}) => {
		const first = await getText(0)
		const sent = await sock.sendMessage(jid, { text: String(first) })
		let stopped = false
		let count = 1
		const timer = setInterval(async () => {
			if (stopped || count >= rounds) {
				clearInterval(timer)
				if (finalText && !stopped) {
					await sock.sendMessage(jid, { text: String(finalText), edit: sent.key }).catch(() => {})
				}
				return
			}
			count++
			try {
				const next = await getText(count)
				await sock.sendMessage(jid, { text: String(next), edit: sent.key })
			} catch {}
		}, Math.max(1000, intervalMs))
		timer.unref?.()
		return {
			message: sent,
			stop: async () => {
				stopped = true
				clearInterval(timer)
				if (finalText) {
					await sock.sendMessage(jid, { text: String(finalText), edit: sent.key }).catch(() => {})
				}
			}
		}
	}

	sock.sendTimedMessage = async (jid, content, seconds = 30, options = {}) => {
		const sent = await sock.sendMessage(jid, content, options)
		let cancelled = false
		const deleteNow = async () => {
			if (sent?.key) await sock.sendMessage(jid, { delete: sent.key })
		}
		const timer = setTimeout(() => {
			if (!cancelled) void deleteNow().catch(() => {})
		}, Math.max(1, Number(seconds)) * 1000)
		timer.unref?.()
		return {
			message: sent,
			cancel: () => {
				cancelled = true
				clearTimeout(timer)
			},
			deleteNow
		}
	}

	sock.collectVotes = (pollMsg, { timeout = 20000 } = {}) => new Promise((resolve) => {
		const pollId = pollMsg?.key?.id
		const voters = new Map()
		const timer = setTimeout(() => {
			sock.ev.off('messages.update', handler)
			resolve({ voters: Array.from(voters.entries()).map(([jid, selected]) => ({ jid, selected })) })
		}, timeout)
		const handler = (updates) => {
			for (const u of updates || []) {
				if (u.key?.id !== pollId || !u.update?.pollUpdates) continue
				for (const p of u.update.pollUpdates) {
					const voter = p.pollUpdateMessageKey?.participant || p.pollUpdateMessageKey?.remoteJid
					if (voter && p.vote?.selectedOptions) {
						voters.set(voter, p.vote.selectedOptions)
					}
				}
			}
		}
		sock.ev.on('messages.update', handler)
	})

	sock.sendPollGame = async (jid, questions = [], { seconds = 20 } = {}) => {
		const scores = new Map()
		for (const q of questions) {
			const qSec = q.seconds || seconds
			const poll = await sock.sendMessage(jid, {
				poll: { name: q.question, values: q.options, selectableCount: 1 }
			})
			const started = Date.now()
			const { voters } = await sock.collectVotes(poll, { timeout: qSec * 1000 })
			const correctText = typeof q.answer === 'number' ? q.options[q.answer] : q.answer
			for (const v of voters) {
				if (v.selected?.length) {
					const elapsed = Math.min(1, (Date.now() - started) / (qSec * 1000))
					const pts = Math.max(100, Math.round(1000 - elapsed * 900))
					scores.set(v.jid, (scores.get(v.jid) || 0) + pts)
				}
			}
			await sock.sendMessage(jid, { text: `✅ Answer: *${correctText}*` }).catch(() => {})
		}
		const ranking = Array.from(scores.entries())
			.map(([player, score]) => ({ jid: player, score }))
			.sort((a, b) => b.score - a.score)
		return { ranking }
	}

	sock.sendSlideshowSticker = async (jid, images = [], { ms = 600, pack = 'supunfernando-bail', author = 'Supun Fernando', audio } = {}) => {
		const list = images.slice(0, 8)
		if (list.length < 2) throw new Error('sendSlideshowSticker requires 2 to 8 images')
		const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'supun-slide-'))
		const outWebp = path.join(tmpDir, 'out.webp')
		try {
			const framePaths = []
			for (let i = 0; i < list.length; i++) {
				const item = list[i]
				let buf
				if (Buffer.isBuffer(item)) buf = item
				else if (typeof item === 'string') buf = await fs.promises.readFile(item)
				else if (item?.url) {
					const res = await fetch(item.url)
					buf = Buffer.from(await res.arrayBuffer())
				}
				const fp = path.join(tmpDir, `frame_${i}.png`)
				await fs.promises.writeFile(fp, buf)
				framePaths.push(fp)
			}
			const fps = Math.max(0.2, 1000 / Math.max(100, ms))
			const inputArgs = framePaths.flatMap(fp => ['-loop', '1', '-t', String(ms / 1000), '-i', fp])
			const filter = framePaths.map((_, i) => `[${i}:v]scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000,setsar=1[v${i}]`).join(';') +
				`;${framePaths.map((_, i) => `[v${i}]`).join('')}concat=n=${framePaths.length}:v=1:a=0,fps=${fps}[out]`
			await execFileAsync('ffmpeg', [
				'-y', ...inputArgs, '-filter_complex', filter, '-map', '[out]',
				'-vcodec', 'libwebp', '-lossless', '0', '-q:v', '60', '-loop', '0', '-an', outWebp
			])
			const webpBuf = await fs.promises.readFile(outWebp)
			if (audio) {
				return await sendStickerAudio(sock, jid, webpBuf, audio, { pack, author, isAnimated: true })
			}
			return await sock.sendMessage(jid, { sticker: webpBuf, isAnimated: true })
		} finally {
			await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
		}
	}

	sock.sendHtmlFile = (jid, html, fileName = 'page.html', { caption, quoted } = {}) =>
		sock.sendMessage(
			jid,
			{ document: Buffer.from(String(html), 'utf8'), mimetype: 'text/html', fileName, ...(caption ? { caption } : {}) },
			quoted ? { quoted } : {}
		)

	sock.sendAnimatedPreview = (jid, mp4, { caption, quoted } = {}) =>
		sock.sendMessage(
			jid,
			{ video: mp4, gifPlayback: true, ...(caption ? { caption } : {}) },
			quoted ? { quoted } : {}
		)

	sock.sendHtmlWithPreview = async (jid, html, mp4, { caption, fileName = 'page.html', quoted } = {}) => {
		await sock.sendAnimatedPreview(jid, mp4, { caption, quoted })
		return sock.sendHtmlFile(jid, html, fileName, { quoted })
	}

	sock.sendHtmlPage = async (jid, html, { quality = 'high', caption, fileName = 'page.html', quoted } = {}) => {
		try {
			const mp4 = await renderHtmlPreview(html, { quality })
			await sock.sendHtmlWithPreview(jid, html, mp4, { caption, fileName, quoted })
			return { previewed: true }
		} catch (err) {
			await sock.sendHtmlFile(jid, html, fileName, { caption, quoted })
			return { previewed: false, reason: err?.message || 'preview unavailable' }
		}
	}

	sock.animate = async (jid, frames = [], { interval = 1200, quoted } = {}) => {
		if (!frames.length) return null
		const sent = await sock.sendMessage(jid, { text: String(frames[0]) }, quoted ? { quoted } : {})
		for (let i = 1; i < frames.length; i++) {
			await new Promise(r => setTimeout(r, interval))
			await sock.sendMessage(jid, { text: String(frames[i]), edit: sent.key }).catch(() => {})
		}
		return sent
	}

	sock.typewriter = async (jid, text, { interval = 350, chunkSize = 4, quoted } = {}) => {
		const str = String(text)
		const frames = []
		for (let i = chunkSize; i < str.length; i += chunkSize) {
			frames.push(str.slice(0, i))
		}
		frames.push(str)
		return sock.animate(jid, frames, { interval, quoted })
	}

	sock.countdown = async (jid, seconds = 5, { label = 'Starting in', doneText = '🚀 GO!', quoted } = {}) => {
		const frames = []
		for (let s = seconds; s >= 1; s--) {
			frames.push(`${label} ${s}...`)
		}
		frames.push(doneText)
		return sock.animate(jid, frames, { interval: 1000, quoted })
	}

	sock.sendQueued = (jid, content, options = {}) => {
		const task = sendQueue.then(async () => {
			await new Promise(r => setTimeout(r, 400 + Math.floor(Math.random() * 600)))
			return sock.sendMessage(jid, content, options)
		})
		sendQueue = task.catch(() => {})
		return task
	}

	sock.sendBulk = async (jids = [], content, { delay = 3000, ...options } = {}) => {
		const results = []
		for (let i = 0; i < jids.length; i++) {
			if (i > 0) await new Promise(r => setTimeout(r, delay))
			results.push(await sock.sendMessage(jids[i], content, options))
		}
		return results
	}

	return sock
}
