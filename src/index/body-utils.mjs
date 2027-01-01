import { info as slogInfo, error as slogError } from '../structured-logger.mjs';

function validateNonStreamResponse(data, opts = {}) {
  const requireTools = opts.requireTools === true;
  if (!data || typeof data !== "object") return "empty response body";

  // Errori espliciti ovunque nel body
  if (data.error) return "body.error: " + (data.error.message || JSON.stringify(data.error).slice(0, 100));
  if (data.code && data.code >= 400) return "body.code: " + data.code;
  if (data.type === "error") return "body.type=error";

  // Struttura choices
  if (!Array.isArray(data.choices) || data.choices.length === 0) return "no choices";

  const ch = data.choices[0];
  if (!ch || !ch.message) return "no message in choice[0]";

  // Contenuto vuoto (né content né tool_calls né reasoning)
  const content = ch.message.content;
  const toolCalls = ch.message.tool_calls;
  const reasoning = ch.message.reasoning_content || ch.message.reasoning;

  const hasText = typeof content === "string" && content.trim().length > 0;
  const hasTools = Array.isArray(toolCalls) && toolCalls.length > 0;
  const hasReasoning = typeof reasoning === "string" && reasoning.trim().length > 0;

  if (!hasText && !hasTools) {
    // Se ha solo reasoning, è un reasoning model troncato (max_tokens)
    if (hasReasoning) return "only reasoning, no content (max_tokens too low?)";
    return "empty content";
  }

  // Finish reason anomali
  const fr = ch.finish_reason;
  if (fr === "content_filter") return "content_filter";
  // "length" è ok se ha contenuto; è solo un warning

    // Rileva "errore" mascherato da risposta normale (200 OK con contenuto di avviso)
  if (typeof content === "string" && /run out of usage|out of credits|quota exceeded|insufficient.*balance|upgrade.*plan/i.test(content)) {
    return "provider-quota-exceeded: " + content.slice(0, 100);
  }
  // === Se la richiesta aveva tools, il modello DEVE aver chiamato almeno un tool ===
  if (requireTools && !hasTools) {
    // Eccezione: se il modello ha esplicitamente rifiutato, non è colpa sua
    const t = (content || "").toLowerCase();
    const legitRefusal = /(non posso|cannot|can't|not able|refuse|sorry.*can't)/i.test(t);
    if (!legitRefusal) {
      return "no-tool-call-but-required (model ignored tools)";
    }
  }

  return null;  // valida
}

