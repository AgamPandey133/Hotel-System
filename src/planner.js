import { CONFIG, ROOM_TYPE_RANK, parseHotelMinutes } from './config.js';

const FLOOR_WORDS = [
  { pattern: /\b(ground|first|1st)\s+floor\b|\bfloor\s*1\b/i, floor: 1 },
  { pattern: /\b(second|2nd)\s+floor\b|\bfloor\s*2\b/i, floor: 2 },
  { pattern: /\b(third|3rd)\s+floor\b|\bfloor\s*3\b/i, floor: 3 },
  { pattern: /\b(fourth|4th|top)\s+floor\b|\bfloor\s*4\b/i, floor: 4 },
];

/**
 * Extract hard and soft room preferences from a booking's comment and flags.
 */
export function parseCommentConstraints(booking) {
  const comment = (booking.comment || '').trim();
  const lower = comment.toLowerCase();

  const stepFree =
    Boolean(booking.step_free) ||
    /\b(step[\s-]*free|wheelchair|mobility|no stairs|cannot (?:use|climb) stairs|can't (?:use|climb) stairs|unable to (?:use|climb) stairs|avoid stairs|difficulty with stairs|struggle with stairs|hard to climb|bad knees|crutches|walker|accessible)\b/i.test(
      lower
    );

  let exactFloor = null;
  let minFloor = null;
  let maxFloor = null;
  const avoidFloors = new Set();

  // Check range floor mentions first (e.g. "floor 3 or higher", "2nd floor or lower", "top half")
  const minMatch = lower.match(/\b(?:floor\s*(\d)|(\d)(?:st|nd|rd|th)?\s+floor)\s+(?:or\s+(?:higher|above)|and\s+(?:higher|above)|\+)\b/i)
    || lower.match(/\b(?:at\s+least|above)\s+(?:floor\s*(\d)|(\d)(?:st|nd|rd|th)?\s+floor)\b/i);
  if (minMatch) {
    minFloor = Number(minMatch[1] || minMatch[2]);
  } else if (/\b(top\s+half|upper\s+half)\b/i.test(lower)) {
    minFloor = 3;
  }

  const maxMatch = lower.match(/\b(?:floor\s*(\d)|(\d)(?:st|nd|rd|th)?\s+floor)\s+(?:or\s+(?:lower|below)|and\s+(?:lower|below))\b/i)
    || lower.match(/\b(?:below|under)\s+(?:floor\s*(\d)|(\d)(?:st|nd|rd|th)?\s+floor)\b/i);
  if (maxMatch) {
    maxFloor = Number(maxMatch[1] || maxMatch[2]);
  } else if (/\b(bottom\s+half|lower\s+half)\b/i.test(lower)) {
    maxFloor = 2;
  }

  // Check negative floor mentions and exact floor mentions
  for (const { pattern, floor } of FLOOR_WORDS) {
    const negPattern = new RegExp(`(?:not|no|avoid|away from)\\s+(?:the\\s+)?${pattern.source}`, 'i');
    if (negPattern.test(lower)) {
      avoidFloors.add(floor);
    } else if (!minMatch && !maxMatch && pattern.test(lower)) {
      exactFloor = floor;
    }
  }

  const lowFloor = /\b(low(?:er)?\s+floor|scared of heights|afraid of heights|fear of heights)\b/i.test(lower);
  const highFloor = /\b(high(?:er)?\s+floor|upper\s+floor|top\s+floor)\b/i.test(lower);
  const quiet = /\b(quiet|peaceful|light sleeper|woke us|woke me|away from (?:elevator|lift|stairs|street|noise)|not near (?:elevator|lift|stairs))\b/i.test(
    lower
  );
  const wantsLargerForChild =
    /\b(crib|cot|baby|toddler|infant|extra bed|playpen)\b/i.test(lower) ||
    Number(booking.children || 0) > 0;
  const needsBiggerRoom =
    /\b(bigger bed|larger bed|bigger room|larger room|upgrade|joining me|two of us|2 of us|extra person|more space|need a (?:double|family)|booked for one|partner got|partner is coming|two guests|2 guests|plus one)\b/i.test(
      lower
    );

  const nearMatch = comment.match(/\b(?:same floor as|next to|near|adjoining)\s+([A-Za-z]+(?:\s+[A-Za-z]+)?|B\d+)\b/i);
  const nearGuestQuery = nearMatch ? nearMatch[1].trim().toLowerCase() : null;

  const roomMatch = lower.match(/\broom\s*([1-4]0[1-5])\b/i);
  const preferredRoom = roomMatch ? Number(roomMatch[1]) : null;

  return {
    stepFree,
    exactFloor,
    minFloor,
    maxFloor,
    avoidFloors,
    lowFloor,
    highFloor,
    quiet,
    wantsLargerForChild,
    needsBiggerRoom,
    nearGuestQuery,
    preferredRoom,
    rawComment: comment,
  };
}

