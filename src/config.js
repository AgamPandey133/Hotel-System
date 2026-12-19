import fs from 'node:fs';
import path from 'node:path';

/**
 * Load key=value pairs from a local .env file without external dependencies.
 */
export function loadEnv(envPath = path.resolve(process.cwd(), '.env')) {
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadEnv();

export const CONFIG = {
  apiBase: (process.env.HOTEL_API_BASE || 'https://ai-interview.azzurrohotels.com/api/hotel/v1').replace(/\/+$/, ''),
  apiKey: process.env.HOTEL_API_KEY || '',
  maxRequestsPerSecond: 4, // Stay safely below the 5 req/s API limit
  minRequestIntervalMs: 260,
  pollIntervalMs: 2500,
  bookingsRefreshIntervalMs: 8000,
  roomsRefreshIntervalMs: 6000,
  maxCleaners: 2,
  maxRepairers: 1,
  cleaningDurationMin: 30,
  cleaningSlaMin: 240,
  repairDurationMin: 45,
  repairSlaMin: 120,
  replySlaMin: 120,
  safetyReplySlaMin: 30,
  arrivalWaitLimitMin: 30,
};

export const ROOM_TYPE_RANK = {
  single: 1,
  double: 2,
  family: 3,
};

export function inferRoomType(roomNumber) {
  const num = Number(roomNumber);
  const lastDigit = num % 10;
  if (lastDigit === 1 || lastDigit === 2) return 'single';
  if (lastDigit === 3 || lastDigit === 4) return 'double';
  if (lastDigit === 5) return 'family';
  return 'single';
}

export function inferRoomFloor(roomNumber) {
  return Math.floor(Number(roomNumber) / 100);
}

/**
 * Parse hotel_time (e.g. "08:35", "2026-01-01T08:35:00Z", "08:35:00") into minutes since 00:00.
 * Returns null if unparseable.
 */
export function parseHotelMinutes(hotelTime) {
  if (hotelTime == null) return null;
  if (typeof hotelTime === 'number') return hotelTime;
  const str = String(hotelTime).trim();
  const match = str.match(/(\d{1,2}):(\d{2})/);
  if (!match) return null;
  const hours = Number(match[1]);
  const mins = Number(match[2]);
  if (Number.isNaN(hours) || Number.isNaN(mins)) return null;
  return hours * 60 + mins;
}

export function formatMinutes(totalMinutes) {
  if (totalMinutes == null) return '??:??';
  const mins = Math.max(0, Math.round(totalMinutes));
  const h = Math.floor(mins / 60) % 24;
  const m = mins % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}
