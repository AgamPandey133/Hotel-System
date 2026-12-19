import { inferRoomFloor, inferRoomType, parseHotelMinutes } from './config.js';

/**
 * Maintains the live operational state of the hotel by combining:
 * - /rooms snapshots (authoritative for occupied_by, clean, cleaner_inside)
 * - /bookings snapshots (hourly, can lag behind events)
 * - /events stream (real-time bookings, arrivals, checkouts, messages, cleaning/repair finishes, notices)
 */
export class HotelState {
  constructor() {
    this.hotelTime = null;
    this.hotelMinutes = null;
    this.dayFinished = false;
    this.lastEventCursor = 0;

    this.rooms = new Map(); // roomNum (number) -> room state
    this.bookings = new Map(); // booking_id -> booking state
    this.messages = new Map(); // message_id -> message state
    this.notices = []; // { event_id, occurred_at, text }

    this.cleaningActive = new Set(); // roomNum currently being cleaned
    this.repairActive = new Set(); // roomNum currently being repaired
    this.repairBusyUntilMin = null;
    this.repairQueue = new Map(); // roomNum -> { room, requestedAtMin, reason, bookingId }
    this.pendingRepairBookings = new Map(); // booking_id -> reason
    this.blockedRooms = new Map(); // roomNum -> { untilMin: number | null, reason: string }
    this.maxCleanersOverride = null;
    this.needsBookingsRefresh = false;
    this.needsRoomsRefresh = false;
    this.lastBookingsSignature = '';
    this.seenEventIds = new Set();
  }

  blockRoom(roomNum, { untilMin = null, reason = 'manual' } = {}) {
    this.blockedRooms.set(Number(roomNum), { untilMin, reason });
  }

  unblockRoom(roomNum) {
    this.blockedRooms.delete(Number(roomNum));
  }

  isRoomBlocked(roomNum) {
    const entry = this.blockedRooms.get(Number(roomNum));
    if (!entry) return false;
    if (entry.untilMin != null && this.hotelMinutes != null && this.hotelMinutes >= entry.untilMin) {
      this.blockedRooms.delete(Number(roomNum));
      return false;
    }
    return true;
  }

  updateTime(hotelTime) {
    if (!hotelTime) return;
    this.hotelTime = hotelTime;
    const mins = parseHotelMinutes(hotelTime);
    if (mins !== null) {
      this.hotelMinutes = mins;
    }
  }

  syncRooms(roomsResponse) {
    if (roomsResponse?.hotel_time) {
      this.updateTime(roomsResponse.hotel_time);
    }
    const list = Array.isArray(roomsResponse)
      ? roomsResponse
      : roomsResponse?.rooms || [];

    for (const r of list) {
      const num = Number(r.room);
      const prev = this.rooms.get(num) || {
        room: num,
        floor: r.floor ?? inferRoomFloor(num),
        type: r.type || inferRoomType(num),
        dirtySinceMin: null,
      };

      const isClean = Boolean(r.clean);
      const cleanerInside = Boolean(r.cleaner_inside);

      let dirtySinceMin = prev.dirtySinceMin;
      if (!isClean && dirtySinceMin === null) {
        dirtySinceMin = this.hotelMinutes ?? 0;
      } else if (isClean) {
        dirtySinceMin = null;
      }

      if (cleanerInside) {
        this.cleaningActive.add(num);
      } else if (isClean) {
        this.cleaningActive.delete(num);
      }

      this.rooms.set(num, {
        ...prev,
        room: num,
        floor: r.floor ?? prev.floor,
        type: r.type || prev.type,
        occupied_by: r.occupied_by ?? null,
        clean: isClean,
        cleaner_inside: cleanerInside,
        dirtySinceMin,
      });

      // Keep booking state in sync with live room occupancy
      if (r.occupied_by) {
        const occBooking = this.bookings.get(r.occupied_by);
        if (occBooking) {
          occBooking.status = 'in_house';
          occBooking.room = num;
          occBooking._verifiedEmptyAfterAssign = false;
        }
        if (this.pendingRepairBookings.has(r.occupied_by)) {
          const reason = this.pendingRepairBookings.get(r.occupied_by);
          this.pendingRepairBookings.delete(r.occupied_by);
          this.queueRepair(num, reason, r.occupied_by);
        }
      }
    }

    // Verify if any arrived guest assigned >= 12 hotel minutes ago is still NOT in occupied_by
    if (this.hotelMinutes != null) {
      for (const b of this.bookings.values()) {
        if ((b.status || '').toLowerCase() !== 'arrived' || b.room == null) continue;
        if (b.assignedAtMin == null || this.hotelMinutes - b.assignedAtMin < 12) continue;
        const rm = this.rooms.get(Number(b.room));
        if (rm && rm.occupied_by == null) {
          b._verifiedEmptyAfterAssign = true;
        }
      }
    }
  }

