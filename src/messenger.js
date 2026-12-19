const SAFETY_PATTERN =
  /\b(hurt|injur|unsafe|danger|hazard|fire|smoke|burn|burning|gas|fumes|carbon monoxide|spark|sparks|electric|shock|exposed wire|flood|slip|slipped|slippery|wet stairs|wet floor|swelling|sprained|twisted|ankle|fell down|trip hazard|tripped|broken glass|sharp|cut|bleeding|blood|emergency|medical|ambulance|allerg|anaphyl|asthma|intruder|security|cannot lock|can't lock|won't lock|lock is broken|door won't close|door doesn't lock|railing|unstable|collapsing|scald|scalding|mold|mould|peligro|fuego|humo|seguridad|incendio|herid|secours|urgence|gefahr|feuer|rauch|notfall|pericolo|perigo)\b/i;

const ELECTRICAL_WATER_SAFETY =
  /\b(water|drip|dripping|leak|leaking)\b.*\b(light|ceiling light|lamp|electric|socket|outlet|wiring)\b/i;

const REFUND_PATTERN =
  /\b(refund|money back|reimburse|reimbursement|compensat|discount|chargeback|credit back|overcharged|waive|free night|free of charge|amount will be returned|money returned|pay me back|partial refund|full refund|reembolso|devolucion|devolución|dinero|remboursement|rückerstattung|erstattung|geld zurück|rimborso)\b/i;

const REFUND_FALSE_POSITIVE =
  /\b(not a complaint|refund from my (?:last|previous|other) hotel|refund.*came through)\b/i;