function validateStreamAccumulated(raw, opts = {}) {
  const requireTools = opts.requireTools === true;
            // DEBUG risposta stream
            if (requireTools) {
              const toolCallMatches = raw.match(/"tool_calls"/g);
              const toolNames = [...raw.matchAll(/"name"\s*:\s*"([^"]+)"/g)].map(m => m[1]).slice(0, 5);
              slogInfo(`[RESPONSE-STREAM] tool_calls found: ${toolCallMatches?.length || 0} | names: ${toolNames.join(", ")}`);
            }
  if (!raw || raw.length === 0) return "empty stream";
    if (/^\s*data:\s*\{\s*"error"/m.test(raw)) {
      // Estrai la riga data: che contiene "error" — NON la prima riga data: {...}
      // (il primo data: può essere un keepalive con delta vuoto)
      let payload = "";
      for (const line of raw.split("\n")) {
        const t = line.trim();
        if (t.startsWith("data:") && t.includes('"error"')) {
          payload = t.slice(5).trim();
          break;
        }
      }
      if (!payload) payload = raw.slice(0, 2000);

      let innerMessage = "";
      let status = 0;
      let code = "";
      try {
        const parsed = JSON.parse(payload);
        const errObj = parsed.error || {};
        innerMessage = errObj.message || "";
        if (innerMessage && typeof innerMessage.trim !== 'function') {
           slogError(`[DEBUG SSE ERROR] innerMessage is not a string with trim: ${typeof innerMessage}, value: ${JSON.stringify(innerMessage)}`);
           innerMessage = String(innerMessage);
        }
        code = errObj.code || "";
        if (code === "model_shutdown") status = 410;
        else if (code === "model_not_found") status = 400;
        else if (/unknown provider for model|not supported|model_not_found/i.test(innerMessage)) status = 400;
        else if (/does not exist|not found|no longer available/i.test(innerMessage)) status = 404;
        else if (/quota|rate limit/i.test(innerMessage)) status = 429;
      } catch (_) {}
      slogError(`[SSE ERROR RAW] ${payload.slice(0, 600)}`);
      return { reason: "SSE contains error", status, message: innerMessage || payload.slice(0, 500) };
    }
  // Estrai l'ultimo data: {...} utile e verifica se ha contenuto
  const lines = raw.split("\n").filter(l => l.startsWith("data: "));
  if (lines.length === 0) return "no SSE data lines";

  let hasContent = false;
  let hasTools = false;
  for (const line of lines) {
    const json = line.slice(6).trim();
    if (json === "[DONE]") continue;
    try {
      const obj = JSON.parse(json);
      if (obj.error) return "SSE chunk error: " + (obj.error.message || "").slice(0, 100);
      const delta = obj.choices?.[0]?.delta;
      if (!delta) continue;
      if (typeof delta.content === "string" && delta.content.length > 0) hasContent = true;
      if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) hasTools = true;
    } catch {}
  }
  if (requireTools && !hasTools) {
    // Controlla se c'è stato un rifiuto legittimo nel testo accumulato
    const legitRefusal = /(non posso|cannot|can't|not able|refuse)/i.test(raw);
    if (!legitRefusal) {
      return "no-tool-call-but-required (model ignored tools)";
    }
  }

  if (!hasContent && !hasTools) return "stream has no content nor tool_calls";
  return null;  // valida
}
// Compressione d'emergenza: pochi messaggi ma uno è enorme (system/env_details).
// Tronca il messaggio più grande finché il totale scende sotto targetTokens.
function truncateBiggestMessage(body, targetTokens) {
  if (!body || typeof body !== "object") return null;
  const messages = body.messages;
  if (!Array.isArray(messages) || messages.length === 0) return null;

  const msgText = (m) => {
    if (typeof m.content === "string") return m.content;
    if (Array.isArray(m.content)) return m.content.map(p => p?.text || "").join("\n");
    return JSON.stringify(m.content || "");
  };
  const msgTokens = (m) => Math.ceil(msgText(m).length / 3);

  // Trova il messaggio più grande
  let idx = 0;
  for (let k = 1; k < messages.length; k++) {
    if (msgTokens(messages[k]) > msgTokens(messages[idx])) idx = k;
  }
  const big = messages[idx];
  const bigText = msgText(big);
  const bigTokens = msgTokens(big);

  // Se è già piccolo, non c'è nulla da tagliare
  if (bigTokens < 2000) return null;

  // Calcola quanti char tenere: proporzione rispetto al target
  const totalTokens = messages.reduce((s, m) => s + msgTokens(m), 0);
  const keepRatio = Math.max(0.15, Math.min(0.9, targetTokens / Math.max(1, totalTokens)));
  const keepChars = Math.max(2000, Math.ceil(bigText.length * keepRatio));
  const removedChars = bigText.length - keepChars;
  const removedTokens = Math.ceil(removedChars / 3);

  const truncated = bigText.slice(0, keepChars)
    + `\n\n[... troncato: ${removedTokens} token rimossi per limite contesto ...]`;

  const newMsg = Array.isArray(big.content)
    ? { ...big, content: [{ type: "text", text: truncated }] }
    : { ...big, content: truncated };

  const newMessages = messages.slice();
  newMessages[idx] = newMsg;
  const newBody = { ...body, messages: newMessages };
  return { body: newBody, omitted: 0, truncatedBig: true, removedTokens };
}
// ========================================
// CONTEXT COMPRESSION (sliding window per agent di coding)
// ========================================
// Mantiene: system + primo user + ultimi N messaggi.
// Rispetta i confini dei blocchi tool_call/tool result (non li spezza mai).
function compressBody(body, targetTokens) {
  if (!body || typeof body !== "object") return null;
  const messages = body.messages;
  if (!Array.isArray(messages) || messages.length === 0) return null;
  // Con pochi messaggi (2-5), la compressione strutturale non ha nulla da rimuovere.
  // Tronca direttamente il messaggio più grande.
  if (messages.length < 6) {
    return truncateBiggestMessage(body, targetTokens);
  }
  // 1. Prendi system + primo user (parte "fissa")
  const head = [];
  let i = 0;
  while (i < messages.length && messages[i].role === "system") {
    head.push(messages[i]);
    i++;
  }
  if (i < messages.length && messages[i].role === "user") {
    head.push(messages[i]);
    i++;
  }

  // 2. Trova un boundary sicuro per la coda:
  //    non deve iniziare con un "tool" orfano (deve essere user o assistant senza tool_calls pendenti).
  const TAIL_TARGET = 8;
  let tailStart = Math.max(i, messages.length - TAIL_TARGET);
  while (tailStart > i && tailStart < messages.length) {
    const m = messages[tailStart];
    if (m.role === "user" || (m.role === "assistant" && !m.tool_calls)) break;
    tailStart++;
  }
  // Se ci siamo spostati troppo avanti, non è comprimibile in modo sicuro
  if (tailStart >= messages.length - 1) return null;
  if (tailStart <= i) return null;

  // 3. Verifica che head non finisca con un assistant con tool_calls (orfano)
  //    Se sì, rimuovi l'ultimo elemento di head.
  while (head.length > 0 && head[head.length - 1].role === "assistant" && head[head.length - 1].tool_calls) {
    head.pop();
  }

  const tail = messages.slice(tailStart);
  const omitted = tailStart - i;

  const compressed = [
    ...head,
    {
      role: "user",
      content: `[Sistema: ${omitted} messaggi intermedi omessi per ridurre il contesto. Se hai bisogno di dettagli su passaggi precedenti, chiedili esplicitamente.]`
    },
    ...tail
  ];

  const newBody = { ...body, messages: compressed };
  // Verifica dimensione risultante
  // Iterative reduction instead of recursive calls to prevent Maximum call stack size exceeded
  let currentBody = newBody;
  let totalOmitted = omitted;
  let iterations = 0;
  
  while (iterations < 10) {
    const s = JSON.stringify(currentBody);
    const newTokens = Math.ceil(s.length / 3);
    if (newTokens <= targetTokens) break;

    const nextRes = truncateBiggestMessage(currentBody, targetTokens);
    if (!nextRes || !nextRes.body) break;
    currentBody = nextRes.body;
    totalOmitted += (nextRes.omitted || 0);
    iterations++;
  }

  return { body: currentBody, omitted: totalOmitted };
}

export { validateNonStreamResponse, validateStreamAccumulated, truncateBiggestMessage, compressBody };
