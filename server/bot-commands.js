// Penanganan perintah chat WhatsApp untuk bot akun (seperti .menu, .owner,
// .info, .ping). Modul ini sengaja murni tanpa ketergantungan Baileys supaya
// bisa diuji langsung dengan node --test seperti emoji-mode.js dan default-bot.js.

import { normalizeEmojiMode } from './emoji-mode.js';

export const DEFAULT_COMMAND_PREFIXES = ['.'];
export const DEFAULT_COMMAND_COOLDOWN_MS = 2_000;
export const MAX_COMMAND_AGE_MS = 120_000;

const MESSAGE_WRAPPERS = [
  'ephemeralMessage',
  'viewOnceMessage',
  'viewOnceMessageV2',
  'viewOnceMessageV2Extension',
  'documentWithCaptionMessage',
  'editedMessage',
];

const IGNORED_CONTENT_TYPES = new Set([
  'messageContextInfo',
  'senderKeyDistributionMessage',
  'protocolMessage',
  'reactionMessage',
]);

const EMOJI_MODE_LABELS = {
  single: 'Single saja',
  gabung: 'Gabung saja',
  both: 'Single + Gabung',
};

const WORKER_STATUS_LABELS = {
  running: 'Berjalan',
  waiting: 'Menunggu',
  stopped: 'Berhenti',
};

function sanitizeLine(value, maxLength = 80) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function cleanPhoneDigits(value) {
  const digits = String(value ?? '').replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 16 ? digits : '';
}

function safeClockWib(now = new Date()) {
  const zone = 'Asia/Jakarta';
  const hour = Number(new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    hourCycle: 'h23',
  }).format(now));
  const greeting = hour < 5 ? 'Malam' : hour < 11 ? 'Pagi' : hour < 15 ? 'Siang' : hour < 18 ? 'Sore' : 'Malam';
  const date = new Intl.DateTimeFormat('id-ID', {
    weekday: 'long',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: zone,
  }).format(now);
  const time = new Intl.DateTimeFormat('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: zone,
  }).format(now).replace(':', '.');
  return { greeting, date, time: `${time} WIB` };
}

export function formatBotUptime(ms) {
  const totalSeconds = Math.max(0, Math.floor(Number(ms || 0) / 1000));
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  const parts = [];
  if (days) parts.push(`${days} hari`);
  if (hours) parts.push(`${hours} jam`);
  if (minutes) parts.push(`${minutes} mnt`);
  if (!parts.length || (seconds && days === 0 && hours === 0)) parts.push(`${seconds} dtk`);
  return parts.join(' ');
}

export function unwrapMessageContent(message) {
  let content = message?.message || null;
  if (!content || typeof content !== 'object') return null;
  for (let depth = 0; depth < 5; depth += 1) {
    const wrapper = MESSAGE_WRAPPERS.find((key) => content?.[key]?.message);
    if (!wrapper) break;
    content = content[wrapper].message;
  }
  return content && typeof content === 'object' ? content : null;
}

export function shouldHandleIncomingChatMessage(message) {
  const key = message?.key;
  if (!key || typeof key !== 'object') return false;
  if (key.fromMe === true) return false;
  if (!key.id) return false;
  const remoteJid = String(key.remoteJid || '').trim();
  if (!remoteJid) return false;
  if (remoteJid === 'status@broadcast' || remoteJid.endsWith('@broadcast') || remoteJid.endsWith('@newsletter')) {
    return false;
  }
  const content = unwrapMessageContent(message);
  if (!content) return false;
  const contentTypes = Object.keys(content).filter((name) => !IGNORED_CONTENT_TYPES.has(name));
  return contentTypes.length > 0;
}

export function extractMessageText(message) {
  const content = unwrapMessageContent(message);
  if (!content) return '';
  const candidates = [
    content.conversation,
    content.extendedTextMessage?.text,
    content.imageMessage?.caption,
    content.videoMessage?.caption,
    content.documentMessage?.caption,
    content.buttonsResponseMessage?.selectedDisplayText,
    content.buttonsResponseMessage?.selectedButtonId,
    content.listResponseMessage?.singleSelectReply?.selectedRowId,
    content.listResponseMessage?.title,
    content.templateButtonReplyMessage?.selectedDisplayText,
    content.templateButtonReplyMessage?.selectedId,
  ];
  const value = candidates.find((item) => typeof item === 'string' && item.trim().length > 0);
  return value ? value.trim() : '';
}

