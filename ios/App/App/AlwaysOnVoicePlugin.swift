import Capacitor
import AVFoundation
import Speech
import Foundation

/// Capacitor bridge for always-on voice activation ("Hey Siri"-like).
///
/// Corre en background (background mode: audio) y mantiene un
/// `SFSpeechRecognizer` con `requiresOnDeviceRecognition = true` activo
/// mientras la app esté en foreground o en background reciente. Cuando
/// detecta al inicio del transcript los wake words configurados
/// ("coderzay" o "asistente"), emite un evento JS con la query restante
/// y la transcripción cruda.
///
/// Limitaciones de Apple (importantes):
///   1. iOS NO permite reconocimiento de voz con la pantalla bloqueada.
///      Sólo funciona con la app en foreground o background reciente.
///   2. Apple limita el reconocimiento on-device continuo (~10 min). Para
///      evitar que se cierre solo, este plugin alterna ciclos de 8 min ON
///      y 1 min OFF. Eso da una experiencia "always-on" sin violar los
///      límites y mantiene la batería razonable.
///   3. El audio se procesa 100% en el dispositivo (no sale a la nube)
///      hasta que el usuario efectivamente dice un wake word. Después
///      del wake word, la transcripción resultante se manda a JS, que
///      decide si abre Gemini Live o llama al notifier de gasolineras.
@objc(AlwaysOnVoicePlugin)
final class AlwaysOnVoicePlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "AlwaysOnVoicePlugin"
    let jsName = "AlwaysOnVoice"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "isRunning", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setWakeWords", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestPermission", returnType: CAPPluginReturnPromise),
    ]

    // Audio engine + recognizer
    private let audioEngine = AVAudioEngine()
    private var recognizer: SFSpeechRecognizer?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?

    // Wake words: se setean desde JS. Default: los del proyecto.
    private var wakeWords: [String] = ["coderzay", "asistente"]
    private var isListening = false

    // Para evitar matches espurios: sólo emitimos si el wake word está
    // al INICIO de la transcripción (con tolerancia a coma/puntuación).
    // Buffer de las últimas N transcripciones para chequear el inicio.
    private var lastTranscript = ""

    // Ciclo on/off para sortear el límite de Apple de ~10 min continuos.
    private let onSeconds: TimeInterval = 8 * 60
    private let offSeconds: TimeInterval = 60
    private var cycleTimer: Timer?

    override init() {
        super.init()
        recognizer = SFSpeechRecognizer(locale: Locale(identifier: "es-ES"))
        recognizer?.supportsOnDeviceRecognition = true
    }

    // MARK: - Permission

    @objc func requestPermission(_ call: CAPPluginCall) {
        SFSpeechRecognizer.requestAuthorization { status in
            let granted: Bool
            switch status {
            case .authorized: granted = true
            default: granted = false
            }
            // También pedimos permiso de micrófono si hace falta.
            if granted {
                AVAudioApplication.requestRecordPermission { micGranted in
                    call.resolve([
                        "speech": granted,
                        "microphone": micGranted,
                        "authorized": granted && micGranted,
                    ])
                }
            } else {
                call.resolve([
                    "speech": granted,
                    "microphone": false,
                    "authorized": false,
                ])
            }
        }
    }

    // MARK: - Set wake words

    @objc func setWakeWords(_ call: CAPPluginCall) {
        guard let words = call.getArray("words") as? [String] else {
            call.reject("words array required")
            return
        }
        let cleaned = words
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
            .filter { !$0.isEmpty }
        if cleaned.isEmpty {
            call.reject("at least one wake word required")
            return
        }
        wakeWords = cleaned
        call.resolve(["wakeWords": wakeWords])
    }

    // MARK: - Start / Stop

    @objc func start(_ call: CAPPluginCall) {
        guard !isListening else {
            call.resolve(["alreadyRunning": true])
            return
        }
        // Chequear permisos antes de empezar.
        let speechStatus = SFSpeechRecognizer.authorizationStatus()
        guard speechStatus == .authorized else {
            call.reject("Speech recognition not authorized. Call requestPermission() first.")
            return
        }
        guard AVAudioApplication.shared.recordPermission == .granted else {
            call.reject("Microphone not authorized. Call requestPermission() first.")
            return
        }
        // Audio session: playAndRecord con duckOthers para que las
        // notificaciones de TTS y la música se pausen/atenúen cuando
        // el asistente está escuchando.
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(
                .playAndRecord,
                mode: .spokenAudio,
                options: [.duckOthers, .defaultToSpeaker, .allowBluetooth]
            )
            try session.setActive(true, options: [.notifyOthersOnDeactivation])
        } catch {
            call.reject("Audio session error: \(error.localizedDescription)")
            return
        }
        startRecognition()
        startCycleTimer()
        isListening = true
        notifyListeners("stateChange", data: ["running": true])
        call.resolve(["running": true])
    }

    @objc func stop(_ call: CAPPluginCall) {
        stopInternal()
        call.resolve(["running": false])
    }

    @objc func isRunning(_ call: CAPPluginCall) {
        call.resolve(["running": isListening])
    }

    private func stopInternal() {
        cycleTimer?.invalidate()
        cycleTimer = nil
        if audioEngine.isRunning {
            audioEngine.stop()
        }
        if let inputNode = audioEngine.inputNode as AVAudioInputNode? {
            inputNode.removeTap(onBus: 0)
        }
        request?.endAudio()
        task?.cancel()
        request = nil
        task = nil
        isListening = false
        notifyListeners("stateChange", data: ["running": false])
    }

    // MARK: - Recognition loop

    private func startRecognition() {
        guard let recognizer = recognizer, recognizer.isAvailable else { return }
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        // Clave: forzar que el reconocimiento corra 100% on-device.
        // Sin esto, Apple puede subir el audio a sus servidores, lo que
        // rompe la promesa de privacidad.
        if #available(iOS 13.0, *) {
            req.requiresOnDeviceRecognition = true
        }
        request = req

        let inputNode = audioEngine.inputNode
        let format = inputNode.outputFormat(forBus: 0)
        inputNode.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
            self?.request?.append(buffer)
        }
        audioEngine.prepare()
        do {
            try audioEngine.start()
        } catch {
            notifyListeners("error", data: ["message": "Audio engine start failed: \(error.localizedDescription)"])
            return
        }

        task = recognizer.recognitionTask(with: req) { [weak self] result, error in
            guard let self = self else { return }
            if let result = result {
                let text = result.bestTranscription.formattedString.lowercased()
                self.lastTranscript = text
                self.checkForWakeWord(text: text, isFinal: result.isFinal)
            }
            if let error = error {
                // Si Apple mata el reconocimiento (límite de 10 min, app
                // backgrounded, etc.), reiniciamos automáticamente.
                let nsErr = error as NSError
                if nsErr.code != 203 && nsErr.code != 216 && nsErr.code != 1110 {
                    self.notifyListeners("error", data: ["message": error.localizedDescription])
                }
                self.restartRecognition()
            } else if result?.isFinal == true {
                self.restartRecognition()
            }
        }
    }

    private func restartRecognition() {
        // Pequeño delay para no spamear reinicios en errores transitorios.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
            guard let self = self, self.isListening else { return }
            if self.audioEngine.isRunning { return }
            self.request?.endAudio()
            self.request = nil
            self.task?.cancel()
            self.task = nil
            self.startRecognition()
        }
    }

    /// Detecta si la transcripción arranca con alguno de los wake words.
    /// Si lo hace, emite el evento `wakeDetected` con el wake + la query.
    private func checkForWakeWord(text: String, isFinal: Bool) {
        // Sólo emitimos en finales (evita duplicados con partials).
        guard isFinal else { return }
        let normalized = text
            .trimmingCharacters(in: .whitespacesAndNewlines)
        for wake in wakeWords {
            let wakePattern = wake.lowercased()
            if normalized.hasPrefix(wakePattern) {
                let query = String(normalized.dropFirst(wakePattern.count))
                    .trimmingCharacters(in: .whitespacesAndNewlines
                        .union(CharacterSet(charactersIn: ",:.;¿?!¡")))
                notifyListeners("wakeDetected", data: [
                    "wake": wake,
                    "query": query,
                    "transcript": normalized,
                ])
                // Limpiamos buffer para no re-disparar el mismo evento
                // con la próxima partial.
                lastTranscript = ""
                return
            }
        }
    }

    // MARK: - Cycle timer (Apple's ~10min limit workaround)

    private func startCycleTimer() {
        cycleTimer?.invalidate()
        // Después de onSeconds, paramos; después de offSeconds, arrancamos.
        cycleTimer = Timer.scheduledTimer(withTimeInterval: onSeconds, repeats: true) { [weak self] _ in
            guard let self = self, self.isListening else { return }
            self.notifyListeners("cyclePause", data: ["reason": "apple_10min_limit"])
            self.stopInternal()
            DispatchQueue.main.asyncAfter(deadline: .now() + self.offSeconds) { [weak self] in
                guard let self = self else { return }
                if self.isListening { return } // el user lo paró
                // Re-arrancamos si la app sigue activa
                do {
                    try AVAudioSession.sharedInstance().setActive(true)
                } catch {
                    return
                }
                self.startRecognition()
                self.startCycleTimer()
                self.isListening = true
                self.notifyListeners("stateChange", data: ["running": true])
            }
        }
    }
}
