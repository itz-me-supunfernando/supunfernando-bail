/* supunfernando-baileys — Maintained by Mr. Supun Fernando (https://supunofc.site). */
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { gzipSync, gunzipSync } from 'zlib'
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
		const { wrap = true, ...rest } = options
		if (wrap) {
			return sock.sendMessage(jid, { text: String(text), viewOnce: true }, rest)
		}
		return sock.sendMessage(jid, { text: String(text) }, rest)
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

	sock.askButtons = async (jid, opts, { from, timeout = 30000, quoted } = {}) => {
		await sock.sendButtons(jid, opts, quoted ? { quoted } : {})
		const tap = await sock.waitForButton(jid, from, { timeout })
		return tap ? { id: tap.id, text: tap.text, message: tap.message } : { id: null, text: null, message: null }
	}

	sock.sendConfirm = async (jid, { text, yes = 'Yes', no = 'No', footer } = {}, { from, timeout = 30000, quoted } = {}) => {
		const yesId = `confirm_yes_${Date.now()}`
		const noId = `confirm_no_${Date.now()}`
		await sock.sendButtons(
			jid,
			{ text, footer, buttons: [{ id: yesId, text: yes }, { id: noId, text: no }] },
			quoted ? { quoted } : {}
		)
		const tap = await sock.waitForButton(jid, from, { timeout })
		if (!tap) return null
		if (tap.id === yesId) return true
		if (tap.id === noId) return false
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
