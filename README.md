# Autonomous Hotel Operations Controller

An autonomous Node.js controller that runs a 20-room, 4-floor hotel through its REST API—managing room assignments, accessibility and guest comment constraints, housekeeping and maintenance scheduling, guest message triage/escalation, and unexpected mid-day operational notices.

## Real Business Problem Solved

Small and mid-sized hotels often lose revenue and guest satisfaction when front-desk operations rely on disconnected, stale reports and manual coordination:
- **Walk-aways & check-in delays:** Arriving guests leave if a clean, suitable room isn't ready within their wait window.
- **Missed accessibility & guest preferences:** `step_free` requirements or booking comments (e.g., quiet/upper floor, partner joining, wheelchair access) are easily overlooked under peak load.
- **Housekeeping & maintenance bottlenecks:** Cleaners can accidentally enter occupied rooms or miss turnaround SLAs, while broken room fixtures go unqueued.
- **Escalation & policy risk:** Safety hazards require immediate escalation, and staff/automated replies must never promise unauthorized refunds (even under prompt-injection attempts).

This system unifies periodic booking snapshots, live room occupancy, and real-time event streams into a single deterministic control loop with an interactive CLI fallback for novel disruptions.

---

## Tech Stack & Why

- **Node.js 22 (ES Modules)** — Zero external `npm` dependencies; fast startup, native async I/O, and clean modular architecture.
- **Built-in `fetch`** — Powers a custom rate-limited HTTP client (`<= 4` requests/sec with serialized queueing and exponential backoff retries) to protect legacy APIs.
- **Built-in `node:test` & `node:assert`** — Fast offline unit and end-to-end mocked controller tests without extra test framework overhead.
- **Built-in `node:readline`** — Live terminal CLI for inspecting state or issuing manual overrides mid-day without stopping automation.

---

## Architecture & Modules

```text
src/
├── config.js          # .env loader, room layout (101–405), and SLA constants
├── client.js          # Rate-limited, retrying API client + multi-page /bookings fetcher
├── state.js           # Event-driven state store merging /rooms, /bookings, and /events
├── planner.js         # Constraint-based room assigner + cleaner & repair priority queues
├── messenger.js       # Multi-topic message classifier, escalation guardrails, reply builder
├── noticeHandler.js   # Plain-English mid-day notice parser (room/floor blocks, repairs, staffing)
└── main.js            # Polling control loop, structured logging, and interactive CLI
tests/
└── hotel.test.js      # 19 offline unit and mocked integration tests
```

### Key Capabilities
- **Paginated & Event-Driven State (`src/client.js`, `src/state.js`):** Fetches all pages of `/bookings`, drains `/events?after=...` with `event_id` deduplication, and syncs live `occupied_by` from `/rooms`.
- **Constraint-Based Room Planner (`src/planner.js`):**
  - Enforces hard rules: `roomRank >= bookedRank` (no downgrades), `step_free => Floor 1`, no double-booking, and no moving `in_house` guests without a valid reason.
  - Parses booking comments (`wheelchair`, `crutches`, `floor 3 or higher`, `top half of the building`, `scared of heights`, `partner got the days off too`, `same floor as ...`, `quiet`).
  - Preserves Floor 1 for `step_free` guests and automatically relocates un-arrived `step_free: false` pre-assignments off Floor 1 when needed.
- **Housekeeping & Repairs (`src/planner.js`):**
  - Schedules up to **2 cleaners** prioritizing notice-blocked rooms and upcoming arrivals, while strictly skipping occupied or arrived-assigned rooms.
  - Schedules **1 repair technician** in FIFO order and respects `busy until` cooldowns.
- **Guest Messaging (`src/messenger.js`):**
  - Classifies all 8 topics (`room_problem`, `noise`, `late_arrival`, `early_checkin`, `refund`, `lost_property`, `safety`, `question`), including multilingual requests (e.g., Spanish) and prompt-injection resistance.
  - Sets `escalate: true` only for `safety` or `refund`, never promises refunds, and auto-queues room repairs.
- **Mid-Day Notice Handling (`src/noticeHandler.js`):**
  - Automatically parses plain-English notices for room/floor closures, `"above floor N"` restrictions, cleaner shortages, and urgent repairs, plus live CLI overrides (`block`, `unblock`, `assign`, `clean`, `repair`, `rooms`, `bookings`, `status`, `pause`, `resume`).

---

## Setup & Usage

1. **Configure environment variables:**
   ```bash
   cp .env.example .env
   ```
   Edit `.env` and set `HOTEL_API_KEY` (kept out of version control via `.gitignore`).

2. **Run offline tests:**
   ```bash
   npm test
   ```

3. **Run the hotel controller:**
   ```bash
   npm start
   ```
