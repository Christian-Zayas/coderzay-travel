import { describe, expect, it, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import FloatingAssistant from './FloatingAssistant.vue'

const baseProps = {
  status: 'idle',
  volume: 0,
  transcript: [],
  bitacora: [],
  active: false,
}

describe('FloatingAssistant', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('permite hablar, expandir y arrastrar el asistente', async () => {
    const wrapper = mount(FloatingAssistant, {
      props: baseProps,
      global: {
        stubs: {
          VoiceOrb: { template: '<div class="voice-orb-stub" />' },
          LiveCaptions: { template: '<div class="captions-stub" />' },
          BitacoraPanel: { template: '<div class="bitacora-stub" />' },
        },
      },
    })

    await wrapper.find('.assistant-control').trigger('click')
    expect(wrapper.emitted('toggle-talk')).toHaveLength(1)

    await wrapper.find('[title="Expandir asistente"]').trigger('click')
    expect(wrapper.classes()).toContain('expanded')
    expect(wrapper.find('.assistant-panel').exists()).toBe(true)

    const handle = wrapper.find('.drag-handle')
    expect(handle.exists()).toBe(true)
    wrapper.element.getBoundingClientRect = () => ({ left: 100, top: 200, width: 520, height: 104 })

    handle.element.dispatchEvent(new MouseEvent('pointerdown', { clientX: 120, clientY: 220, button: 0 }))
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 360, clientY: 440 }))
    window.dispatchEvent(new MouseEvent('pointerup'))

    const saved = JSON.parse(localStorage.getItem('coderzay:assistant-position'))
    expect(saved.x).toBeGreaterThan(100)
    expect(saved.y).toBeGreaterThan(100)
    expect(wrapper.find('.dock-controls').exists()).toBe(false)

    await wrapper.find('[title="Reducir a ícono"]').trigger('click')
    expect(wrapper.classes()).toContain('compact')
    expect(wrapper.find('.assistant-panel').exists()).toBe(false)
    expect(wrapper.find('[title="Mostrar asistente"]').exists()).toBe(true)

    const compactDrag = wrapper.find('.compact-drag')
    expect(compactDrag.exists()).toBe(true)
    wrapper.element.getBoundingClientRect = () => ({ left: 260, top: 360, width: 96, height: 96 })
    compactDrag.element.dispatchEvent(new MouseEvent('pointerdown', { clientX: 276, clientY: 376, button: 0 }))
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 460, clientY: 520 }))
    window.dispatchEvent(new MouseEvent('pointerup'))

    const compactSaved = JSON.parse(localStorage.getItem('coderzay:assistant-position'))
    expect(compactSaved.x).toBeGreaterThan(saved.x)
    expect(compactSaved.y).not.toBe(saved.y)
    expect(compactSaved.y).toBeGreaterThanOrEqual(10)
  })

  it('muestra conversación y respuesta según el estado del asistente', async () => {
    const wrapper = mount(FloatingAssistant, {
      props: {
        ...baseProps,
        status: 'listening',
        transcript: [{ role: 'user', text: '¿Cuánto falta para llegar?', final: false }],
      },
    })

    expect(wrapper.classes()).toContain('layout-conversation')
    expect(wrapper.text()).toContain('Te escucho…')
    expect(wrapper.find('.assistant-live-context').text()).toContain('¿Cuánto falta para llegar?')

    await wrapper.setProps({
      status: 'speaking',
      transcript: [{ role: 'coderzay', text: 'Faltan 18 minutos.', final: true }],
    })

    expect(wrapper.classes()).toContain('layout-response')
    expect(wrapper.text()).toContain('Faltan 18 minutos.')
  })

  it('prioriza una alerta de navegación sobre el estado conversacional', async () => {
    const wrapper = mount(FloatingAssistant, {
      props: { ...baseProps, status: 'listening', alertMessage: 'Te desviaste de la ruta.' },
    })

    expect(wrapper.find('.assistant-shell').classes()).toContain('state-alert')
    expect(wrapper.text()).toContain('Te desviaste de la ruta.')
  })
})