function isActiveBookingStatus(status) {
  return !['cancelled', 'checked_out', 'no_show', 'left'].includes(
    (status || '').toLowerCase()
  );
}

function isCheckedInBooking(booking, roomObj) {
  const st = (booking.status || '').toLowerCase();
  if (st === 'checked_in' || st === 'in_house') return true;
  if (roomObj && roomObj.occupied_by && roomObj.occupied_by === booking.booking_id) {
    return true;
  }
  return false;
}

function countFreeCleanFloor1Rooms(state) {
  let count = 0;
  for (const room of state.rooms.values()) {
    if (room.floor !== 1) continue;
    if (state.isRoomBlocked(room.room)) continue;
    if (!room.clean || room.cleaner_inside || state.cleaningActive.has(room.room) || state.repairActive.has(room.room)) continue;
    if (room.occupied_by) continue;
    let reserved = false;
    for (const other of state.bookings.values()) {
      if (!isActiveBookingStatus(other.status)) continue;
      if (Number(other.room) === room.room) {
        reserved = true;
        break;
      }
    }
    if (!reserved) count += 1;
  }
  return count;
}

/**
 * Score how well `room` fits `booking`. Returns -Infinity if unsuitable.
 */
export function scoreRoomForBooking(room, booking, state, { requireCleanNow = true } = {}) {
  if (!room) return -Infinity;
  if (state.isRoomBlocked(room.room)) return -Infinity;
  if (booking._rejectedRooms && booking._rejectedRooms.includes(room.room)) {
    return -Infinity;
  }

  const constraints = parseCommentConstraints(booking);
  const unknownRoomType = !booking.room_type;
  const baseRank = unknownRoomType ? 1 : (ROOM_TYPE_RANK[booking.room_type] || 1);
  const neededRank = constraints.needsBiggerRoom ? Math.min(3, baseRank + 1) : baseRank;
  const roomRank = ROOM_TYPE_RANK[room.type] || 1;

  // Hard constraint: cannot downgrade (or fail bigger-room request)
  if (roomRank < neededRank) return -Infinity;

  // If a non-floor-1 room was already rejected by the server, infer step_free
  const inferredStepFree =
    constraints.stepFree ||
    (booking._rejectedRooms && booking._rejectedRooms.some((rm) => Math.floor(rm / 100) > 1));

  // Hard constraint: step_free must be on floor 1
  if (inferredStepFree && room.floor !== 1) return -Infinity;

  // Hard constraint: room must not be occupied by someone else
  if (room.occupied_by && room.occupied_by !== booking.booking_id) {
    return -Infinity;
  }

  // Hard constraint: cannot assign a room currently under repair
  if (state.repairActive.has(room.room)) return -Infinity;

  if (requireCleanNow) {
    if (!room.clean || room.cleaner_inside || state.cleaningActive.has(room.room)) {
      return -Infinity;
    }
  }

  // Check if another active booking is already assigned to this room
  for (const other of state.bookings.values()) {
    if (other.booking_id === booking.booking_id) continue;
    if (!isActiveBookingStatus(other.status)) continue;
    if (Number(other.room) === room.room) {
      return -Infinity;
    }
  }

  let score = 100;

  // Exact room request
  if (constraints.preferredRoom && room.room === constraints.preferredRoom) {
    score += 80;
  }

  // Same floor / next to another guest
  if (constraints.nearGuestQuery) {
    for (const other of state.bookings.values()) {
      if (other.booking_id === booking.booking_id || other.room == null) continue;
      if (!isActiveBookingStatus(other.status)) continue;
      const gName = (other.guest || '').toLowerCase();
      const bId = (other.booking_id || '').toLowerCase();
      if (gName.includes(constraints.nearGuestQuery) || bId === constraints.nearGuestQuery) {
        const otherFloor = Math.floor(Number(other.room) / 100);
        if (room.floor === otherFloor) score += 80;
        if (Math.abs(room.room - Number(other.room)) === 1) score += 40;
        break;
      }
    }
  }

  // Exact floor preference
  if (constraints.exactFloor != null) {
    if (room.floor === constraints.exactFloor) score += 120;
    else score -= 120;
  }

  // Min / max floor preferences (e.g. "floor 3 or higher")
  if (constraints.minFloor != null) {
    if (room.floor >= constraints.minFloor) score += 120;
    else score -= 150;
  }
  if (constraints.maxFloor != null) {
    if (room.floor <= constraints.maxFloor) score += 120;
    else score -= 150;
  }

  // Avoided floors
  if (constraints.avoidFloors.has(room.floor)) {
    score -= 120;
  }

  // Preserve Floor 1 for step_free guests; for unknown walk-ins, use Floor 1 only while >= 2 Floor 1 rooms remain free
  // (reserving the last clean Floor 1 room for confirmed step_free guests or verified fallback retries)
  if (unknownRoomType && !inferredStepFree) {
    if (room.floor === 1) {
      const freeFloor1 = countFreeCleanFloor1Rooms(state);
      score += freeFloor1 >= 2 ? 120 : -15;
    }
  } else if (!inferredStepFree && constraints.exactFloor !== 1 && !constraints.lowFloor) {
    // Strongly keep Floor 1 open for step_free guests; for pre-assigns, prefer dirty Floor 2-4 over Floor 1
    if (room.floor === 1) score -= 120;
  }

  // Quiet / high / low floor preferences (also prefer floor 3-4 for unknown walk-ins when Floor 1 isn't used)
  if (constraints.highFloor || constraints.quiet) {
    score += room.floor * 12;
    const lastDigit = room.room % 10;
    if (lastDigit === 1 || lastDigit === 5) score += 6; // corner/end rooms
  } else if (unknownRoomType && room.floor > 1) {
    score += room.floor * 5;
  }
  if (constraints.lowFloor) {
    score += (5 - room.floor) * 12;
  }

  // Room size efficiency:
  // If room_type is unknown, strongly prefer larger rooms so it's never "too small"!
  const rankDiff = roomRank - neededRank;
  if (unknownRoomType) {
    score += roomRank * 40;
  } else if (constraints.wantsLargerForChild && neededRank === 1) {
    // Slightly prefer double/family if they have a crib/baby
    score += rankDiff === 1 ? 10 : rankDiff === 2 ? 5 : 0;
  } else {
    // Save bigger rooms for bookings that need them
    score -= rankDiff * 12;
  }

  // Prefer clean rooms even when pre-assigning
  if (room.clean && !room.cleaner_inside) {
    score += 15;
  } else if (state.cleaningActive.has(room.room)) {
    score += 5;
  }

  // Prefer rooms not waiting for repair
  if (state.repairQueue.has(room.room)) {
    score -= 50;
  }

  return score;
}

