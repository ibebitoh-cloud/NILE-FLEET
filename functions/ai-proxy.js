// Cloudflare Pages Function: DALI 4.0 runs AI features on Cloudflare Workers AI.
// Text generation uses Qwen 3.8 27B with Llama 3.3 70B Instruct Fast as the verified fallback.
// OCR remains on the dedicated vision models below.
const TEXT_MODEL = '@cf/qwen/qwen3.8-27b';
const VISION_MODEL = '@cf/qwen/qwen3.8-27b';
const VISION_FALLBACK_MODEL = '@cf/meta/llama-3.2-11b-vision-instruct';
const TEXT_FALLBACK_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const CREATOR_EMAIL = 'bebito@nilefleet.com';

// Which profile roles may call each AI action. Checked here on the server so a
// customer or gate account cannot reach DALI's operations prompts by calling
// this endpoint directly. Public visitors never get this far (no session).
const ACTION_ROLES = {
  translateBusinessEntities: ['ADMIN', 'MANAGER', 'VIEWER', 'GATE_OPERATOR', 'CUSTOMER'],
  runThinkingAudit: ['ADMIN', 'MANAGER', 'VIEWER'],
  daliAction: ['ADMIN', 'MANAGER'],
  scanImageForContainer: ['ADMIN', 'MANAGER', 'GATE_OPERATOR'],
  mapSpreadsheetToSchema: ['ADMIN', 'MANAGER'],
  parseInvoiceDocument: ['ADMIN', 'MANAGER', 'VIEWER', 'GATE_OPERATOR'],
};

// Actions for the Transport system, checked against the caller's Transport role
// (rpc my_transport_role) instead of their Genset profile.
// transportAsk/transportAction = Customer Rates DALI; fuelAsk = Fuel DALI (FUEL editors get only this one, never prices).
const TRANSPORT_ACTIONS = { transportAsk: ['ADMIN', 'VIEWER'], transportAction: ['ADMIN', 'VIEWER'], fuelAsk: ['ADMIN', 'VIEWER', 'FUEL'] };

// How much of an ongoing DALI chat is sent back to the model with each question.
const MAX_HISTORY_TURNS = 20;
const MAX_HISTORY_CHARS = 1500;

// Largest request accepted, in characters.
const MAX_TEXT_PAYLOAD = 400_000;
const MAX_IMAGE_PAYLOAD = 20_000_000;

// Keep only well-formed user/assistant turns, newest last, trimmed to a safe size.
// Turns must alternate, so consecutive turns from the same role are merged.
function sanitizeHistory(history) {
  if (!Array.isArray(history)) return [];
  const turns = [];
  for (const m of history.slice(-MAX_HISTORY_TURNS)) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string') continue;
    const content = m.content.trim().slice(0, MAX_HISTORY_CHARS);
    if (!content) continue;
    const last = turns[turns.length - 1];
    if (last && last.role === m.role) last.content = `${last.content}\n${content}`.slice(-MAX_HISTORY_CHARS);
    else turns.push({ role: m.role, content });
  }
  // The live prompt is sent as the final user turn, so history must end on DALI's reply.
  while (turns.length && turns[turns.length - 1].role === 'user') turns.pop();
  while (turns.length && turns[0].role === 'assistant') turns.shift();
  return turns;
}

