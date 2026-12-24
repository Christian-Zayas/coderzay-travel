function normalizeSpeech(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function safeAssistantName(value) {
  const clean = String(value || '')
    .trim()
    .replace(/[^\p{L}\p{N} _-]/gu, '')
    .replace(/\s+/g, ' ')
    .slice(0, 24)
  return clean || 'CoderZay'
}

export function transcriptMentionsWakeWord(transcript, assistantName = 'CoderZay') {
  const spoken = normalizeSpeech(transcript).replace(/\s/g, '')
  const wakeWord = normalizeSpeech(safeAssistantName(assistantName)).replace(/\s/g, '')
  return !!wakeWord && spoken.includes(wakeWord)
}

/**
 * Detecta si el transcript empieza con el wake word del asistente de
 * gasolineras (default "asistente"). Devuelve el resto de la frase sin
 * el wake word, o null si no lo mencionó.
 *
 * Casos aceptados (con tildes, sin tildes, una o más palabras de wake):
 *   "asistente, ¿cuál es la gasolinera más cercana?"
 *   "asistente hay alguna cerca"
 *   "Asistente, decime la distancia a la YPF"
 */
export function extractFuelQuery(transcript, fuelWake = 'asistente') {
  if (!transcript || !fuelWake) return null
  const wake = normalizeSpeech(fuelWake).replace(/\s/g, '')
  if (!wake) return null
  const spoken = normalizeSpeech(transcript)
  if (!spoken) return null
  // Match al inicio de la frase: "asistente" o "asistente, ..." o "asistente ¿..."
  const re = new RegExp(`^${wake}\\b[\\s,:.¿?!]*`, 'i')
  if (!re.test(spoken)) return null
  const rest = spoken.replace(re, '').trim()
  // Si no quedó nada después del wake word, devolvemos string vacío
  // (el caller sabe que fue un turno de fuel pero sin query específica).
  return rest
}
