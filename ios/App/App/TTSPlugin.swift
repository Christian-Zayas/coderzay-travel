import Capacitor
import AVFoundation

/// Capacitor bridge for native iOS text-to-speech using AVSpeechSynthesizer.
/// Used by proactive notifications (e.g. "you're 8 km from a gas station")
/// that need to play without a user gesture and without opening Gemini Live.
@objc(TTSPlugin)
final class TTSPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "TTSPlugin"
    let jsName = "TTS"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "speak", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "isSpeaking", returnType: CAPPluginReturnPromise),
    ]

    private let synthesizer = AVSpeechSynthesizer()
    private var lastUtterance: AVSpeechUtterance?

    override init() {
        super.init()
        synthesizer.delegate = nil
        // Configure an audio session that mixes with other audio (e.g. turn-by-turn
        // navigation voice cues) and is duckable so the user can still hear music.
        do {
            try AVAudioSession.sharedInstance().setCategory(
                .playback,
                mode: .voicePrompt,
                options: [.mixWithOthers, .duckOthers],
            )
        } catch {
            // Non-fatal: the synthesizer will still play through whatever session
            // is currently active, just without our preferred mixing behaviour.
        }
    }

    @objc func speak(_ call: CAPPluginCall) {
        guard let text = call.getString("text"), !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            call.reject("A non-empty text is required.", "INVALID_TEXT")
            return
        }
        // Rate and pitch come in from JS as either a number or nothing.
        // getDouble returns Double?; the utterance API expects Float. We
        // round-trip through Float so the ?? on the right-hand side matches
        // the inferred type.
        let rate = call.getDouble("rate").map(Float.init) ?? AVSpeechUtteranceDefaultSpeechRate
        let pitch = call.getFloat("pitch") ?? 1.0
        let voiceIdentifier = call.getString("voice")

        let utterance = AVSpeechUtterance(string: text)
        utterance.rate = rate
        utterance.pitchMultiplier = pitch
        if let voiceIdentifier, let voice = AVSpeechSynthesisVoice(identifier: voiceIdentifier) {
            utterance.voice = voice
        } else {
            // Default to Spanish so the notification is spoken in the same
            // language as the rest of the app.
            utterance.voice = AVSpeechSynthesisVoice(language: "es-ES")
        }

        // Stop any previous utterance first so the user does not hear overlapping
        // notifications if a new one fires while the old one is still playing.
        if synthesizer.isSpeaking {
            synthesizer.stopSpeaking(at: .immediate)
        }

        do {
            try AVAudioSession.sharedInstance().setActive(true, options: [])
        } catch {
            // Non-fatal: proceed and let the system handle session activation.
        }
        synthesizer.speak(utterance)
        lastUtterance = utterance
        call.resolve([
            "success": true,
            "queued": true,
            "text": text,
        ])
    }

    @objc func stop(_ call: CAPPluginCall) {
        if synthesizer.isSpeaking {
            synthesizer.stopSpeaking(at: .immediate)
        }
        call.resolve(["stopped": true])
    }

    @objc func isSpeaking(_ call: CAPPluginCall) {
        call.resolve(["speaking": synthesizer.isSpeaking])
    }
}
