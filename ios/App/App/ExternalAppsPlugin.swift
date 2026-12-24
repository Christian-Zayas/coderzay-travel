import Capacitor

/// Opens supported media apps through UIApplication. Browser.open presents an
/// in-app Safari sheet, so it cannot satisfy a request to launch the native app.
@objc(ExternalAppsPlugin)
final class ExternalAppsPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "ExternalAppsPlugin"
    let jsName = "ExternalApps"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise)
    ]

    @objc func open(_ call: CAPPluginCall) {
        guard let app = call.getString("app"), let urls = urls(for: app, query: call.getString("query") ?? "") else {
            call.reject("Unsupported external app.", "UNSUPPORTED_APP")
            return
        }

        DispatchQueue.main.async {
            let application = UIApplication.shared
            // Do not gate this behind canOpenURL. That check can return false
            // when an iOS app's query-scheme cache is stale, even though open
            // succeeds. Try the native URL first and fall back only on failure.
            application.open(urls.native, options: [:]) { openedNative in
                if openedNative {
                    call.resolve([
                        "opened": true,
                        "nativeApp": true,
                        "url": urls.native.absoluteString
                    ])
                    return
                }

                application.open(urls.fallback, options: [:]) { openedFallback in
                    if openedFallback {
                        call.resolve([
                            "opened": true,
                            "nativeApp": false,
                            "url": urls.fallback.absoluteString
                        ])
                    } else {
                        call.reject("The requested app or fallback URL could not be opened.", "APP_OPEN_FAILED")
                    }
                }
            }
        }
    }

    private func urls(for app: String, query: String) -> (native: URL, fallback: URL)? {
        switch app {
        case "music":
            return (URL(string: "music://")!, URL(string: "https://music.apple.com/us/browse")!)
        case "podcast":
            return (URL(string: "podcasts://")!, URL(string: "https://podcasts.apple.com/us")!)
        case "youtube":
            // The universal link is a fallback only. It can be intentionally
            // disabled by iOS, which sends the user to Safari. The registered
            // YouTube scheme goes straight through UIApplication instead.
            var nativeLink = URLComponents(string: "youtube://www.youtube.com/results")!
            nativeLink.queryItems = [URLQueryItem(name: "search_query", value: query)]
            var fallbackLink = URLComponents(string: "https://www.youtube.com/results")!
            fallbackLink.queryItems = [URLQueryItem(name: "search_query", value: query)]
            guard let native = nativeLink.url, let fallback = fallbackLink.url else { return nil }
            return (native, fallback)
        default:
            return nil
        }
    }
}
