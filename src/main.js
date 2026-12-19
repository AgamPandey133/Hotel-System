import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';
import { CONFIG, formatMinutes, parseHotelMinutes } from './config.js';
import { HotelClient } from './client.js';
import { HotelState } from './state.js';
import { planAssignments, planCleanings, planRepairs } from './planner.js';
import { analyzeMessage } from './messenger.js';
import { handleNoticeAutomatically } from './noticeHandler.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class HotelController {
  constructor({ client, state = new HotelState(), logDir = path.resolve(process.cwd(), 'logs') } = {}) {
    this.client = client;
    this.state = state;
    this.logDir = logDir;
    this.paused = false;
    this.lastBookingsFetchAt = 0;
    this.lastRoomsFetchAt = 0;

    fs.mkdirSync(this.logDir, { recursive: true });
    this.eventsLogPath = path.join(this.logDir, 'events.log');
    this.noticesLogPath = path.join(this.logDir, 'notices.log');
  }

  log(msg) {
    const t = this.state.hotelTime || formatMinutes(this.state.hotelMinutes);
    const line = `[${t}] ${msg}`;
    console.log(line);
    fs.appendFileSync(this.eventsLogPath, line + '\n');
  }

  alertNotice(notice) {
    const banner = [
      '',
      '========================================================================',
      `!!! HOTEL NOTICE RECEIVED AT ${notice.occurred_at || this.state.hotelTime} !!!`,
      notice.text,
      '========================================================================',
      '',
    ].join('\n');
    console.log(banner);
    fs.appendFileSync(this.noticesLogPath, banner + '\n');
  }

  async syncAll({ forceBookings = false, forceRooms = false } = {}) {
    const now = Date.now();

    const status = await this.client.getStatus();
    if (status?.hotel_time) this.state.updateTime(status.hotel_time);
    if (status?.finished || status?.day_finished || status?.status === 'finished') {
      this.state.dayFinished = true;
    }

    if (forceRooms || this.state.needsRoomsRefresh || now - this.lastRoomsFetchAt >= CONFIG.roomsRefreshIntervalMs) {
      this.state.needsRoomsRefresh = false;
      const rooms = await this.client.getRooms();
      this.state.syncRooms(rooms);
      this.lastRoomsFetchAt = now;
    }

    if (forceBookings || now - this.lastBookingsFetchAt >= CONFIG.bookingsRefreshIntervalMs) {
      const bookings = await (this.client.getAllBookings
        ? this.client.getAllBookings()
        : this.client.getBookings());
      const bInfo = this.state.syncBookings(bookings);
      if (bInfo?.changed) {
        this.log(`BOOKINGS SYNC (${bInfo.count}, keys=[${bInfo.keys.join(',')}]): [${bInfo.ids.join(',')}]`);
      }
      this.lastBookingsFetchAt = now;
    }

    // Drain events in batches of up to 50
    while (true) {
      const prevCursor = this.state.lastEventCursor;
      const evResp = await this.client.getEvents(prevCursor);
      const events = Array.isArray(evResp) ? evResp : evResp?.events || [];
      const summary = this.state.applyEvents(evResp);
      if (events.length > 0) {
        this.log(`EVENTS (${prevCursor}->${this.state.lastEventCursor}, n=${events.length}): types=[${events.map((e) => `${e.event_id}:${e.type}`).join(',')}]`);
      }

      for (const n of summary.notices) {
        this.alertNotice(n);
        const actions = handleNoticeAutomatically(n, this.state);
        if (actions.length > 0) {
          this.log(`NOTICE AUTO-HANDLED: ${actions.join(' | ')}`);
        }
      }
      for (const dbg of summary.debugEvents || []) {
        this.log(dbg);
      }
      for (const msg of summary.newMessages || []) {
        this.log(`MSG ${msg.message_id} (${msg.booking_id || 'no-booking'}): ${JSON.stringify(msg.text)}`);
      }
      for (const arr of summary.arrivedBookings) {
        this.log(`ARRIVED: ${arr.booking_id} (${arr.guest || 'Guest'}, ${arr.room_type}, step_free=${arr.step_free})`);
      }

      if (events.length < 50) break;
    }

    // After an initial full event drain, re-sync /rooms so old checkout events don't override current room state
    if (forceRooms) {
      const freshRooms = await this.client.getRooms();
      this.state.syncRooms(freshRooms);
      this.lastRoomsFetchAt = Date.now();
    }

    if (this.state.needsBookingsRefresh) {
      this.state.needsBookingsRefresh = false;
      const bookings = await (this.client.getAllBookings
        ? this.client.getAllBookings()
        : this.client.getBookings());
      const bInfo = this.state.syncBookings(bookings);
      if (bInfo?.changed) {
        this.log(`BOOKINGS SYNC (${bInfo.count}, keys=[${bInfo.keys.join(',')}]): [${bInfo.ids.join(',')}]`);
      }
      this.lastBookingsFetchAt = Date.now();
    }
  }

  async processMessages() {
    for (const msg of this.state.messages.values()) {
      if (msg.replied) continue;
      const booking = msg.booking_id ? this.state.bookings.get(msg.booking_id) : null;
      const analysis = analyzeMessage(msg, booking);

      if (analysis.needsRepair) {
        let targetRoom = booking?.room ?? null;
        if (targetRoom == null && msg.booking_id) {
          for (const r of this.state.rooms.values()) {
            if (r.occupied_by === msg.booking_id) {
              targetRoom = r.room;
              break;
            }
          }
        }
        if (targetRoom == null) {
          const rmMatch = (msg.text || '').match(/\b([1-4]0[1-5])\b/);
          if (rmMatch) targetRoom = Number(rmMatch[1]);
        }
        if (targetRoom != null) {
          this.state.queueRepair(targetRoom, msg.text, msg.booking_id);
          this.log(`REPAIR QUEUED: Room ${targetRoom} (reported by ${msg.booking_id || msg.message_id})`);
        } else if (msg.booking_id) {
          this.state.pendingRepairBookings.set(msg.booking_id, msg.text);
          this.log(`REPAIR PENDING: ${msg.message_id} (${msg.booking_id}) waiting for room assignment`);
        } else {
          this.log(`REPAIR NOTE: ${msg.message_id} needs repair but room is unknown`);
        }
      }

      const payload = {
        text: analysis.replyText,
        topics: analysis.topics,
        escalate: analysis.escalate,
      };

      try {
        await this.client.replyMessage(msg.message_id, payload);
        this.state.markReplied(msg.message_id, payload);
        this.log(
          `REPLIED: ${msg.message_id} topics=[${payload.topics.join(',')}] escalate=${payload.escalate}`
        );
      } catch (err) {
        if (err.status === 409) {
          this.state.markReplied(msg.message_id, { alreadyReplied: true });
          this.log(`REPLIED (already answered): ${msg.message_id}`);
        } else {
          this.log(`ERROR replying to ${msg.message_id}: ${err.message}`);
        }
      }
    }
  }

  async processOperations() {
    // 1. Room assignments first (arrived guests & notice evacuations, then pre-assigns)
    const assignments = planAssignments(this.state);
    for (const a of assignments) {
      try {
        await this.client.assignRoom(a.booking_id, a.room);
        this.state.markAssigned(a.booking_id, a.room);
        this.log(`ASSIGNED: ${a.booking_id} -> Room ${a.room} (${a.reason})`);
      } catch (err) {
        this.log(`ERROR assigning ${a.booking_id} -> Room ${a.room}: ${err.message}`);
      }
    }

    // 2. Repairs (max 1 concurrent)
    const repairs = planRepairs(this.state);
    for (const job of repairs) {
      try {
        await this.client.repairRoom(job.room);
        this.state.markRepairStarted(job.room);
        this.state.repairBusyUntilMin = null;
        this.log(`REPAIR STARTED: Room ${job.room}`);
      } catch (err) {
        const busyMatch = err.message.match(/busy until (\d{1,2}:\d{2})/i);
        if (err.status === 409 && busyMatch) {
          this.state.repairBusyUntilMin = parseHotelMinutes(busyMatch[1]);
          this.log(`REPAIR DEFERRED: repair person busy until ${busyMatch[1]}`);
        } else {
          this.log(`ERROR starting repair on room ${job.room}: ${err.message}`);
        }
      }
    }

    // 3. Cleanings (max 2 concurrent, never occupied or assigned to arrived/in_house)
    const cleanings = planCleanings(this.state);
    for (const roomNum of cleanings) {
      try {
        await this.client.cleanRoom(roomNum);
        this.state.markCleaningStarted(roomNum);
        this.log(`CLEANING STARTED: Room ${roomNum}`);
      } catch (err) {
        if (err.status === 409 && /already in that room/i.test(err.message)) {
          this.state.markCleaningStarted(roomNum);
        } else {
          this.log(`ERROR starting cleaning on room ${roomNum}: ${err.message}`);
        }
      }
    }
  }

  async step({ forceBookings = false, forceRooms = false } = {}) {
    await this.syncAll({ forceBookings, forceRooms });
    if (this.state.dayFinished) return false;
    if (!this.paused) {
      await this.processMessages();
      await this.processOperations();
    }
    return true;
  }

  printStatus() {
    const rooms = Array.from(this.state.rooms.values());
    const cleanFree = rooms.filter((r) => r.clean && !r.occupied_by && !r.cleaner_inside).length;
    const dirty = rooms.filter((r) => !r.clean).length;
    const occupied = rooms.filter((r) => r.occupied_by != null).length;
    const pendingMsgs = Array.from(this.state.messages.values()).filter((m) => !m.replied).length;

    console.log(
      `\n--- STATUS @ ${this.state.hotelTime || '??:??'} | paused=${this.paused} | finished=${this.state.dayFinished} ---`
    );
    console.log(
      `Rooms: ${rooms.length} total | ${occupied} occupied | ${cleanFree} clean+free | ${dirty} dirty | cleaners=${this.state.cleaningActive.size}/2 | repair=${this.state.repairActive.size}/1`
    );
    console.log(
      `Bookings: ${this.state.bookings.size} tracked | Pending replies: ${pendingMsgs} | Repair queue: ${this.state.repairQueue.size} | Notices: ${this.state.notices.length}`
    );
  }
}

