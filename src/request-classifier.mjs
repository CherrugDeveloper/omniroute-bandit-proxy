/**
 * Modulo per la classificazione delle richieste
 * 
 * Contiene funzioni di classificazione riutilizzabili per:
 * - rilevare richieste di generazione immagine
 * - verificare intenti di generazione immagine (verbo+noun)
 * - filtrare modelli non-chat
 * 
 * Questo modulo centralizza la logica di classificazione condivisa tra:
 * - src/index.mjs (isImageGenerationRequest)
 * - src/bandit.mjs (regex patterns per filtraggio modelli)
 */

const IMAGE_MODEL_PATTERNS = [
  'dall-e', 'stable-diffusion', 'midjourney', 'flux',
  'imagen', 'sdxl', 'sd-xl', 'playground', 'aihorde'
];

const STRICT_IMAGE_INTENT_RE =
  /\b(?:draw|paint|render|visualize|illustrate|sketch|generate|create|make)\s+(?:an?\s+)?(?:[a-z][\w-]*\s+){0,2}?(?:portrait|painting|picture|image|artwork|illustration|landscape|wallpaper|avatar|banner|sunset)\b/i;

/**
 * Verifica se una richiesta è per la generazione di immagini
 * @param {Object} body - Il corpo della richiesta HTTP
 * @returns {boolean} true se è una richiesta di generazione immagine
 */
export function isImageGenerationRequest(body) {
  // Handle null or undefined body
  if (!body) {
    return false;
  }

  const modelId = body.model ? String(body.model).toLowerCase() : null;
  const isImageModel =
    !!modelId &&
    (IMAGE_MODEL_PATTERNS.some(pattern => modelId.includes(pattern)) || 
     modelId.startsWith('aihorde/'));

  const hasImageParams =
    (body.n !== undefined && typeof body.n === 'number' && body.n > 0) ||
    (body.size && /^\d+x\d+$/.test(body.size)) ||
    (body.response_format && ['b64_json', 'url'].includes(body.response_format));

  // R1 - the requested model is an image-generation model: always an image request.
  if (isImageModel) {
    return true;
  }

  // R2 - image-generation payload shape: a `prompt` without any `messages`.
  if (body.prompt && (!body.messages || body.messages.length === 0)) {
    // Validate image-specific parameters if present
    const hasInvalidImageParams =
      (body.n !== undefined && (typeof body.n !== 'number' || body.n <= 0)) ||
      (body.size && !/^\d+x\d+$/.test(body.size)) ||
      (body.response_format && !['b64_json', 'url'].includes(body.response_format));

    if (hasInvalidImageParams) {
      return false;
    }

    // Image-specific parameters (n / size / response_format) confirm the intent.
    if (hasImageParams) {
      return true;
    }

    // No model at all: cannot be a routed chat completion -> treat as image request.
    if (!modelId) {
      return true;
    }

    // A chat model (gpt-4o, ...) with a `prompt` field and no image params is a
    // regular chat request: NEVER classify it as image generation (false positive).
    return false;
  }

  // R3 - explicit image generation intent inside the last user message.
  if (Array.isArray(body.messages) && body.messages.length > 0) {
    const lastUserMessage = body.messages
      .filter(m => m.role === 'user')
      .pop();

    if (lastUserMessage && lastUserMessage.content) {
      const content = typeof lastUserMessage.content === 'string'
        ? lastUserMessage.content
        : JSON.stringify(lastUserMessage.content);

      const contentLower = content.toLowerCase();

      const explicitImagePhrases = [
        'generate image', 'create image', 'generate a picture', 'create a picture',
        'make a picture', 'generate picture', 'text to image', 'image from text',
        'create artwork', 'generate artwork', 'make an image', 'generate an image',
        'create an image'
      ];

      if (explicitImagePhrases.some(phrase => contentLower.includes(phrase))) {
        return true;
      }

      if (STRICT_IMAGE_INTENT_RE.test(content)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Verifica se un modello è un modello non-chat (generazione immagine, audio, embeddings, ecc.)
 * @param {string} modelId - L'ID del modello da verificare
 * @returns {boolean} true se è un modello non-chat
 */
export function isNonChatModel(modelId) {
  if (!modelId) return false;
  
  const lowerId = modelId.toLowerCase();
  
  // Controlla pattern di modello non-chat
  const nonChatPatterns = [
    'tts', 'speech', 'stt', 'whisper', 'voice', 'audio',
    'embed', 'embedding', 'rerank', 'moderation',
    'dall-e', 'stable-diffusion', 'imagen', 'sdxl', 'flux', 'midjourney',
    'playground', 'aihorde'
  ];
  
  // Controllo diretto sui pattern
  for (const pattern of nonChatPatterns) {
    if (lowerId.includes(pattern)) {
      return true;
    }
  }
  
  // Controllo regex per modelli specifici
  const nonChatRegexes = [
    /(^|[-_/])(tts|speech|stt|whisper|voice|audio)([-_/]|$)/i,
    /(^|[-_/])(tts|speech|stt|whisper|voice|audio|embed|embedding|rerank|moderation)([-_/]|$)/i,
    /(^|[-_/])(dall-e|stable-diffusion|imagen|sdxl|flux|midjourney|image-generation|playground|aihorde)([-_/]|$)/i,
    /image/i
  ];
  
  for (const regex of nonChatRegexes) {
    if (regex.test(lowerId)) {
      return true;
    }
  }
  
  // Controllo se è un modello chat (chat_completion capability)
  // Questo è un controllo aggiuntivo - in alcuni casi un modello può supportare sia chat che immagini
  // Ma se ha capability 'chat_completion' e non è nel pattern non-chat, consideriamo che possa essere chat
  // Questo è un approssimazione - in produzione potrebbe essere refattorizzato
  return !/chat_completion/i.test(lowerId) && 
         !/gpt|meta|meta|meta-ai|meta-llama|meta-pythia|meta-stablelm/i.test(lowerId);
}