  syncBookings(bookingsResponse) {
    if (bookingsResponse?.hotel_time) {
      this.updateTime(bookingsResponse.hotel_time);
    }
    const list = Array.isArray(bookingsResponse)
      ? bookingsResponse
      : bookingsResponse?.bookings ||
        bookingsResponse?.items ||
        bookingsResponse?.data ||
        [];

    const sig = `${Object.keys(bookingsResponse || {}).join(',')}:${list.map((b) => `${b.booking_id}:${b.status}`).join('|')}`;
    const changed = sig !== this.lastBookingsSignature;
    this.lastBookingsSignature = sig;

    for (const b of list) {
      const id = b.booking_id;
      if (!id) continue;
      const existing = this.bookings.get(id);

      // Do not let a stale hourly /bookings report undo real-time event states
      if (existing) {
        const merged = {
          ...b,
          ...existing,
          // Always pick up any missing metadata from report
          guest: b.guest ?? existing.guest,
          room_type: b.room_type ?? existing.room_type,
          children: b.children ?? existing.children ?? 0,
          step_free: b.step_free ?? existing.step_free ?? false,
          nights: b.nights ?? existing.nights ?? 1,
          comment: b.comment ?? existing.comment ?? '',
          arrival_time: b.arrival_time ?? existing.arrival_time ?? null,
          checkout_due: b.checkout_due ?? existing.checkout_due ?? null,
        };

        // Keep terminal/live statuses, but allow /bookings to promote arrived -> in_house
        const prevSt = (existing.status || '').toLowerCase();
        const reportSt = (b.status || '').toLowerCase();
        if (!existing._eventStatus) {
          merged.status = b.status ?? existing.status;
        } else if (
          prevSt === 'arrived' &&
          (reportSt === 'in_house' || reportSt === 'checked_in' || reportSt === 'checked_out')
        ) {
          merged.status = b.status;
        }
        if (existing.room == null && b.room != null) {
          merged.room = Number(b.room);
        }
        this.bookings.set(id, merged);
      } else {
        this.bookings.set(id, {
          ...b,
          room: b.room != null ? Number(b.room) : null,
          children: b.children ?? 0,
          step_free: Boolean(b.step_free),
          comment: b.comment || '',
          _eventStatus: false,
          arrivedAtMin: b.status === 'checked_in' ? (this.hotelMinutes ?? 0) : null,
        });
      }
    }

    return {
      changed,
      count: list.length,
      keys: Object.keys(bookingsResponse || {}),
      ids: list.map((b) => b.booking_id),
    };
  }