function attachCli(controller) {
  if (!process.stdin.isTTY) return null;
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: 'hotel> ',
  });

  rl.on('line', async (line) => {
    const parts = line.trim().split(/\s+/);
    const cmd = (parts[0] || '').toLowerCase();
    if (!cmd) {
      rl.prompt();
      return;
    }

    try {
      switch (cmd) {
        case 'help':
          console.log(
            'Commands: status | rooms | bookings | assign <id> <room> | clean <room> | repair <room> | block <room> | unblock <room> | pause | resume | quit'
          );
          break;
        case 'status':
          controller.printStatus();
          break;
        case 'rooms': {
          const list = Array.from(controller.state.rooms.values()).sort((a, b) => a.room - b.room);
          console.table(
            list.map((r) => ({
              room: r.room,
              floor: r.floor,
              type: r.type,
              clean: r.clean,
              cleaner: r.cleaner_inside,
              occupied_by: r.occupied_by || '',
              blocked: controller.state.isRoomBlocked(r.room),
            }))
          );
          break;
        }
        case 'bookings': {
          const list = Array.from(controller.state.bookings.values());
          console.table(
            list.map((b) => ({
              id: b.booking_id,
              guest: b.guest,
              type: b.room_type,
              step_free: b.step_free,
              status: b.status,
              room: b.room ?? '',
              comment: (b.comment || '').slice(0, 40),
            }))
          );
          break;
        }
        case 'assign': {
          const [, bookingId, room] = parts;
          await controller.client.assignRoom(bookingId, Number(room));
          controller.state.markAssigned(bookingId, Number(room));
          controller.log(`MANUAL ASSIGN: ${bookingId} -> Room ${room}`);
          break;
        }
        case 'clean': {
          const [, room] = parts;
          await controller.client.cleanRoom(Number(room));
          controller.state.markCleaningStarted(Number(room));
          controller.log(`MANUAL CLEAN: Room ${room}`);
          break;
        }
        case 'repair': {
          const [, room] = parts;
          await controller.client.repairRoom(Number(room));
          controller.state.markRepairStarted(Number(room));
          controller.log(`MANUAL REPAIR: Room ${room}`);
          break;
        }
        case 'block': {
          const roomNum = Number(parts[1]);
          controller.state.blockRoom(roomNum, { reason: 'manual' });
          controller.log(`BLOCKED ROOM: ${roomNum}`);
          break;
        }
        case 'unblock': {
          const roomNum = Number(parts[1]);
          controller.state.unblockRoom(roomNum);
          controller.log(`UNBLOCKED ROOM: ${roomNum}`);
          break;
        }
        case 'pause':
          controller.paused = true;
          console.log('Automation paused (polling continues).');
          break;
        case 'resume':
          controller.paused = false;
          console.log('Automation resumed.');
          break;
        case 'quit':
        case 'exit':
          process.exit(0);
          break;
        default:
          console.log(`Unknown command: ${cmd}. Type "help".`);
      }
    } catch (err) {
      console.error(`Command error: ${err.message}`);
    }
    rl.prompt();
  });

  rl.prompt();
  return rl;
}

async function main() {
  const client = new HotelClient();
  const controller = new HotelController({ client });
  attachCli(controller);

  controller.log('Hotel controller started. Waiting for / running hotel day...');

  // Initial forced sync
  let first = true;
  while (true) {
    try {
      const keepRunning = await controller.step({
        forceBookings: first,
        forceRooms: first,
      });
      first = false;
      if (!keepRunning) {
        controller.log('Hotel day finished! Exiting.');
        controller.printStatus();
        break;
      }
    } catch (err) {
      if (err.status === 410 || /day is over/i.test(err.message)) {
        controller.log('Hotel day is over (410). Exiting cleanly.');
        controller.printStatus();
        break;
      }
      controller.log(`Loop error: ${err.message}`);
    }
    await sleep(CONFIG.pollIntervalMs);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('Fatal error:', err);
    process.exit(1);
  });
}
