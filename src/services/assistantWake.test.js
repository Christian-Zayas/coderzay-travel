import { describe, expect, it } from 'vitest'
import { safeAssistantName, transcriptMentionsWakeWord, extractFuelQuery } from './assistantWake'

describe('assistant wake word', () => {
  it('acepta el nombre configurado sin depender de mayúsculas, acentos o espacios', () => {
    expect(transcriptMentionsWakeWord('¡Coder Zay, busca una gasolinera!', 'CoderZay')).toBe(true)
    expect(transcriptMentionsWakeWord('aria, pon música', 'Aría')).toBe(true)
  })

  it('ignora conversación ambiental sin el nombre', () => {
    expect(transcriptMentionsWakeWord('pon música de camino', 'CoderZay')).toBe(false)
  })

  it('limita nombres enviados a la sesión', () => {
    expect(safeAssistantName('<script>CoderZay</script>')).toBe('scriptCoderZayscript')
    expect(safeAssistantName('')).toBe('CoderZay')
  })

  describe('extractFuelQuery', () => {
    it('extrae la consulta después del wake word "asistente"', () => {
      expect(extractFuelQuery('asistente, ¿cuál es la más cercana?', 'asistente'))
        .toBe('cual es la mas cercana')
    })

    it('acepta mayúsculas, comas, dos puntos y signos de pregunta', () => {
      expect(extractFuelQuery('Asistente: hay alguna cerca', 'asistente'))
        .toBe('hay alguna cerca')
      expect(extractFuelQuery('asistente ¿donde hay una ypf', 'asistente'))
        .toBe('donde hay una ypf')
    })

    it('devuelve null si no empieza con el wake word', () => {
      expect(extractFuelQuery('coderzay, ¿cuál es la más cercana?', 'asistente')).toBeNull()
      expect(extractFuelQuery('hola', 'asistente')).toBeNull()
    })

    it('devuelve string vacío si solo menciona el wake word sin consulta', () => {
      expect(extractFuelQuery('asistente', 'asistente')).toBe('')
    })
  })
})