/**
 * Decide room assignments for arrived and upcoming bookings.
 * Returns array of { booking_id, room, reason }.
 */
export function planAssignments(state) {
  const actions = [];
  const bookings = Array.from(state.bookings.values()).filter((b) =>
    isActiveBookingStatus(b.status)
  );

  // Separate into:
  // 1) Arrived guests needing a clean suitable room immediately
  // 2) Upcoming (not yet arrived) bookings without a valid room assignment
  const arrivedNeedingRoom = [];
  const upcomingNeedingRoom = [];

  for (const b of bookings) {
    const currentRoom = b.room != null ? state.rooms.get(Number(b.room)) : null;
    const checkedIn = isCheckedInBooking(b, currentRoom);

    if (checkedIn) {
      // Never move checked-in guests unless their room is blocked or violates step_free
      const constraints = parseCommentConstraints(b);
      const mustMove =
        currentRoom &&
        (state.isRoomBlocked(currentRoom.room) ||
          (constraints.stepFree && currentRoom.floor !== 1));
      if (mustMove) {
        arrivedNeedingRoom.push(b);
      }
      continue;
    }

    const isArrived = (b.status || '').toLowerCase() === 'arrived';

    if (isArrived) {
      if (b._verifiedEmptyAfterAssign && b.room != null) {
        const rejected = new Set(b._rejectedRooms || []);
        rejected.add(Number(b.room));
        b._rejectedRooms = Array.from(rejected);
        b.room = null;
        b._verifiedEmptyAfterAssign = false;
      }
      const c = parseCommentConstraints(b);
      const baseRank = ROOM_TYPE_RANK[b.room_type] || 1;
      const minRank = c.needsBiggerRoom ? Math.min(3, baseRank + 1) : baseRank;
      const updatedCurrentRoom = b.room != null ? state.rooms.get(Number(b.room)) : null;

      // Only assign/move an arrived guest if they have no room yet (including after a rejected room),
      // or if their current room violates a hard constraint or comment requirement.
      const currentValid =
        updatedCurrentRoom &&
        !state.isRoomBlocked(updatedCurrentRoom.room) &&
        !(b._rejectedRooms && b._rejectedRooms.includes(updatedCurrentRoom.room)) &&
        (!updatedCurrentRoom.occupied_by || updatedCurrentRoom.occupied_by === b.booking_id) &&
        ROOM_TYPE_RANK[updatedCurrentRoom.type] >= minRank &&
        (!c.stepFree || updatedCurrentRoom.floor === 1) &&
        (c.exactFloor == null || updatedCurrentRoom.floor === c.exactFloor) &&
        (c.minFloor == null || updatedCurrentRoom.floor >= c.minFloor) &&
        (c.maxFloor == null || updatedCurrentRoom.floor <= c.maxFloor) &&
        (b.room != null ||
          (updatedCurrentRoom.clean &&
            !updatedCurrentRoom.cleaner_inside &&
            !state.cleaningActive.has(updatedCurrentRoom.room) &&
            !state.repairActive.has(updatedCurrentRoom.room)));

      if (!currentValid) {
        arrivedNeedingRoom.push(b);
      }
    } else {
      // Do NOT pre-assign upcoming bookings if room_type is unknown (wait for /bookings or arrival)
      if (!b.room_type) continue;

      const c = parseCommentConstraints(b);
      const baseRank = ROOM_TYPE_RANK[b.room_type] || 1;
      const minRank = c.needsBiggerRoom ? Math.min(3, baseRank + 1) : baseRank;
      const currentValid =
        currentRoom &&
        !state.isRoomBlocked(currentRoom.room) &&
        ROOM_TYPE_RANK[currentRoom.type] >= minRank &&
        (!c.stepFree || currentRoom.floor === 1) &&
        (c.exactFloor == null || currentRoom.floor === c.exactFloor) &&
        (c.minFloor == null || currentRoom.floor >= c.minFloor) &&
        (c.maxFloor == null || currentRoom.floor <= c.maxFloor);

      if (!currentValid) {
        upcomingNeedingRoom.push(b);
      }
    }
  }

  // Sort arrived guests: earliest arrival & step_free first
  arrivedNeedingRoom.sort((a, b) => {
    const sfA = parseCommentConstraints(a).stepFree ? 0 : 1;
    const sfB = parseCommentConstraints(b).stepFree ? 0 : 1;
    if (sfA !== sfB) return sfA - sfB;
    return (a.arrivedAtMin ?? 0) - (b.arrivedAtMin ?? 0);
  });

  // Sort upcoming: step_free first, then bookings with floor/size constraints, then arrival_time
  upcomingNeedingRoom.sort((a, b) => {
    const cA = parseCommentConstraints(a);
    const cB = parseCommentConstraints(b);
    const sfA = cA.stepFree ? 0 : 1;
    const sfB = cB.stepFree ? 0 : 1;
    if (sfA !== sfB) return sfA - sfB;
    const hasPrefA = (cA.exactFloor != null || cA.minFloor != null || cA.maxFloor != null || cA.quiet || cA.needsBiggerRoom) ? 0 : 1;
    const hasPrefB = (cB.exactFloor != null || cB.minFloor != null || cB.maxFloor != null || cB.quiet || cB.needsBiggerRoom) ? 0 : 1;
    if (hasPrefA !== hasPrefB) return hasPrefA - hasPrefB;
    const arrA = parseHotelMinutes(a.arrival_time) ?? 9999;
    const arrB = parseHotelMinutes(b.arrival_time) ?? 9999;
    return arrA - arrB;
  });

  // Temporarily reserve assigned rooms in-memory during this planning pass
  const tentativelyTaken = new Set();

  const pickBestRoom = (booking, requireCleanNow) => {
    let bestRoom = null;
    let bestScore = -Infinity;
    for (const room of state.rooms.values()) {
      if (tentativelyTaken.has(room.room)) continue;
      const s = scoreRoomForBooking(room, booking, state, { requireCleanNow });
      if (s > bestScore) {
        bestScore = s;
        bestRoom = room;
      }
    }
    return bestRoom;
  };

  for (const b of arrivedNeedingRoom) {
    const prevRoom = b.room;
    let best = pickBestRoom(b, true);

    // If a step_free arrived guest has no clean Floor 1 room, check if an un-arrived
    // step_free:false booking is pre-assigned to Floor 1 and move that pre-assign off Floor 1.
    if (!best && parseCommentConstraints(b).stepFree) {
      const neededRank = ROOM_TYPE_RANK[b.room_type] || 1;
      for (const other of state.bookings.values()) {
        if (other.booking_id === b.booking_id || other.room == null) continue;
        const st = (other.status || '').toLowerCase();
        if (['in_house', 'checked_in', 'arrived', 'cancelled', 'checked_out'].includes(st)) continue;
        if (parseCommentConstraints(other).stepFree) continue;
        const otherRoom = state.rooms.get(Number(other.room));
        if (!otherRoom || otherRoom.floor !== 1 || state.isRoomBlocked(otherRoom.room)) continue;
        if (!otherRoom.clean || otherRoom.cleaner_inside || otherRoom.occupied_by) continue;
        if ((ROOM_TYPE_RANK[otherRoom.type] || 1) < neededRank) continue;

        const alt = pickBestRoom(other, true) || pickBestRoom(other, false);
        if (alt && alt.floor !== 1 && alt.room !== otherRoom.room && !tentativelyTaken.has(alt.room)) {
          tentativelyTaken.add(alt.room);
          other.room = alt.room;
          actions.push({
            booking_id: other.booking_id,
            room: alt.room,
            reason: `re-assign upcoming off Floor 1 to free ${otherRoom.room} for step_free guest`,
          });
          best = otherRoom;
          break;
        }
      }
    }

    // If this guest MUST move (e.g. notice evacuation) and no room is free,
    // check if an upgraded in-house guest can be moved to a smaller clean room to free space.
    if (!best && prevRoom != null && state.isRoomBlocked(prevRoom)) {
      const neededRank = ROOM_TYPE_RANK[b.room_type] || 1;
      for (const other of state.bookings.values()) {
        if (other.booking_id === b.booking_id || other.room == null) continue;
        const otherRoom = state.rooms.get(Number(other.room));
        if (!otherRoom || state.isRoomBlocked(otherRoom.room)) continue;
        if ((ROOM_TYPE_RANK[otherRoom.type] || 1) < neededRank) continue;
        if (parseCommentConstraints(b).stepFree && otherRoom.floor !== 1) continue;

        // Can `other` move to another free clean room?
        const alt = pickBestRoom(other, true);
        if (alt && alt.room !== otherRoom.room && !tentativelyTaken.has(alt.room)) {
          tentativelyTaken.add(alt.room);
          other.room = alt.room;
          otherRoom.occupied_by = null;
          actions.push({
            booking_id: other.booking_id,
            room: alt.room,
            reason: `relocate to free room ${otherRoom.room} for notice`,
          });
          best = otherRoom;
          break;
        }
      }
    }

    if (best && best.room !== prevRoom) {
      tentativelyTaken.add(best.room);
      b.room = best.room;
      actions.push({
        booking_id: b.booking_id,
        room: best.room,
        reason: `arrived guest (${b.room_type}${parseCommentConstraints(b).stepFree ? ', step_free' : ''})`,
      });
    }
  }

  for (const b of upcomingNeedingRoom) {
    const prevRoom = b.room;
    // For upcoming guests, prefer clean rooms, but allow dirty rooms if they'll be cleaned before arrival
    let best = pickBestRoom(b, true);
    if (!best) {
      best = pickBestRoom(b, false);
    }
    if (best && best.room !== prevRoom) {
      tentativelyTaken.add(best.room);
      b.room = best.room;
      actions.push({
        booking_id: b.booking_id,
        room: best.room,
        reason: `pre-assign (${b.room_type}${parseCommentConstraints(b).stepFree ? ', step_free' : ''})`,
      });
    }
  }

  return actions;
}