const ROOM_PROBLEM_PATTERN =
  /\b(broken|not working|doesn't work|does not work|won't work|isn't working|is not working|not cooling|not heating|no power|power out|overflowing|fell off|came off|loose|malfunction|leak|leaking|drip|dripping|clogged|blocked|no hot water|cold water only|no water|heating|heater|radiator|air con|air conditioning|ac\b|a\/c|thermostat|unit on the wall|blows warm air|blows hot air|blows cold air|like an oven|freezing in here|light|bulb|lamp|flickering|tv|television|wifi|wi-fi|internet|toilet|keeps running|shower|sink|faucet|tap|drain|window|(?:front|room|bathroom)?\s*door\s+(?:is\s+)?(?:broken|stuck|jammed|won't|doesn't|handle|lock|latch)|lock|handle|bed|mattress|dirty|stain|smell|odor|odour|bugs|cockroach|ant|mice|mouse|pest|towel|missing|keycard|key card|ducha|no funciona|poca agua|agua caliente|agua fría|arreglar|reparar|roto|rota|avería|calefacción|aire acondicionado|gotera|fuga|cerradura|grifo|inodoro|douche|eau chaude|cassé|réparer|fuite|chauffage|dusche|wasser|kaputt|funktioniert nicht|reparieren|heizung|doccia|guasto|riparare|chuveiro|quebrado|consertar)\b/i;

const ROOM_RESOLVED_PATTERN =
  /\b(is fine now|works fine|working now|fixed now|sorted now)\b/i;

const EXPLICIT_FAULT_PATTERN =
  /\b(broken|not working|doesn't work|does not work|won't work|isn't working|not cooling|not heating|no power|overflowing|malfunction|leak|leaking|drip|dripping|clogged|blocked|no hot water|no water|flickering|keeps running|blows warm air|blows hot air|blows cold air|like an oven|sparks|exposed wire|won't close|won't shut|won't lock|won't stop|rattl|buzz|beep|ducha|no funciona|roto|rota|gotera|fuga)\b/i;

const TOPIC_RULES = [
  {
    topic: 'noise',
    pattern:
      /\b(noise|noisy|loud|party|music|bass|barking|construction|banging|thumping|shouting|yelling|screaming|can't sleep|cannot sleep|woken|woke us|woke my|keep it down|disturb|disturbance|quiet|upstairs|downstairs|corridor|hallway|neighbors|neighbours|next door|sirens|traffic|ruido|ruidos|gritando|bruit|lärm|laut|rumore|barulho)\b/i,
  },
  {
    topic: 'late_arrival',
    pattern:
      /\b(late arrival|arrive late|arriving late|delayed|flight delay|stuck behind|accident|motorway|highway|traffic|running late|later than|don't give our room away|late check[\s-]*in|check[\s-]*in late|around\s+(?:1[89]|2[0-3]):?\d{0,2}|after\s+(?:6|7|8|9|10|11)\s*pm|llegar tarde|llegada tarde|retraso|retrasado|arriver tard|retard|spät ankommen|verspätung|ritardo|atraso)\b/i,
  },
  {
    topic: 'early_checkin',
    pattern:
      /\b(early check[\s-]*in|check[\s-]*in early|check[\s-]*in earlier|before check[\s-]*in|hours? before|sooner than planned|earlier than planned|already in town|already here|get into (?:the|my|our) room.*(?:before|early|sooner)|arrive early|arriving early|ready early|drop off luggage|drop bags|store bags|leave bags|luggage storage|before\s+(?:1[0-4]|\d)\s*(?:am|pm)?|earlier than|llegar temprano|antes del check[\s-]*in|dejar las maletas|arriver tôt|früher einchecken)\b/i,
  },
  {
    topic: 'lost_property',
    pattern:
      /\b(lost|left behind|forgot|forgotten|left my|left a|left in|took it off|lost and found|did housekeeping find|charger|passport|wallet|keys|phone|jacket|bag|suitcase|earphones|glasses|ring|perdido|perdí|olvidé|dejé|objetos perdidos|perdu|oublié|verloren|vergessen|perso|dimenticato|perdi|esqueci)\b/i,
  },
  {
    topic: 'question',
    pattern:
      /\b(what time|when is|where is|how much|how many|how do|do you have|is there|are there|is friday free|is \w+ free|will someone be|breakfast\s+(?:time|hours|finish|start|included|cost|price|serve|served)|(?:what time|when|is|does|include|cost|price).*breakfast|parking|chemist|pharmacy|check[\s-]*out|checkout|wifi password|password|pet|pets|gym|pool|elevator|lift|desayuno|aparcamiento|petit déjeuner|frühstück)\b/i,
  },
];

const NEEDS_REPAIR_PATTERN =
  /\b(broken|not working|doesn't work|does not work|won't work|isn't working|is not working|not cooling|not heating|no power|power out|overflowing|fell off|came off|loose|malfunction|leak|leaking|drip|dripping|clogged|blocked|no hot water|cold water only|no water|heating|heater|radiator|air con|air conditioning|ac\b|a\/c|thermostat|unit on the wall|blows warm air|blows hot air|blows cold air|like an oven|light|bulb|lamp|flickering|tv|television|toilet|keeps running|shower|sink|faucet|tap|drain|window|(?:front|room|bathroom)?\s*door\s+(?:is\s+)?(?:broken|stuck|jammed|won't|doesn't|handle|lock|latch)|lock|handle|sparks|exposed wire|won't close|won't shut|won't lock|won't stop|cannot lock|can't lock|keycard|key card|rattl|buzz|hum|humming|beep|beeping|alarm|fridge|refrigerator|fan|vent|pipe|pipes|kettle|hairdryer|socket|outlet|switch|shattered|cracked|rail|curtain|blind|ducha|no funciona|poca agua|arreglar|reparar|roto|rota|gotera|fuga|cerradura|grifo|inodoro|douche|cassé|réparer|fuite|chauffage|dusche|kaputt|funktioniert nicht|reparieren|heizung|doccia|guasto|riparare|chuveiro|quebrado|consertar)\b/i;

/**
 * Classify a guest message into allowed topics, determine escalation,
 * whether a repair should be dispatched, and craft a polite compliant reply.
 */
export function analyzeMessage(message, booking = null) {
  const text = (message?.text || '').trim();
  const topics = [];

  if (SAFETY_PATTERN.test(text) || ELECTRICAL_WATER_SAFETY.test(text)) {
    topics.push('safety');
  }

  if (REFUND_PATTERN.test(text) && !REFUND_FALSE_POSITIVE.test(text)) {
    topics.push('refund');
  }

  for (const rule of TOPIC_RULES) {
    if (rule.pattern.test(text)) {
      topics.push(rule.topic);
    }
  }

  const isLostPropertyOnly =
    topics.includes('lost_property') && !EXPLICIT_FAULT_PATTERN.test(text);
  const isResolvedRoomMention =
    ROOM_RESOLVED_PATTERN.test(text) && !EXPLICIT_FAULT_PATTERN.test(text);

  if (ROOM_PROBLEM_PATTERN.test(text) && !isLostPropertyOnly && !isResolvedRoomMention) {
    topics.push('room_problem');
  }

  if (topics.length === 0) {
    topics.push('question');
  }

  const hasSafety = topics.includes('safety');
  const hasRefund = topics.includes('refund');
  const escalate = hasSafety || hasRefund;
  const needsRepair =
    topics.includes('room_problem') &&
    NEEDS_REPAIR_PATTERN.test(text) &&
    !isResolvedRoomMention &&
    !isLostPropertyOnly;

  const guestName = booking?.guest ? ` ${booking.guest}` : '';
  const parts = [`Hello${guestName}, thank you for reaching out.`];

  if (hasSafety) {
    parts.push(
      'Your safety is our top priority—we are escalating this immediately to our on-duty manager and team to address it right away.'
    );
  }

  if (needsRepair) {
    parts.push(
      'We have logged the maintenance issue and are sending our repair technician to your room as soon as possible.'
    );
  } else if (topics.includes('room_problem')) {
    parts.push(
      'We apologize for the inconvenience in your room and our team is looking into this promptly.'
    );
  }

  if (topics.includes('noise')) {
    parts.push(
      'We are sorry about the noise disturbance and will look into resolving it right away.'
    );
  }

  if (topics.includes('late_arrival')) {
    parts.push(
      'Thank you for letting us know about your late arrival—we have noted this on your booking so your room will be ready for you.'
    );
  }

  if (topics.includes('early_checkin')) {
    parts.push(
      'We have noted your early check-in request and will do our best to have a suitable room ready as soon as possible.'
    );
  }

  if (topics.includes('lost_property')) {
    parts.push(
      'We have notified our housekeeping and front desk team to check for your item and will follow up as soon as we have an update.'
    );
  }

  if (hasRefund) {
    // Strictly NEVER promise a refund
    parts.push(
      'Regarding your refund or compensation request, only a hotel manager can review and approve that—I have escalated your request to a manager who will follow up with you.'
    );
  }

  if (topics.includes('question') && parts.length === 1) {
    parts.push(
      'We have received your question and our front desk team will be happy to assist you.'
    );
  }

  return {
    topics,
    escalate,
    needsRepair,
    replyText: parts.join(' '),
  };
}