export function messageTimestampMs(message) {
  const raw = message?.messageTimestamp;
  if (raw == null) return null;
  let seconds = NaN;
  if (typeof raw === 'number' || typeof raw === 'bigint') {
    seconds = Number(raw);
  } else if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    seconds = Number(raw.trim());
  } else if (typeof raw === 'object' && typeof raw.toNumber === 'function') {
    seconds = Number(raw.toNumber());
  } else if (typeof raw === 'object' && Number.isFinite(Number(raw.low))) {
    seconds = Number(raw.low);
  }
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return seconds > 1e12 ? seconds : seconds * 1000;
}

export function isStaleCommandMessage(message, nowMs = Date.now(), maxAgeMs = MAX_COMMAND_AGE_MS) {
  const sentAt = messageTimestampMs(message);
  if (sentAt == null) return false;
  return (nowMs - sentAt) > maxAgeMs;
}

export function parseBotCommand(text, prefixes = DEFAULT_COMMAND_PREFIXES) {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  const prefixList = Array.isArray(prefixes) && prefixes.length ? prefixes : DEFAULT_COMMAND_PREFIXES;
  const prefix = prefixList.find((item) => typeof item === 'string' && item.length > 0 && raw.startsWith(item));
  if (!prefix) return null;
  const body = raw.slice(prefix.length).trim();
  if (!body) return null;
  const parts = body.split(/\s+/);
  const command = parts[0].toLowerCase();
  // Hanya terima nama perintah alfanumerik supaya teks seperti "..." atau ".@" diabaikan.
  if (!/^[a-z][a-z0-9_-]{0,23}$/.test(command)) return null;
  return {
    prefix,
    command,
    args: parts.slice(1),
    raw,
  };
}

export function createCommandCooldown(windowMs = DEFAULT_COMMAND_COOLDOWN_MS, maxEntries = 2000) {
  const lastSeen = new Map();
  return {
    allow(key, now = Date.now()) {
      const normalizedKey = String(key || '');
      if (!normalizedKey) return true;
      const previous = lastSeen.get(normalizedKey);
      if (previous != null && (now - previous) < windowMs) return false;
      lastSeen.set(normalizedKey, now);
      if (lastSeen.size > maxEntries) {
        const cutoff = now - windowMs;
        for (const [entryKey, timestamp] of lastSeen) {
          if (timestamp <= cutoff || lastSeen.size > maxEntries) {
            lastSeen.delete(entryKey);
          } else {
            break;
          }
        }
      }
      return true;
    },
  };
}

function resolveCommandName(command) {
  const normalized = String(command || '').toLowerCase();
  if (['menu', 'help', 'list', 'cmd', 'command'].includes(normalized)) return 'menu';
  if (['owner', 'admin', 'creator', 'dev', 'developer', 'pemilik'].includes(normalized)) return 'owner';
  if (['info', 'status', 'bot', 'runtime'].includes(normalized)) return 'info';
  if (['ping', 'p', 'cek', 'speed'].includes(normalized)) return 'ping';
  return null;
}

function formatModeLabel(mode) {
  if (mode === 'readonly_readsw') return 'Read Only + ReadSW';
  if (mode === 'readonly') return 'Read Only';
  if (mode === 'online24') return 'Online 24 Jam';
  return 'Tidak aktif';
}

