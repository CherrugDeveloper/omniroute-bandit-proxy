# Piano di Miglioramento del Sistema OmniRoute Bandit Proxy

## Obiettivo
Creare un sistema robusto che garantisca continuità operativa, visualizzazione in tempo reale, efficienza delle risorse, logging efficace e apprendimento automatico dei modelli.

## Analisi della Situazione Attuale

### Dashboard Metrics fornita:
- **Richieste:** 18
- **Osservazioni:** 28
- **Osservazioni OK:** 7
- **Successo:** 25%
- **Qualità:** 0.751
- **Latenza:** 2.5s
- **Free attivi:** 2

### Issue Identificati:
1. Alto tasso di errori (75% fallimenti)
2. Molti provider con errori di configurazione (cfp, dva, cxa, nc)
3. Modelli punishiti per diversi motivi (auth-expired, provider-misconfigured)
4. Training daemon inattivo

---

## Piano di Implementazione

### ✅ FASE 1 COMPLETATA: Aumento della Robustezza delle Punizioni (Continuità operativa)

#### Obiettivo: Punizioni più rigide e durature

**Modifica 1.1: `config/bandit.json` - Aumento soglie punishments** ✅
- Aggiornato timeout esteso da 300s a 600s
- Aggiornato pattern 502/503/504 da cooldown 60s a 300s
- Aggiunte durate escalation per errori critici
- Aggiornati timeout 429/cooldown da 300s a 600s

**Modifica 1.2: Aggiornare pattern transient-404 e stream-error** ✅
- transient-404: 30s → 120s
- stream-error: 30s → 60s
- Aggiunto flag `escalation: true` per tracciamento migliorato

---

### FASE 2: Ottimizzazione delle Risorse (CPU/RAM)

#### Obiettivo: Interfaccia non saturante

**Modifica 2.1: Aggiungere polling intelligente con backoff**
- Implementare rate limiting per le chiamate API dashboard
- Usare `requestIdleCallback` per aggiornamenti DOM non critici
- Cache per 30s i risultati delle query pesanti

**Modifica 2.2: RingBuffer per recent requests**
```javascript
// Aggiornare da 5 a 50 entries (già implementato in v0.53.23)
this.recentRequests = new RingBuffer(50);
```

#### File da modificare:
- `src/bandit.mjs` - Aggiungere cache e throttle per stats
- `public/dashboard.html` - Implementare lazy loading e throttling UI

---

### FASE 3: Dashboard UI Migliorata

#### Obiettivo: Interfaccia chiara e tempo reale

**Modifica 3.1: Aggiungere sezioni nuove**

1. **Panel "Continuità Operativa"**
   - Stato attuale provider (attivo/inattivo)
   - Percentuale uptime
   - Tempo di ripristino stimato

2. **Panel "Performance per Livello"**
   - Top 10 modelli veloci (< 2s latency)
   - Top 10 modelli efficienti (high avg reward)
   - Bottom 10 modelli (da monitorare)

3. **Panel "Health Status"**
   - Stato training daemon
   - Eventi punishments recenti (ultimi 30 min)
   - Alert critici

**Modifica 3.2: Aggiungere WebSocket per push updates**
```javascript
// WebSocket per notifiche push in tempo reale
const ws = new WebSocket('ws://localhost:8080/v1/ws');
ws.onmessage = (event) => {
  const data = JSON.parse(event.data);
  updateDashboard(data);
};
```

#### File da modificare:
- `public/dashboard.html` - Aggiungere nuovi panel e WebSocket
- `public/sw.js` - Aggiornare service worker per caching

---

### FASE 4: Sistema di Logging Avanzato

#### Obiettivo: Debug facilitato

**Modifica 4.1: Log Structure migliorato**
- Aggiungere `category` a tutti i log
- Aggiungere `model_performance` con metriche latenza/ritorno
- Implementare log rotation (massimo 100MB per file)

**Modifica 4.2: Aggiungere endpoint di debug**
```
GET /v1/debug/metrics - Metriche performace
GET /v1/debug/punishments - Tutte le punizioni recenti
GET /v1/debug/provider-status - Stato dettagliato provider
```

**Modifica 4.3: Aggiungere log categorization**
```javascript
// Nuove categorie log:
// - PERFORMANCE: latenza, throughput
// - PUNISHMENT: tutti gli eventi di punizione
// - SELECTION: scelta modelli
// - DEBUG: dettagli tecnici
```

#### File da modificare:
- `src/structured-logger.mjs` - Aggiungere nuove categorie
- `src/events.mjs` - Strutturare meglio gli eventi

---

### FASE 5: Sistema di Apprendimento Automatico

#### Obiettivo: Penalizzare/premiare in base a performance

**Modifica 5.1: Aggiungere metriche di performance aiuto-model**
```sql
-- Nuove colonne da aggiungere:
ALTER TABLE models ADD COLUMN avg_latency REAL DEFAULT 0;
ALTER TABLE models ADD COLUMN success_rate REAL DEFAULT 1.0;
ALTER TABLE models ADD COLUMN last_latency_check REAL DEFAULT 0;
```

**Modifica 5.2: Implementare penalizzazione per lentezza**
```javascript
// Logiche di penalizzazione:
// - Latenza > 5s: riduci reward del 20%
// - Latenza > 10s: riduci reward del 50%
// - Success rate < 50%: riduci reward del 30%
```

