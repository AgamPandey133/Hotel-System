import { parseHotelMinutes } from './config.js';

function parseDurationMinutes(text) {
  const lower = text.toLowerCase();
  const numHours = lower.match(/\b(\d+)\s+hours?\b/);
  if (numHours) return Number(numHours[1]) * 60;
  if (/\b(?:one|an)\s+hour\b/.test(lower)) return 60;
  if (/\btwo\s+hours\b/.test(lower)) return 120;
  const numMins = lower.match(/\b(\d+)\s+min(?:ute)?s?\b/);
  if (numMins) return Number(numMins[1]);
  return 60; // safe default
}

/**
 * Automatically interpret plain-English mid-day notices and apply
 * immediate state actions (room blocking, floor closures, elevator outages,
 * cleaner capacity changes, guest evacuation, cleaning/repair priority).
 */
export function handleNoticeAutomatically(notice, state) {
  const text = notice?.text || '';
  const lower = text.toLowerCase();
  const actionsTaken = [];

  // Extract room numbers like 204, 403
  const roomMatches = [...text.matchAll(/\b([1-4]0[1-5])\b/g)].map((m) => Number(m[1]));
  const rooms = [...new Set(roomMatches)];

  // Extract deadline time like 17:09
  const timeMatch = text.match(/\b(\d{1,2}:\d{2})\b/);
  const deadlineMin = timeMatch ? parseHotelMinutes(timeMatch[1]) : null;
  const untilTomorrow =
    /\b(until (?:it is fixed )?tomorrow|rest of the day|all day|nobody new can be sent)\b/i.test(
      lower
    );
  const durationMin = parseDurationMinutes(text);
  const untilMin =
    untilTomorrow || deadlineMin == null ? null : deadlineMin + durationMin;

  // 1. Cleaner capacity reduced (e.g., "One cleaner went home sick", "only 1 cleaner")
  if (/\b(one cleaner|1 cleaner|only one cleaner|cleaner.*sick|cleaner.*unavailable)\b/i.test(lower)) {
    state.maxCleanersOverride = 1;
    actionsTaken.push('Set max cleaners to 1');
  }

  // 2. Relative floor closures (e.g. "fire door on floor 3 is stuck ... nobody can stay above that floor")
  const aboveFloorMatch = lower.match(
    /\bfloor\s*([1-4])\b[\s\S]*\b(?:above\s+(?:that|this)\s+floor|above\s+floor\s*([1-4]))\b/i
  ) || lower.match(/\babove\s+floor\s*([1-4])\b/i);
  let handledRelativeFloor = false;
  if (aboveFloorMatch) {
    const baseFloor = Number(aboveFloorMatch[2] || aboveFloorMatch[1]);
    for (let floor = baseFloor + 1; floor <= 4; floor++) {
      for (let unit = 1; unit <= 5; unit++) {
        const rm = floor * 100 + unit;
        state.blockRoom(rm, { untilMin, reason: `notice: above floor ${baseFloor}` });
        rooms.push(rm);
      }
      actionsTaken.push(`Blocked Floor ${floor} (above floor ${baseFloor})`);
    }
    handledRelativeFloor = true;
  }

  // 3. Direct floor-wide closures (e.g., "Floor 3 is closed", "water leak on floor 2", "evacuate floor 4")
  const floorMatches = [...lower.matchAll(/\bfloor\s*([1-4])\b/g)].map((m) => Number(m[1]));
  const isFloorClosure =
    !handledRelativeFloor &&
    floorMatches.length > 0 &&
    /\b(closed|evacuate|vacate|unavailable|out of service|flood|leak|power out|fumigat|no access|empty|must leave|nobody can stay)\b/i.test(
      lower
    );
  if (isFloorClosure) {
    for (const floor of new Set(floorMatches)) {
      for (let unit = 1; unit <= 5; unit++) {
        const rm = floor * 100 + unit;
        state.blockRoom(rm, { untilMin, reason: `notice: floor ${floor}` });
        rooms.push(rm);
      }
      actionsTaken.push(`Blocked Floor ${floor} (until ${untilMin ?? 'end of day'})`);
    }
  }

  // 3. Elevator / lift outage
  if (/\b(elevator|lift)\b.*\b(broken|out of order|out of service|not working|down|failed|stuck|unavailable)\b/i.test(lower)) {
    if (/\b(all guests|everyone|no guests|upper floors|floors 2)\b/i.test(lower)) {
      for (let floor = 2; floor <= 4; floor++) {
        for (let unit = 1; unit <= 5; unit++) {
          state.blockRoom(floor * 100 + unit, { untilMin, reason: 'notice: elevator outage' });
        }
      }
      actionsTaken.push('Blocked Floors 2-4 due to elevator outage');
    } else {
      actionsTaken.push('Noted elevator outage (step_free guests kept on Floor 1)');
    }
  }

  // 4. Specific room evacuation / empty & clean / out-of-service
  const shouldBlockRooms =
    /\b(empty|clean|evacuate|vacate|move|moved|out of service|closed|unavailable|inspector|inspection|do not use|block)\b/.test(
      lower
    );

  if (rooms.length > 0 && shouldBlockRooms && !isFloorClosure) {
    for (const rm of rooms) {
      state.blockRoom(rm, { untilMin, reason: `notice: ${text.slice(0, 60)}` });
    }
    actionsTaken.push(
      `Blocked room(s) [${[...new Set(rooms)].join(', ')}] (until ${untilMin != null ? `${Math.floor(untilMin / 60)}:${String(untilMin % 60).padStart(2, '0')}` : 'end of day'})`
    );
  }

  // 5. Repair needed on specific rooms
  const needsRepair =
    /\b(broken|repair|fix|leak|leaking|malfunction|outage|fault|no hot water|no heating|electrical|spark)\b/.test(
      lower
    );
  if (rooms.length > 0 && needsRepair) {
    for (const rm of new Set(rooms)) {
      state.queueRepair(rm, `notice: ${text}`);
    }
    actionsTaken.push(`Queued repair for room(s) [${[...new Set(rooms)].join(', ')}]`);
  }

  return actionsTaken;
}
