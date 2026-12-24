import Capacitor
import MusicKit

/// Capacitor bridge for Apple Music. All playback is performed by MusicKit;
/// this plugin does not automate the Apple Music app or simulate user input.
@objc(AppleMusicPlugin)
final class AppleMusicPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "AppleMusicPlugin"
    let jsName = "AppleMusic"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "requestAuthorization", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "authorizationStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "play", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pause", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "resume", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "next", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "previous", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getPlaybackState", returnType: CAPPluginReturnPromise)
    ]

    private let player = SystemMusicPlayer.shared

    @objc func requestAuthorization(_ call: CAPPluginCall) {
        Task { @MainActor in
            let status = await MusicAuthorization.request()
            call.resolve(authorizationResponse(for: status))
        }
    }

    @objc func authorizationStatus(_ call: CAPPluginCall) {
        call.resolve(authorizationResponse(for: MusicAuthorization.currentStatus))
    }

    @objc func play(_ call: CAPPluginCall) {
        guard let query = call.getString("query")?.trimmingCharacters(in: .whitespacesAndNewlines),
              !query.isEmpty else {
            reject(call, message: "A non-empty music query is required.", code: "INVALID_QUERY")
            return
        }

        guard MusicAuthorization.currentStatus == .authorized else {
            rejectAuthorizationRequired(call)
            return
        }

        Task { @MainActor in
            do {
                let result = try await searchAndPlay(query: query)
                call.resolve(result)
            } catch let error as AppleMusicPluginError {
                reject(call, message: error.message, code: error.code)
            } catch {
                reject(call, message: "Apple Music could not start playback.", code: "MUSIC_KIT_ERROR", error: error)
            }
        }
    }

    @objc func pause(_ call: CAPPluginCall) {
        guardAuthorized(call) {
            player.pause()
            call.resolve(playbackResponse())
        }
    }

    @objc func resume(_ call: CAPPluginCall) {
        guard MusicAuthorization.currentStatus == .authorized else {
            rejectAuthorizationRequired(call)
            return
        }

        Task { @MainActor in
            do {
                try await player.play()
                call.resolve(playbackResponse())
            } catch {
                reject(call, message: "Apple Music could not resume playback.", code: "PLAYBACK_FAILED", error: error)
            }
        }
    }

    @objc func next(_ call: CAPPluginCall) {
        skip(call, using: player.skipToNextEntry, action: "advance to the next track")
    }

    @objc func previous(_ call: CAPPluginCall) {
        skip(call, using: player.skipToPreviousEntry, action: "return to the previous track")
    }

    @objc func stop(_ call: CAPPluginCall) {
        guardAuthorized(call) {
            player.stop()
            call.resolve(playbackResponse())
        }
    }

    @objc func getPlaybackState(_ call: CAPPluginCall) {
        call.resolve(playbackResponse())
    }

    private func searchAndPlay(query: String) async throws -> PluginCallResultData {
        var request = MusicCatalogSearchRequest(term: query, types: [Song.self, Album.self, Artist.self])
        request.limit = 5
        let response = try await request.response()

        if let song = response.songs.first {
            player.queue = SystemMusicPlayer.Queue(for: [song])
            try await player.play()
            return playbackResponse(title: song.title, artist: song.artistName, mediaType: "song")
        }

        if let album = response.albums.first {
            player.queue = SystemMusicPlayer.Queue(for: [album])
            try await player.play()
            return playbackResponse(title: album.title, artist: album.artistName, mediaType: "album")
        }

        // Artists are not directly playable. Fetch the official top-songs
        // relationship and queue its first playable song instead.
        if let artist = response.artists.first {
            let detailedArtist = try await artist.with(.topSongs)
            if let song = detailedArtist.topSongs?.first {
                player.queue = SystemMusicPlayer.Queue(for: [song])
                try await player.play()
                return playbackResponse(title: song.title, artist: song.artistName, mediaType: "song")
            }
        }

        throw AppleMusicPluginError.noResults
    }

    private func skip(_ call: CAPPluginCall, using operation: @escaping () async throws -> Void, action: String) {
        guard MusicAuthorization.currentStatus == .authorized else {
            rejectAuthorizationRequired(call)
            return
        }

        Task { @MainActor in
            do {
                try await operation()
                call.resolve(playbackResponse())
            } catch {
                reject(call, message: "Apple Music could not \(action).", code: "PLAYBACK_FAILED", error: error)
            }
        }
    }

    private func guardAuthorized(_ call: CAPPluginCall, action: () -> Void) {
        guard MusicAuthorization.currentStatus == .authorized else {
            rejectAuthorizationRequired(call)
            return
        }
        action()
    }

    private func authorizationResponse(for status: MusicAuthorization.Status) -> PluginCallResultData {
        ["status": authorizationStatusName(status), "authorized": status == .authorized]
    }

    private func authorizationStatusName(_ status: MusicAuthorization.Status) -> String {
        switch status {
        case .notDetermined: return "notDetermined"
        case .denied: return "denied"
        case .restricted: return "restricted"
        case .authorized: return "authorized"
        @unknown default: return "unknown"
        }
    }

    private func playbackResponse(title: String? = nil, artist: String? = nil, mediaType: String? = nil) -> PluginCallResultData {
        var response: PluginCallResultData = [
            "success": true,
            "playbackState": playbackStateName(player.state.playbackStatus)
        ]
        if let title { response["title"] = title }
        if let artist { response["artist"] = artist }
        if let mediaType { response["mediaType"] = mediaType }
        return response
    }

    private func playbackStateName(_ state: MusicPlayer.PlaybackStatus) -> String {
        switch state {
        case .stopped: return "stopped"
        case .playing: return "playing"
        case .paused: return "paused"
        case .interrupted: return "interrupted"
        case .seekingForward: return "seekingForward"
        case .seekingBackward: return "seekingBackward"
        }
    }

    private func rejectAuthorizationRequired(_ call: CAPPluginCall) {
        reject(call, message: "Apple Music authorization is required.", code: "AUTHORIZATION_REQUIRED")
    }

    private func reject(_ call: CAPPluginCall, message: String, code: String, error: Error? = nil) {
        call.reject(message, code, error, ["success": false, "code": code])
    }
}

private enum AppleMusicPluginError: Error {
    case noResults

    var code: String {
        switch self {
        case .noResults: return "NO_RESULTS"
        }
    }

    var message: String {
        switch self {
        case .noResults: return "No playable Apple Music result was found for that query."
        }
    }
}

/// Capacitor 8 exposes native registrations during `capacitorDidLoad`.
final class AppleMusicBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginType(AppleMusicPlugin.self)
        bridge?.registerPluginType(ExternalAppsPlugin.self)
        bridge?.registerPluginType(TTSPlugin.self)
        bridge?.registerPluginType(AlwaysOnVoicePlugin.self)
    }
}