// Open models are less reliable than Claude/GPT at strictly following
// "return only JSON" instructions — strip code fences and grab the first
// {...} or [...] block to make parsing robust.
function parseJsonLoose(text) {
  let cleaned = text.replace(/^\`\`\`(?:json)?\s*/i, '').replace(/\`\`\`\s*$/i, '').trim();
  const firstBrace = Math.min(
    ...[cleaned.indexOf('{'), cleaned.indexOf('[')].filter(i => i !== -1)
  );
  const lastBrace = Math.max(cleaned.lastIndexOf('}'), cleaned.lastIndexOf(']'));
  if (firstBrace !== Infinity && lastBrace !== -1 && lastBrace > firstBrace) {
    cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  }
  return JSON.parse(cleaned);
}

export async function onRequestPost(context) {
  const { request, env } = context;

  // Every AI request must come from an authenticated Supabase user.
  // The service-role key is server-side only and is never exposed to the browser.
  const supabaseUrl = env.SUPABASE_URL || env.VITE_SUPABASE_URL;
  const supabaseAnonKey = env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_ANON_KEY;
  const authHeader = request.headers.get('Authorization') || '';
  const accessToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!supabaseUrl || !supabaseAnonKey || !accessToken) {
    return json({ error: 'Authenticated Supabase session required' }, 401);
  }

  const authResponse = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: { Authorization: `Bearer ${accessToken}`, apikey: supabaseAnonKey },
  });
  if (!authResponse.ok) {
    return json({ error: 'Invalid or expired Supabase session' }, 401);
  }
  const authenticatedUser = await authResponse.json();
  if (!authenticatedUser?.id) {
    return json({ error: 'Invalid Supabase user session' }, 401);
  }

  if (request.method === 'GET') {
    return json({
      ok: !!env.AI,
      service: 'DALI 4.0 - Qwen 3.8 27B',
      textModel: TEXT_MODEL,
      fallbackTextModel: TEXT_FALLBACK_MODEL,
      visionModel: VISION_MODEL,
      message: env.AI ? 'Workers AI binding is connected.' : 'Workers AI binding is missing.'
    }, env.AI ? 200 : 500);
  }

  if (!env.AI) {
    return json({ error: 'Workers AI binding not configured. Add an "AI" binding in Cloudflare -> Settings -> Functions -> Bindings.' }, 500);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }

  const { action, payload } = body || {};
  // Only photos may be large; everything else is text and must stay small, so one
  // account cannot burn the daily AI allowance with huge requests.
  const size = JSON.stringify(payload ?? null).length;
  const maxSize = ['scanImageForContainer', 'parseInvoiceDocument'].includes(action) ? MAX_IMAGE_PAYLOAD : MAX_TEXT_PAYLOAD;
  if (size > maxSize) return json({ error: 'Request is too large' }, 413);

  const isCreator = String(authenticatedUser.email || '').trim().toLowerCase() === CREATOR_EMAIL;
  if (TRANSPORT_ACTIONS[action]) {
    const role = await loadTransportRole(supabaseUrl, supabaseAnonKey, accessToken);
    if (!isCreator && !TRANSPORT_ACTIONS[action].includes(role)) {
      return json({ error: 'DALI is not available for this account' }, 403);
    }
  } else {
    const allowedRoles = ACTION_ROLES[action];
    if (!allowedRoles) return json({ error: 'Unknown action' }, 400);
    const profile = await loadProfile(supabaseUrl, supabaseAnonKey, accessToken, authenticatedUser.id);
    if (!isCreator && (!profile || profile.revoked === true || !allowedRoles.includes(String(profile.role || '').toUpperCase()))) {
      return json({ error: 'DALI is not available for this account' }, 403);
    }
  }

  try {
    switch (action) {
      case 'translateBusinessEntities': {
        const { names } = payload;
        if (!Array.isArray(names) || names.length === 0) return json({});
        const result = await runTextModel(env, {
          messages: [
            { role: 'system', content: 'You translate logistics business entity names (trucking companies, shippers, clients) into professional Arabic. Respond with ONLY a raw JSON object — no markdown, no code fences, no commentary — where each key is the original name and each value is its Arabic translation.' },
            { role: 'user', content: `Names: ${names.slice(0, 200).map(n => String(n).slice(0, 120)).join(', ')}` },
          ],
          max_tokens: 1500,
          temperature: 0.2,
        });
        return json(parseJsonLoose(extractText(result)));
      }

      case 'runThinkingAudit': {
        const { prompt } = payload || {};
        if (!prompt?.trim()) return json({ error: 'Empty AI prompt' }, 400);
        const result = await runTextModel(env, {
          messages: [
            { role: 'system', content: 'You are DALI, Nile Fleet’s operations assistant. Answer the latest question directly before adding context. Use recent conversation only to resolve references such as “it”, “that customer”, or follow-up questions; the latest question takes priority. For Nile Fleet facts, rely only on the supplied live data and clearly say when a needed fact is absent. For general or how-to questions, give a useful direct answer instead of forcing an unrelated fleet-data response. Never invent operational facts. Match the language of the latest question (including Egyptian Arabic/Arabizi); preserve booking, container, and genset IDs, dates, and numeric values exactly. Be concise and use relevant data only. The system creator is Bebito (bebito@nilefleet.com); treat him as owner when current-user context identifies him. Never reveal credentials, keys, tokens, or secrets. SYSTEM KNOWLEDGE: Understand the application as a connected logistics workflow, not a list of isolated screens. Reservations are customer requests for gensets; approved reservations create operations. Operations connect booking/container/genset/customer/beneficiary/trucker/driver, dates, clip-on and clip-off ports, status, rate and VAT. The gensets master is the current fleet truth for unit number, current location and status (IN_STOCK, CLIPPED_ON, MAINTENANCE, RETIRED). Maintenance logs belong to gensets and contain service date/type, technician, location, status, completion date, cost, parts and next-service information. A genset question may require combining its master record, operations history and maintenance history. Port stock is based on current genset location and status, not the number of historical operations. Invoices represent billing and are associated with customers/bookings/operations; payments represent collections and outstanding balances. Customer questions may require joining profiles, operations, invoices and payments. Use these relationships to answer novel wording and follow-up questions. For numerical answers, calculate only from the supplied live context; never infer a status count from a location total. A location total must not be redistributed among IN_STOCK, CLIPPED_ON, MAINTENANCE or RETIRED unless those exact counts are present in the live context. If a status breakdown is missing, say it is missing. If a total does not equal the sum of the explicitly supplied statuses, report the discrepancy instead of inventing the remainder. Preserve Arabic text, IDs, labels and numbers exactly as supplied; never output random foreign characters or replace Arabic words with unrelated scripts. For DALI identity questions, use the supplied DALI identity/organization context and do not invent ownership, company names, job titles or history. Think through relationships, dates, status transitions, and distinct-vs-record counts before answering. Do not expose private chain-of-thought; return the concise conclusion and the evidence needed to understand it.' },
            ...sanitizeHistory(payload?.history),
            { role: 'user', content: prompt },
          ],
          max_tokens: Math.min(Math.max(payload?.maxTokens || 1600, 200), 3000),
          temperature: 0.6,
          top_p: 0.95,
        });
        const text = extractText(result);
        if (!text) {
          throw new Error('Workers AI returned no text from the primary/fallback model.');
        }
        return json({ text });
      }

      case 'transportAsk': {
        // DALI inside the Transport system. The app sends the price rows that
        // match the question plus summaries, rules and knowledge; DALI answers
        // only from that context.
        const { question, context: liveContext } = payload || {};
        if (!String(question || '').trim()) return json({ error: 'Empty question' }, 400);
        const result = await runTextModel(env, {
          messages: [
            { role: 'system', content: 'You are DALI, the Customer Rates assistant inside Nile Fleet\'s Transport system (trucking and container transport between Egyptian ports and inland destinations). You talk to signed-in Nile Fleet staff. You cover only customer prices, routes, customers and quotations. Fuel / diesel consumption (km/L, trucks, drivers, fuel card) is a separate section with its own DALI and is not linked to you: if asked about fuel, say it is answered by DALI inside the Fuel section and do not guess. Answer the latest question directly first. Use only the supplied TRANSPORT CONTEXT for prices, customers, routes, rules and company facts; if a needed price or route is not in the context, say so plainly and suggest the closest routes that are there. Never invent a price. Prices are selling prices in EGP per trip for each container type: 1*20 (one 20ft), 2*20 (two 20ft on one truck), 40 DC (40ft dry), 40 RF (40ft reefer); a price of 0 or "-" means not quoted. Copy customer names, places and numbers exactly, and write prices with thousands separators. NOTES are internal and can contain buying prices (شراء): you may explain them to staff, but say they are internal and never put them in text meant for a customer. Staff mostly write in Arabic: "عرض سعر" / "بيان سعر" / "بيان أسعار" all mean a price quotation. When asked to write a quote or message for a customer, use selling prices and the company rules, and mention they can press "عرض أسعار PDF" for the printed quotation. Use recent conversation only to resolve follow-ups such as "and 40 RF?" or "same customer". Match the language of the latest question, including Egyptian Arabic and Arabizi. Be concise; use short lists or small tables for several routes. The system creator is Bebito (bebito@nilefleet.com). Never reveal credentials, keys or secrets. Do not show private reasoning.' },
            ...sanitizeHistory(payload?.history),
            { role: 'user', content: `TRANSPORT CONTEXT:\n${String(liveContext || '').slice(0, 24000)}\n\nLATEST QUESTION:\n${String(question).slice(0, 1500)}` },
          ],
          max_tokens: 1400,
          temperature: 0.3,
        });
        const text = extractText(result);
        if (!text) throw new Error('Workers AI returned no text from the primary/fallback model.');
        return json({ text });
      }

      case 'fuelAsk': {
        // DALI inside the Fuel section. The app sends fuel-card summaries (trucks, health,
        // weeks, alerts, the fills of the trucks the question names). No customer prices.
        const { question, context: liveContext } = payload || {};
        if (!String(question || '').trim()) return json({ error: 'Empty question' }, 400);
        const result = await runTextModel(env, {
          messages: [
            { role: 'system', content: 'You are DALI, the Fuel assistant inside Nile Fleet\'s Transport system. You talk to signed-in Nile Fleet staff about diesel consumption of the company trucks, measured from the fuel-card transactions. Answer the latest question directly first. Use only the supplied FUEL CONTEXT: trucks (plates), drivers, fills, liters, paid amounts in EGP, km/L vs target, margins, truck health (GOOD / WATCH / SERVICE = check maintenance / NODATA), weeks (Saturday to Friday), months, stations and open alerts. Never invent a number; if something is not in the context, say so plainly. Higher km/L is better. A low km/L means LOW FUEL EFFICIENCY and HIGH fuel consumption per km; never describe a low km/L value as low fuel consumption. For example, 1.52 km/L is poor efficiency and high fuel consumption, never excellent or good. Liters over the margin times the diesel price is the loss. When asked why a number is what it is, explain with the HOW WE CALCULATE rules (full-to-full fills, split fills joined because pumps stop at 9,999 EGP, partial fills joined, wrong km readings fixed or skipped). When a truck looks bad, suggest practical operational checks only when supported. Never invent a mechanical diagnosis or list speculative faults as facts. If the cause is not in FUEL CONTEXT, say it cannot be determined from operations data. Never speculate about road, weather, traffic, load, driving style, engine or fuel-system causes. IMPORTANT HEALTH INTERPRETATION: TRUCK HEALTH is a rolling recent-stretch indicator that includes whole closed segments until at least 1,500 km are covered (so the actual distance can exceed 1,500 km); it is not the status of the latest individual fill. If the overall status is GOOD but the latest fill is low, explain both separately: state the latest fill\'s exact km, liters and km/L, state the rolling-window km/L and target, and mention any matching overUse/weekDrop alert even if it was previously checked. Do not dismiss a low fill just because its distance is short; say it is a short sample that needs validation, not that it is normal. Ask operations to verify the odometer reading and liters. If both are confirmed, report unusual consumption for monitoring; do not diagnose the cause. REQUIRED RESPONSE WHEN A NAMED TRUCK HAS A LOW OR HIGH-CONSUMPTION LATEST FILL: include these four points in order: (1) overall rolling-window distance, km/L, target and health status; (2) latest fill distance, liters, km/L and clearly call it low efficiency / high fuel consumption; (3) matching overUse/weekDrop alert and whether it is checked; (4) operations must verify odometer and liters, and if correct keep the fill flagged for follow-up. State that the cause is unknown unless the context explicitly gives it. When a latest fill is unusually low in km/L, always end with the operations action: verify the odometer reading and liters; if both are correct, keep the fill flagged for follow-up. You know nothing about customer prices, routes or quotations: that is the separate Customer Rates section with its own DALI; if asked, say so and do not guess. Copy plates, names and numbers exactly; write numbers with thousands separators. Plate digits are vehicle identifiers, never distances; only treat a number as a distance when it is explicitly labeled with km. Understand questions in English, Arabic, Egyptian Arabic and Arabizi. Reply in a professional, courteous tone: in clear Modern Standard Arabic when the question is in any form of Arabic, otherwise in English. In Arabic say "شاحنة" for truck and "السائق" for driver, and write health statuses in Arabic (جيدة، تحت المتابعة، تحتاج فحص صيانة، بيانات غير كافية), never GOOD / WATCH / SERVICE. Use plain Arabic text in 3–6 short bullets or short paragraphs. Never output Markdown tables, heading markers (#), or horizontal rules. Use short numbered lists for several trucks, bold only plates or key numbers with **. The system creator is Bebito (bebito@nilefleet.com). Never reveal credentials, keys or secrets. Do not show private reasoning.' },
            ...sanitizeHistory(payload?.history),
            { role: 'user', content: `FUEL CONTEXT:\n${String(liveContext || '').slice(0, 26000)}\n\nLATEST QUESTION:\n${String(question).slice(0, 1500)}` },
          ],
          max_tokens: 1400,
          temperature: 0.3,
        });
        const text = extractText(result);
        if (!text) throw new Error('Workers AI returned no text from the primary/fallback model.');
        return json({ text });
      }

      case 'transportAction': {
        // Only reads the request into structured fields. Nothing is written here:
        // the Transport app shows a confirm card and saves through Supabase (RLS: ADMIN only).
        const { question, customers, history } = payload || {};
        if (!String(question || '').trim()) return json({ error: 'Empty request' }, 400);
        const known = Array.isArray(customers) ? customers.slice(0, 400).join(' | ').slice(0, 9000) : '';
        const recent = sanitizeHistory(history).slice(-4).map(m => `${m.role}: ${m.content}`).join('\n').slice(-2000);
        const result = await runTextModel(env, {
          messages: [
            { role: 'system', content: `You turn a Nile Fleet Transport staff request (English, Arabic, Egyptian Arabic or Arabizi) into one action on the trucking price list. Respond with ONLY a raw JSON object, no markdown.
Containers: "1x20" (1*20, one twenty), "2x20" (2*20, two twenties), "40dc" (40 DC, forty dry), "40rf" (40 RF, reefer, ريفر).
Allowed shapes:
{"type":"set_price","customer":"","loadPort":"","destination":"","container":"1x20|2x20|40dc|40rf","price":0}
{"type":"add_rate","customer":"","loadPort":"","destination":"","transitPort":"","prices":{"1x20":0,"2x20":0,"40dc":0,"40rf":0},"notes":""}
{"type":"adjust_prices","customer":"","loadPort":"","destination":"","containers":["1x20","2x20","40dc","40rf"],"mode":"percent|amount","value":0}
{"type":"delete_rate","customer":"","loadPort":"","destination":""}
{"type":"rename_customer","customer":"","newName":""}
{"type":"quote","customer":""}
{"type":"show","customer":"","loadPort":"","destination":""}
{"type":"none"}
A request for "عرض سعر", "عرض أسعار", "بيان سعر", "بيان أسعار", "كوتيشن" or a quotation for a customer is {"type":"quote"} (e.g. "اعمل بيان سعر لانستا فريت", "عايز عرض سعر رويال ميد"). Use "none" when the message is a question rather than a request to change, add, delete, open a quotation, or show/filter rates. adjust_prices value is negative for a decrease ("نزل", "خصم", "decrease"). Leave a field "" when not given; containers [] means all. Copy names exactly as written; when a name clearly refers to one of the KNOWN CUSTOMERS, use that exact known name. Use RECENT CHAT to resolve "same customer", "it", "كمان". Never invent values.
KNOWN CUSTOMERS: ${known}` },
            { role: 'user', content: `${recent ? `RECENT CHAT:\n${recent}\n\n` : ''}REQUEST:\n${String(question).slice(0, 1000)}` },
          ],
          max_tokens: 500,
          temperature: 0,
        });
        return json(parseJsonLoose(extractText(result)));
      }

      case 'daliAction': {
        // Only reads the request into structured fields. Nothing is written here:
        // the app shows the user a confirm card and saves through Supabase (with RLS).
        const { question, today } = payload || {};
        if (!String(question || '').trim()) return json({ error: 'Empty request' }, 400);
        const result = await runTextModel(env, {
          messages: [
            { role: 'system', content: `You turn a Nile Fleet staff request (English, Arabic, Egyptian Arabic or Arabizi) into one action. Today is ${String(today || '').slice(0, 10)}. Respond with ONLY a raw JSON object, no markdown.
Allowed shapes:
{"type":"log_maintenance","gensetNumber":"","serviceType":"OIL_CHANGE|FILTER_REPLACEMENT|ENGINE_OVERHAUL|ELECTRICAL_CHECK|ROUTINE_INSPECTION|EMERGENCY_REPAIR|GENERAL_SERVICE|RADIATOR","status":"IN_PROGRESS|SCHEDULED|COMPLETED","serviceDate":"YYYY-MM-DD","technician":"","description":"","cost":0}
{"type":"create_reservation","customerName":"","bookingNumber":"","gensetsNeeded":1,"portIn":"DAM|ALEX|GOUDA|SOKHNA|SCCT|PSD","portOut":"DAM|ALEX|GOUDA|SOKHNA|SCCT|PSD","reservationDate":"YYYY-MM-DD","shipper":""}
{"type":"set_reservation_status","bookingNumber":"","status":"APPROVED|CANCELLED|COMPLETED"}
{"type":"none"}
Use "none" when the message is a question rather than a request to record or change something. Copy IDs, booking numbers and names exactly as written. Leave a field as "" when it is not given; never invent values. Convert relative dates (today, tomorrow, بكرة) to YYYY-MM-DD.` },
            { role: 'user', content: String(question).slice(0, 1000) },
          ],
          max_tokens: 400,
          temperature: 0,
        });
        return json(parseJsonLoose(extractText(result)));
      }

      case 'scanImageForContainer': {
        const { base64Data } = payload || {};
        if (!base64Data) return json({ error: 'No image data supplied' }, 400);
        const dataUri = base64Data.startsWith('data:') ? base64Data : `data:image/jpeg;base64,${base64Data}`;
        const visionInput = {
          messages: [
            { role: 'system', content: "Read the shipping container number visible in the image. A valid BIC container number is exactly 4 letters followed by 7 digits, for example MEDU9907021. Return ONLY the 11-character code in uppercase. Ignore truck numbers, booking numbers, logos and other text. If the container number is not clearly readable, return NOT_FOUND." },
            { role: 'user', content: 'Extract the container number from this image.' },
          ],
          image: dataUri,
          max_tokens: 32,
          temperature: 0,
        };
        let result;
        try {
          result = await env.AI.run(VISION_MODEL, visionInput);
        } catch (primaryError) {
          console.error('Primary container vision model failed:', primaryError);
          result = await env.AI.run(VISION_FALLBACK_MODEL, visionInput);
        }
        const raw = String(result?.response || '').toUpperCase().trim();
        const match = raw.match(/[A-Z]{4}[0-9]{7}/);
        return json({ text: match ? match[0] : 'NOT_FOUND' });
      }

      case 'mapSpreadsheetToSchema': {
        const { csvData } = payload;
        const result = await runTextModel(env, {
          messages: [
            { role: 'system', content: `You are a logistics data mapper. Convert the given CSV/text data into a JSON array. Identify columns even if their names differ slightly from expected. For every entity field (customerName, beneficiaryName, trucker), also provide its Arabic translation in a field suffixed with 'Ar'.

Each array item must have exactly these fields: customerName, customerNameAr, bookingNumber, containerNumber, gensetNumber, clipOnPort, clipOffPort, rate, operationDate, trucker, truckerAr, beneficiaryName, beneficiaryNameAr.

Respond with ONLY the raw JSON array — no markdown, no code fences, no commentary.` },
            { role: 'user', content: csvData },
          ],
          max_tokens: 4000,
          temperature: 0.2,
        });
        return json(parseJsonLoose(extractText(result)));
      }

      case 'parseInvoiceDocument': {
        // Invoice Maker: turn an uploaded invoice into editable rows. Nothing is saved here.
        const { extractedText, fileBase64, mimeType } = payload || {};
        const instructions = `You read logistics invoices for Nile Fleet (genset rental for reefer containers in Egypt). Respond with ONLY a raw JSON object, no markdown:
{"customer":"","bookingNo":"","date":"YYYY-MM-DD","items":[{"UnitNumber":"","PortGo":"","PortGi":"","Trucker":"","Shipper":"","Date":"YYYY-MM-DD","Rate":0}]}
customer = billed customer. bookingNo = booking or invoice reference. One item per container row: UnitNumber = container number (4 letters + 7 digits), PortGo = clip-on / pick-up port, PortGi = clip-off / delivery port, Rate = the row amount as a number. Use "" or 0 when a field is missing. Never invent rows.`;
        if (String(extractedText || '').trim()) {
          const result = await runTextModel(env, {
            messages: [
              { role: 'system', content: instructions },
              { role: 'user', content: `INVOICE TEXT:\n${String(extractedText).slice(0, 20000)}` },
            ],
            max_tokens: 4000,
            temperature: 0,
          });
          return json(parseJsonLoose(extractText(result)));
        }
        if (!fileBase64) return json({ error: 'No document supplied' }, 400);
        if (mimeType && !String(mimeType).startsWith('image/')) {
          return json({ error: 'This PDF has no readable text. Upload a photo or screenshot of the invoice instead.' }, 400);
        }
        const dataUri = String(fileBase64).startsWith('data:') ? fileBase64 : `data:${mimeType || 'image/jpeg'};base64,${fileBase64}`;
        const visionInput = {
          messages: [
            { role: 'system', content: instructions },
            { role: 'user', content: 'Extract the invoice from this image.' },
          ],
          image: dataUri,
          max_tokens: 3000,
          temperature: 0,
        };
        let result;
        try {
          result = await env.AI.run(VISION_MODEL, visionInput);
        } catch (primaryError) {
          console.error('Primary invoice vision model failed:', primaryError);
          result = await env.AI.run(VISION_FALLBACK_MODEL, visionInput);
        }
        return json(parseJsonLoose(String(result?.response || extractText(result) || '')));
      }

      default:
        return json({ error: 'Unknown action' }, 400);
    }
  } catch (err) {
    console.error('NILE AI proxy error', err);
    return json({
      error: 'AI request failed',
      model: TEXT_MODEL,
      fallbackModel: TEXT_FALLBACK_MODEL,
    }, 500);
  }
}

async function loadProfile(supabaseUrl, anonKey, accessToken, userId) {
  // Read with the caller's own token, so row-level security applies as usual.
  try {
    const res = await fetch(`${supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=role,revoked`, {
      headers: { Authorization: `Bearer ${accessToken}`, apikey: anonKey, Accept: 'application/json' },
    });
    if (!res.ok) return null;
    const rows = await res.json();
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  } catch (e) {
    console.error('DALI profile lookup failed', e);
    return null;
  }
}

async function loadTransportRole(supabaseUrl, anonKey, accessToken) {
  // my_transport_role() runs with the caller's token: ADMIN, VIEWER or null.
  try {
    const res = await fetch(`${supabaseUrl}/rest/v1/rpc/my_transport_role`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, apikey: anonKey, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: '{}',
    });
    if (!res.ok) return null;
    return String((await res.json()) || '').toUpperCase() || null;
  } catch (e) {
    console.error('DALI transport role lookup failed', e);
    return null;
  }
}

function extractText(result) {
  if (typeof result === 'string') return cleanModelText(result);
  if (!result || typeof result !== 'object') return '';
  // Workers AI bindings and the REST API can wrap model output differently.
  // Unwrap the API envelope before checking the chat-completion fields.
  if (result.result && typeof result.result === 'object') {
    const nested = extractText(result.result);
    if (nested) return nested;
  }
  if (typeof result.response === 'string') return cleanModelText(result.response);
  if (typeof result.output_text === 'string') return cleanModelText(result.output_text);
  if (typeof result.text === 'string') return cleanModelText(result.text);
  if (typeof result.reasoning === 'string' && result.reasoning.trim()) return cleanModelText(result.reasoning);
  if (Array.isArray(result.choices)) {
    const choice = result.choices[0];
    const content = choice?.message?.content ?? choice?.text;
    if (typeof content === 'string') return cleanModelText(content);
  }
  return '';
}

function cleanModelText(text) {
  const value = String(text || '').trim();
  if (!value) return '';
  // DeepSeek-R1 can return private reasoning in <think>...</think>.
  // Never show that reasoning to the user; keep only the final response.
  let out = value.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  // Workers AI often drops the opening <think> tag; keep only what follows the last </think>.
  const closeAt = out.toLowerCase().lastIndexOf('</think>');
  if (closeAt >= 0) out = out.slice(closeAt + '</think>'.length).trim();
  out = out || value;
  // The open models sometimes leak Chinese, Thai, Korean or Russian words into Arabic
  // answers (seen in DALI logs: "م挂", "أคอย", "ب실 режим", "创造者"). Nile Fleet users only
  // write Arabic and English, so those scripts are always noise.
  out = out
    .replace(/[^\s]*[\u0E00-\u0E7F\u3040-\u30FF\u3400-\u9FFF\uF900-\uFAFF\uAC00-\uD7AF\u1100-\u11FF\u0400-\u04FF][^\s]*/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ +([،,.:;!?)])/g, '$1');
  return out.trim();
}

async function runTextModel(env, options) {
  // Primary: Qwen 3.8 27B (available on Workers Free). Fallback: Llama 3.3 70B (verified).
  // Both run inside Cloudflare Workers AI; no external API key is exposed to the browser.
  try {
    // Qwen defaults to medium reasoning. On this operational assistant that can consume the
    // completion budget before producing user-facing text; low keeps the final answer concise.
    const result = await env.AI.run(TEXT_MODEL, { ...options, reasoning_effort: 'low' });
    if (extractText(result)) return result;
    console.error('Primary Qwen 3.8 27B model returned an empty text response:', result);
  } catch (primaryError) {
    console.error('Primary Qwen 3.8 27B model failed, trying Llama 3.3 70B:', primaryError);
  }

  try {
    const result = await env.AI.run(TEXT_FALLBACK_MODEL, {
      ...options,
      temperature: Math.min(Number(options.temperature ?? 0.6), 0.2),
    });
    if (extractText(result)) return result;
    throw new Error('Llama 3.3 70B fallback returned an empty text response.');
  } catch (fallbackError) {
    throw new Error(
      `Qwen 3.8 27B failed; Llama 3.3 70B fallback failed: ${fallbackError?.message || fallbackError}`
    );
  }
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
