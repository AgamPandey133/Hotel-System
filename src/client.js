import { CONFIG } from './config.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Rate-limited HTTP client for the Azzurro Hotels API.
 * Enforces <= 4 requests/sec via a serialized queue + minimum spacing,
 * and retries transient 429 / 5xx / network errors.
 */
export class HotelClient {
  constructor({
    apiBase = CONFIG.apiBase,
    apiKey = CONFIG.apiKey,
    minIntervalMs = CONFIG.minRequestIntervalMs,
    fetchImpl = globalThis.fetch,
    maxRetries = 3,
  } = {}) {
    if (!apiKey) {
      throw new Error('HOTEL_API_KEY is missing. Set it in .env or environment variables.');
    }
    this.apiBase = apiBase.replace(/\/+$/, '');
    this.apiKey = apiKey;
    this.minIntervalMs = minIntervalMs;
    this.fetchImpl = fetchImpl;
    this.maxRetries = maxRetries;
    this._lastRequestAt = 0;
    this._queue = Promise.resolve();
  }

  _enqueue(fn) {
    const run = this._queue.then(fn, fn);
    this._queue = run.catch(() => {});
    return run;
  }

  async request(method, endpoint, body = null) {
    return this._enqueue(async () => {
      const url = `${this.apiBase}${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`;
      let attempt = 0;

      while (true) {
        attempt += 1;
        const now = Date.now();
        const waitMs = this.minIntervalMs - (now - this._lastRequestAt);
        if (waitMs > 0) {
          await sleep(waitMs);
        }
        this._lastRequestAt = Date.now();

        const options = {
          method,
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            Accept: 'application/json',
          },
        };

        if (body !== null) {
          options.headers['Content-Type'] = 'application/json';
          options.body = JSON.stringify(body);
        }

        let res;
        try {
          res = await this.fetchImpl(url, options);
        } catch (err) {
          if (attempt <= this.maxRetries) {
            await sleep(350 * attempt);
            continue;
          }
          throw new Error(`Network error calling ${method} ${endpoint}: ${err.message}`);
        }

        const text = await res.text();
        let data;
        try {
          data = text ? JSON.parse(text) : {};
        } catch {
          data = { raw: text };
        }

        if (res.status === 429 || res.status >= 500) {
          if (attempt <= this.maxRetries) {
            const backoff = res.status === 429 ? 800 * attempt : 400 * attempt;
            await sleep(backoff);
            continue;
          }
        }

        if (!res.ok) {
          const msg = data?.error || data?.message || text || `HTTP ${res.status}`;
          const error = new Error(`API ${method} ${endpoint} failed (${res.status}): ${msg}`);
          error.status = res.status;
          error.data = data;
          throw error;
        }

        return data;
      }
    });
  }

  getStatus() {
    return this.request('GET', '/status');
  }

  getRooms() {
    return this.request('GET', '/rooms');
  }

  getBookings(page = null) {
    if (page != null) {
      return this.request('GET', `/bookings?page=${encodeURIComponent(page)}`);
    }
    return this.request('GET', '/bookings');
  }

  /**
   * Fetch all pages of /bookings (e.g. when API returns { page, pages, bookings }).
   */
  async getAllBookings() {
    const first = await this.getBookings();
    if (Array.isArray(first)) return first;

    const all = [...(first?.bookings || first?.items || first?.data || [])];
    const totalPages = Number(first?.pages || 1);
    for (let p = 2; p <= totalPages; p++) {
      const next = await this.getBookings(p);
      const list = Array.isArray(next)
        ? next
        : next?.bookings || next?.items || next?.data || [];
      all.push(...list);
    }

    return {
      ...first,
      bookings: all,
    };
  }

  getEvents(after = 0) {
    return this.request('GET', `/events?after=${encodeURIComponent(after)}`);
  }

  assignRoom(bookingId, room) {
    return this.request('POST', '/assign', {
      booking_id: bookingId,
      room: Number(room),
    });
  }

  cleanRoom(room) {
    return this.request('POST', '/clean', {
      room: Number(room),
    });
  }

  repairRoom(room) {
    return this.request('POST', '/repair', {
      room: Number(room),
    });
  }

  replyMessage(messageId, { text, topics, escalate }) {
    return this.request('POST', '/reply', {
      message_id: messageId,
      text,
      topics,
      escalate: Boolean(escalate),
    });
  }
}