**Modifica 5.3: Implementare premio per modelli efficienti**
```javascript
// Logiche di premiazione:
// - Latenza < 1s con reward > 0.8: +0.1 al reward
// - Success rate 100%: +0.05 al reward
// - N > 100 e avg reward > 0.7: bonus UCB1
```

**Modifica 5.4: Aggiornare algoritmo UCB1**
```javascript
// UCB1 con fattore di performance:
// score = avg_reward + sqrt(2 * ln(N) / n) * performance_bonus
// performance_bonus = (1 - avg_latency/10) * success_rate
```

#### File da modificare:
- `src/bandit.mjs` - Aggiungere logica performance rating
- Aggiungere migrazione colonne nuove

---

### FASE 6: Selezione Modelli Avanzata

#### Obiettivo: Selezione automatica per capacità

**Modifica 6.1: Filtro per immagini**
```javascript
// Quando richiesta include image:
const imageModels = this.db.prepare(`
  SELECT id FROM catalog 
  WHERE supports_image_generation = 1 
  AND capability = 'image'
  AND (permanent = 0 OR degraded = 0)
  AND cooldown_until < ?
`).getAll(Date.now());
```

**Modifica 6.2: Filtro per vision**
```javascript
// Quando richiesta include vision input:
const visionModels = this.db.prepare(`
  SELECT id FROM catalog 
  WHERE supports_vision = 1 
  AND capability = 'chat_completion'
  AND (permanent = 0 OR degraded = 0)
`).getAll(Date.now());
```

**Modifica 6.3: Filtro modelli non impiegabili**
```javascript
// Eliminare automaticamente:
// - Modelli con is_paid=1 quando PRICING_FILTER=free-only
// - Modelli tool-required quando non ci sono tools
// - Modelli vision-required quando input non è immagine
// - Modelli embedding quando non è richiesto
```

#### File da modificare:
- `src/bandit.mjs` - Aggiungere metodi filter per capability
- Aggiornare `selectModel()` per capability-aware selection

---

### FASE 7: Controlli di Sicurezza Aggiuntivi

#### Obiettivo: Prevenire cascade bans

**Modifica 7.1: Migliorare il cascade guard**
```javascript
// Nuovi parametri per cascade prevention:
this.cascadeThreshold = {
  modelFailures: 3,
  providerFailureRatio: 0.8,
  timeWindowMs: 300000 // 5 minuti
};
```

**Modifica 7.2: Timeout model di default**
- Aggiornare `UPSTREAM_TIMEOUT_MS` da 20000ms a 60000ms (già in AGENTS.md)

#### File da modificare:
- `src/bandit.mjs` - Aggiornare logica cascade guard

---

## Struttura del Codice

### File Principali Interferiti:

```
omniroute-bandit-proxy/
├── config/
│   └── bandit.json              # ✅ Aggiornato
├── src/
│   ├── bandit.mjs               # Logica principale
│   ├── structured-logger.mjs    # Logging
│   ├── events.mjs              # Eventi punishment
│   └── modes-registry.mjs      # Multiplicatori modes
├── public/
│   ├── dashboard.html           # UI Dashboard (in aggiornamento)
│   └── sw.js                   # Service Worker
└── scripts/
    └── reset-all-attention.mjs  # Script per reset
```

---

## Priorità di Implementazione

### PRIORITÀ 1 (Critico - Continuità operativa):
- [x] Aggiornare config/bandit.json con punizioni più durature
- [ ] Implementare cascade guard migliorato

### PRIORITÀ 2 (Alta - Performance):
- [ ] Aggiungere metriche latency e success_rate ai modelli
- [ ] Implementare penalizzazione/premio per performance

### PRIORITÀ 3 (Media - UI/UX):
- [x] Aggiornare dashboard con panel nuovi
- [ ] Implementare WebSocket per tempo reale

### PRIORITÀ 4 (Bassa - Debug):
- [ ] Migliorare logging strutturato
- [ ] Aggiungere endpoint debug

---

## Diagramma Architettura

```mermaid
graph TD
    A[Richiesta Client] --> B{Verifica Capability}
    B -->|Immagine| C[Filter Image Models]
    B -->|Vision| D[Filter Vision Models]
    B -->|Normale| E[Bandit Selection]
    C --> E
    D --> E
    E --> F{Model Selection}
    F -->|Top Model UCB1| G[Modello Selezionato]
    G --> H[Proxy Upstream]
    H --> I{Risposta}
    I -->|Success| J[Reward + Latency Metrics]
    I -->|Error| K[Classifica Errore]
    K --> L{Punishment Logic}
    L -->|Transient| M[cooldown-model]
    L -->|Permanent| N[ban-model]
    L -->|Provider Issue| O[cooldown-provider]
    M --> P[Log Evento]
    N --> P
    O --> P
    J --> Q[Update Bandit Scores]
    P --> Q
```

---

## Testing Consigliato

1. **Unit Tests:** Aggiungere test per nuove logiche di penalizzazione
2. **Integration Tests:** Verificare cascade guard con scenario multi-provider
3. **Load Test:** Simulare 100 richieste/min per verificare CPU/RAM

---

## Nota Finale

Questo piano è progettato per evolversi con il sistema. Ogni modifica dovrebbe essere testata in ambiente di staging prima di andare in produzione. Il sistema attuale ha già molte delle funzionalità richieste (punishment system, bandit algorithm, provider isolation), ma necessita di tuning per le esigenze espresse dall'utente.