export function buildBotCommandReply(parsed, context = {}) {
  if (!parsed || typeof parsed !== 'object') return null;
  const canonical = resolveCommandName(parsed.command);
  if (!canonical) return null;

  const prefix = parsed.prefix || '.';
  const now = context.now instanceof Date ? context.now : new Date();
  const clock = safeClockWib(now);
  const owner = context.owner && typeof context.owner === 'object' ? context.owner : {};
  const botLabel = sanitizeLine(context.botLabel || owner.botLabel || 'Bot saya', 40) || 'Bot saya';
  const senderName = sanitizeLine(context.senderName || 'Kak', 40) || 'Kak';
  const modeLabel = formatModeLabel(context.mode);
  const workerStatus = WORKER_STATUS_LABELS[context.workerStatus] || 'Berjalan';
  const emojiModeLabel = EMOJI_MODE_LABELS[normalizeEmojiMode(context.emojiMode)] || 'Single + Gabung';
  const uptimeText = formatBotUptime(context.uptimeMs);
  const online24Text = context.online24 === true ? 'Aktif' : 'Nonaktif';

  if (canonical === 'menu') {
    const reactionText = context.autoReaction === true ? 'Aktif' : 'Nonaktif';
    const text = [
      `Halo *${senderName}*, selamat ${clock.greeting}!`,
      `Saya *${botLabel}* — bot aktif dan siap membantu.`,
      '',
      '*STATUS BOT*',
      `• Status: ${workerStatus}`,
      `• Mode: ${modeLabel}`,
      `• Reaksi Story: ${reactionText}`,
      `• Online 24 Jam: ${online24Text}`,
      `• Uptime: ${uptimeText}`,
      '',
      '*DAFTAR MENU*',
      `• *${prefix}menu* — Menampilkan daftar perintah bot`,
      `• *${prefix}owner* — Menampilkan info admin & pemilik bot`,
      `• *${prefix}info* — Melihat detail status & pengaturan bot`,
      `• *${prefix}ping* — Cek respons & uptime bot`,
      '',
      `Ketik salah satu perintah di atas (contoh: *${prefix}owner*).`,
      `_${clock.date} · ${clock.time}_`,
    ].join('\n');
    return { command: canonical, text };
  }

  if (canonical === 'owner') {
    const botOwnerName = sanitizeLine(owner.botOwnerName || 'Pemilik Bot', 48);
    const botOwnerRole = sanitizeLine(owner.botOwnerRole || '', 24);
    const botNumber = cleanPhoneDigits(owner.botNumber || context.botNumber);
    const adminName = sanitizeLine(owner.adminName || 'Admin Bot', 48);
    const adminUsername = sanitizeLine(owner.adminUsername || '', 32);
    const developerName = sanitizeLine(owner.developerName || '', 48);
    const whatsappDigits = cleanPhoneDigits(owner.whatsappNumber);
    const whatsappUrl = String(owner.whatsappUrl || (whatsappDigits ? `https://wa.me/${whatsappDigits}` : '')).trim();
    const telegramUrl = String(owner.telegramUrl || '').trim();
    const facebookUrl = String(owner.facebookUrl || '').trim();

    const lines = [
      `*INFO ADMIN & PEMILIK BOT*`,
      '',
      '*Pemilik Bot (Akun Ini)*',
      `• Nama: ${botOwnerName}${botOwnerRole ? ` (${botOwnerRole})` : ''}`,
      `• Bot: ${botLabel}`,
    ];
    if (botNumber) lines.push(`• Nomor Bot: https://wa.me/${botNumber}`);

    lines.push('', '*Admin / Pengelola Panel*');
    lines.push(`• Nama: ${adminName}${adminUsername ? ` (@${adminUsername})` : ''}`);
    if (developerName && developerName.toLowerCase() !== adminName.toLowerCase()) {
      lines.push(`• Developer: ${developerName}`);
    }
    if (whatsappUrl) lines.push(`• WhatsApp: ${whatsappUrl}`);
    if (telegramUrl) lines.push(`• Telegram: ${telegramUrl}`);
    if (facebookUrl) lines.push(`• Facebook: ${facebookUrl}`);

    lines.push(
      '',
      '_Catatan: Jangan pernah membagikan kata sandi atau kode pairing kepada siapa pun._',
      `Ketik *${prefix}menu* untuk kembali ke daftar perintah.`,
    );
    return { command: canonical, text: lines.join('\n') };
  }

  if (canonical === 'info') {
    const reactionText = context.autoReaction === true ? 'Aktif' : 'Nonaktif';
    const minDelay = Number.isInteger(context.delayMinSeconds) ? context.delayMinSeconds : 1;
    const maxDelay = Number.isInteger(context.delayMaxSeconds) ? context.delayMaxSeconds : 20;
    const text = [
      `*INFO & STATUS BOT*`,
      '',
      `• Nama Bot: ${botLabel}`,
      `• Status Worker: ${workerStatus}`,
      `• Mode: ${modeLabel}`,
      `• Reaksi Story: ${reactionText}`,
      `• Mode Emoji: ${emojiModeLabel}`,
      `• Delay Story: ${minDelay}–${maxDelay} detik`,
      `• Online 24 Jam: ${online24Text}`,
      `• Uptime: ${uptimeText}`,
      `• Waktu Server: ${clock.date} · ${clock.time}`,
      '',
      `Ketik *${prefix}menu* untuk melihat daftar perintah.`,
    ].join('\n');
    return { command: canonical, text };
  }

  if (canonical === 'ping') {
    const rawLatency = Number(context.latencyMs);
    const latencyText = Number.isFinite(rawLatency) && rawLatency >= 0 ? `${Math.round(rawLatency)} ms` : 'Aktif';
    const text = [
      `*Pong!* Bot aktif & siap merespons.`,
      `• Respons: ${latencyText}`,
      `• Uptime: ${uptimeText}`,
      `• Mode: ${modeLabel}`,
      `• Waktu: ${clock.time}`,
    ].join('\n');
    return { command: canonical, text };
  }

  return null;
}