  /**
   * Apply a batch of events from GET /events?after=...
   * Returns newly discovered { notices, newMessages, arrivedBookings, debugEvents }.
   */
  applyEvents(eventsResponse) {
    if (eventsResponse?.hotel_time) {
      this.updateTime(eventsResponse.hotel_time);
    }
    const events = Array.isArray(eventsResponse)
      ? eventsResponse
      : eventsResponse?.events || [];

    if (eventsResponse?.next != null) {
      this.lastEventCursor = eventsResponse.next;
    } else if (events.length > 0) {
      const lastId = events[events.length - 1].event_id;
      if (lastId != null) this.lastEventCursor = lastId;
    }

    const summary = {
      notices: [],
      newMessages: [],
      arrivedBookings: [],
      debugEvents: [],
    };

    for (const ev of events) {
      if (ev.event_id != null) {
        if (this.seenEventIds.has(ev.event_id)) continue;
        this.seenEventIds.add(ev.event_id);
      }
      const occurredMin = parseHotelMinutes(ev.occurred_at) ?? this.hotelMinutes;
      const rawData = ev.data || {};
      const data =
        rawData.booking && typeof rawData.booking === 'object'
          ? { ...rawData, ...rawData.booking }
          : rawData;

      switch (ev.type) {
        case 'booking.created': {
          const id = data.booking_id;
          if (!id) break;
          const prev = this.bookings.get(id) || {};
          const roomType = data.room_type ?? data.type ?? prev.room_type;
          const merged = {
            ...prev,
            ...data,
            booking_id: id,
            room_type: roomType,
            room: data.room != null ? Number(data.room) : (prev.room ?? null),
            status: data.status || prev.status || 'confirmed',
            children: data.children ?? prev.children ?? 0,
            step_free: data.step_free !== undefined ? Boolean(data.step_free) : prev.step_free,
            comment: data.comment ?? prev.comment ?? '',
            _eventStatus: true,
          };
          if (!merged.room_type) this.needsBookingsRefresh = true;
          this.bookings.set(id, merged);
          summary.debugEvents.push(`CREATED ${id}: ${JSON.stringify(rawData).slice(0, 180)}`);
          break;
        }

        case 'booking.changed': {
          const id = data.booking_id;
          if (!id) break;
          const prev = this.bookings.get(id) || { booking_id: id };
          const changes = data.changes && typeof data.changes === 'object' ? data.changes : data;
          const updated = {
            ...prev,
            ...changes,
            booking_id: id,
          };
          if (changes.room !== undefined) {
            updated.room = changes.room != null ? Number(changes.room) : null;
          }
          if (changes.step_free !== undefined) {
            updated.step_free = Boolean(changes.step_free);
          }
          this.bookings.set(id, updated);
          summary.debugEvents.push(`CHANGED ${id}: ${JSON.stringify(rawData).slice(0, 180)}`);
          break;
        }

        case 'booking.cancelled': {
          const id = data.booking_id;
          if (!id) break;
          const prev = this.bookings.get(id) || { booking_id: id };
          this.bookings.set(id, {
            ...prev,
            status: 'cancelled',
            room: null,
            _eventStatus: true,
          });
          break;
        }

        case 'guest.arrived': {
          const id = data.booking_id;
          if (!id) break;
          const prev = this.bookings.get(id) || { booking_id: id };
          const isRepeatArrival = prev.status === 'arrived' && prev.room != null;
          const rejected = new Set(prev._rejectedRooms || []);
          if (isRepeatArrival) {
            rejected.add(Number(prev.room));
          }
          const updated = {
            ...prev,
            ...data,
            booking_id: id,
            status: 'arrived',
            arrivedAtMin: prev.arrivedAtMin ?? occurredMin ?? this.hotelMinutes,
            _rejectedRooms: Array.from(rejected),
            room: isRepeatArrival ? null : (data.room != null ? Number(data.room) : prev.room ?? null),
            _eventStatus: true,
          };
          if (!updated.room_type) this.needsBookingsRefresh = true;
          this.bookings.set(id, updated);
          summary.arrivedBookings.push(updated);
          break;
        }

        case 'guest.checked_out': {
          const id = data.booking_id;
          const roomNum = data.room != null ? Number(data.room) : null;
          if (id) {
            const prev = this.bookings.get(id) || { booking_id: id };
            this.bookings.set(id, {
              ...prev,
              status: 'checked_out',
              _eventStatus: true,
            });
          }
          if (roomNum != null) {
            const r = this.rooms.get(roomNum) || {
              room: roomNum,
              floor: inferRoomFloor(roomNum),
              type: inferRoomType(roomNum),
            };
            r.occupied_by = null;
            r.clean = false;
            r.dirtySinceMin = r.dirtySinceMin ?? occurredMin ?? this.hotelMinutes;
            this.rooms.set(roomNum, r);
          }
          break;
        }

        case 'message.received': {
          const msgId = data.message_id;
          if (!msgId) break;
          if (!this.messages.has(msgId)) {
            const msg = {
              message_id: msgId,
              booking_id: data.booking_id || null,
              text: data.text || '',
              occurred_at: ev.occurred_at,
              receivedMin: occurredMin ?? this.hotelMinutes ?? 0,
              replied: false,
              replyPayload: null,
            };
            this.messages.set(msgId, msg);
            summary.newMessages.push(msg);
          }
          break;
        }

        case 'cleaning.finished': {
          const roomNum = Number(data.room);
          if (!Number.isNaN(roomNum)) {
            this.cleaningActive.delete(roomNum);
            const r = this.rooms.get(roomNum);
            if (r) {
              r.clean = true;
              r.cleaner_inside = false;
              r.dirtySinceMin = null;
            }
          }
          break;
        }

        case 'repair.finished': {
          const roomNum = Number(data.room);
          if (!Number.isNaN(roomNum)) {
            this.repairActive.delete(roomNum);
            this.repairQueue.delete(roomNum);
          }
          break;
        }

        case 'notice': {
          const notice = {
            event_id: ev.event_id,
            occurred_at: ev.occurred_at,
            text: data.text || JSON.stringify(data),
          };
          this.notices.push(notice);
          summary.notices.push(notice);
          break;
        }

        default:
          break;
      }
    }

    return summary;
  }

  markAssigned(bookingId, roomNum) {
    const b = this.bookings.get(bookingId);
    if (b) {
      b.room = Number(roomNum);
      b.assignedAtMin = this.hotelMinutes ?? 0;
      b._verifiedEmptyAfterAssign = false;
      this.needsRoomsRefresh = true;
    }
    if (this.pendingRepairBookings.has(bookingId)) {
      const reason = this.pendingRepairBookings.get(bookingId);
      this.pendingRepairBookings.delete(bookingId);
      this.queueRepair(Number(roomNum), reason, bookingId);
    }
  }

  markCleaningStarted(roomNum) {
    this.cleaningActive.add(Number(roomNum));
    const r = this.rooms.get(Number(roomNum));
    if (r) r.cleaner_inside = true;
  }

  queueRepair(roomNum, reason, bookingId = null) {
    const num = Number(roomNum);
    if (Number.isNaN(num)) return;
    if (this.repairActive.has(num) || this.repairQueue.has(num)) return;
    this.repairQueue.set(num, {
      room: num,
      requestedAtMin: this.hotelMinutes ?? 0,
      reason,
      bookingId,
    });
  }

  markRepairStarted(roomNum) {
    const num = Number(roomNum);
    this.repairQueue.delete(num);
    this.repairActive.add(num);
  }

  markReplied(messageId, payload) {
    const msg = this.messages.get(messageId);
    if (msg) {
      msg.replied = true;
      msg.replyPayload = payload;
    }
  }
}