/**
 * Decide which dirty rooms to send cleaners to (max 2 active cleaners).
 * Never cleans a room occupied by a guest.
 */
export function planCleanings(state) {
  const maxCleaners = state.maxCleanersOverride ?? CONFIG.maxCleaners;
  const freeCleaners = maxCleaners - state.cleaningActive.size;
  if (freeCleaners <= 0) return [];

  const assignedToArrivedOrUpcoming = new Set();
  for (const b of state.bookings.values()) {
    if (!isActiveBookingStatus(b.status)) continue;
    if (b.room != null) assignedToArrivedOrUpcoming.add(Number(b.room));
  }

  const occupiedRooms = new Set();
  for (const b of state.bookings.values()) {
    const st = (b.status || '').toLowerCase();
    // Never send a cleaner into a room occupied by or assigned to an arrived/in_house guest
    if ((st === 'checked_in' || st === 'in_house' || st === 'arrived') && b.room != null) {
      occupiedRooms.add(Number(b.room));
    }
  }

  const candidates = [];
  for (const room of state.rooms.values()) {
    if (room.clean) continue;
    if (room.cleaner_inside || state.cleaningActive.has(room.room)) continue;
    if (room.occupied_by != null || occupiedRooms.has(room.room)) continue;
    if (state.repairActive.has(room.room)) continue;

    let priority = 0;
    if (state.isRoomBlocked(room.room)) priority += 500; // Notice-blocked rooms must be cleaned urgently
    if (assignedToArrivedOrUpcoming.has(room.room)) priority += 100;
    if (room.floor === 1) priority += 20;
    // Older dirty rooms get higher priority to beat the 4-hour SLA
    const age = (state.hotelMinutes ?? 0) - (room.dirtySinceMin ?? state.hotelMinutes ?? 0);
    priority += Math.max(0, age);

    candidates.push({ room: room.room, priority });
  }

  candidates.sort((a, b) => b.priority - a.priority);
  return candidates.slice(0, freeCleaners).map((c) => c.room);
}

/**
 * Decide which queued repair to start (max 1 active repair person).
 */
export function planRepairs(state) {
  if (
    state.repairBusyUntilMin != null &&
    state.hotelMinutes != null &&
    state.hotelMinutes < state.repairBusyUntilMin
  ) {
    return [];
  }
  const freeRepairers = CONFIG.maxRepairers - state.repairActive.size;
  if (freeRepairers <= 0) return [];

  const jobs = Array.from(state.repairQueue.values()).sort(
    (a, b) => a.requestedAtMin - b.requestedAtMin
  );
  return jobs.slice(0, freeRepairers);
}
