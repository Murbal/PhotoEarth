import os
import UIKit
import WebKit

/**
 The whole app: one WKWebView running the same renderer as the desktop app, from the bundled
 www/ folder at app://photoearth/. What the Electron main process does (files, keys, API requests,
 the photo picker) the page does itself in src/ios/bridge.ts, over the primitives here.
 */
final class WebViewController: UIViewController, WKScriptMessageHandlerWithReply, WKNavigationDelegate, WKUIDelegate {
    static let background = UIColor(red: 0x0A / 255, green: 0x0D / 255, blue: 0x12 / 255, alpha: 1)

    private let store = DataStore()
    private let picker = PhotoPicker()
    private let locationFinder = LocationFinder()
    private let log = Logger(subsystem: "app.photoearth", category: "web")
    private var webView: WKWebView!

    override func loadView() {
        let config = WKWebViewConfiguration()
        guard let www = Bundle.main.url(forResource: "www", withExtension: nil) else {
            fatalError("www/ is missing from the app bundle: run `npm run build:ios` before building the app.")
        }
        let picker = self.picker
        config.setURLSchemeHandler(
            AppSchemeHandler(root: www, takePicked: { token in MainActor.assumeIsolated { picker.take(token) } }),
            forURLScheme: AppSchemeHandler.scheme
        )
        config.setURLSchemeHandler(PhotoSchemeHandler(directory: store.photosDirectory), forURLScheme: PhotoSchemeHandler.scheme)
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "photoearth")
        config.preferences.isElementFullscreenEnabled = true
        config.allowsInlineMediaPlayback = true
        // The same layout on iPad as on a Mac-sized window; iPhone gets the mobile one.
        config.defaultWebpagePreferences.preferredContentMode = UIDevice.current.userInterfaceIdiom == .pad ? .desktop : .mobile

        webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isOpaque = false
        webView.backgroundColor = Self.background
        webView.scrollView.backgroundColor = Self.background
        webView.scrollView.isScrollEnabled = false
        webView.scrollView.bounces = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.allowsLinkPreview = false
        #if DEBUG
        webView.isInspectable = true
        #endif
        view = webView
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        load()
    }

    #if DEBUG
    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        // Scripted runs: PHOTOEARTH_DEBUG_ORIENTATION=landscape turns the app sideways (a headless
        // simulator has no window to rotate).
        let orientation: UIInterfaceOrientationMask? = switch ProcessInfo.processInfo.environment["PHOTOEARTH_DEBUG_ORIENTATION"] {
        case "landscape": .landscapeRight
        case "portrait": .portrait
        default: nil
        }
        if let orientation, let scene = view.window?.windowScene {
            scene.requestGeometryUpdate(.iOS(interfaceOrientations: orientation)) { error in
                self.log.error("PHOTOEARTH_DEBUG_ORIENTATION: \(error.localizedDescription, privacy: .public)")
            }
        }
    }
    #endif

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }
    override var prefersHomeIndicatorAutoHidden: Bool { true }
    override var preferredScreenEdgesDeferringSystemGestures: UIRectEdge { .bottom }

    /// (Re)loads the page with a fresh snapshot of the data folder and keys.
    private func load() {
        let ucc = webView.configuration.userContentController
        ucc.removeAllUserScripts()
        ucc.addUserScript(WKUserScript(source: bootScript(), injectionTime: .atDocumentStart, forMainFrameOnly: true))
        // Errors before the bundle's own console forwarding is up (a module that fails to load, a CSP block).
        ucc.addUserScript(WKUserScript(source: Self.earlyErrors, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        webView.load(URLRequest(url: URL(string: "\(AppSchemeHandler.origin)/index.html")!))
    }

    private static let earlyErrors = """
    (() => {
      const post = (message) => window.webkit?.messageHandlers?.photoearth?.postMessage({ op: 'log', level: 'error', message: String(message) }).catch(() => {})
      window.addEventListener('error', (e) => post(`Error: ${e.message || (e.target && (e.target.src || e.target.href)) || e} ${e.filename || ''}:${e.lineno || ''}`), true)
      window.addEventListener('unhandledrejection', (e) => post(`Unhandled rejection: ${e.reason && (e.reason.stack || e.reason.message) || e.reason}`))
      document.addEventListener('securitypolicyviolation', (e) => post(`CSP blocked ${e.blockedURI} (${e.violatedDirective})`))
    })();
    """

    private func bootScript() -> String {
        let env = ProcessInfo.processInfo.environment
        var envKeys: [String: String] = [:]
        var disable3dTiles = false
        #if DEBUG
        // Debug builds take keys and flags from the launch environment, like `npm run dev` takes
        // them from .env (scripts/ios.mjs passes them to the simulator as SIMCTL_CHILD_*).
        if let google = env["GOOGLE_CLOUD_API_TOKEN"], !google.isEmpty { envKeys["googleApiKey"] = google }
        if let ion = env["CESIUM_ION_API_TOKEN"], !ion.isEmpty { envKeys["cesiumIonToken"] = ion }
        disable3dTiles = ["1", "true"].contains(env["PHOTOEARTH_NO_3D_TILES"]?.lowercased() ?? "")
        #endif
        let snapshot = store.snapshot()
        let boot: [String: Any] = [
            "version": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0",
            "files": snapshot.files,
            "entries": snapshot.entries,
            "keys": Keychain.all().mapValues { $0 ?? NSNull() as Any },
            "envKeys": envKeys,
            "disable3dTiles": disable3dTiles,
        ]
        let json = (try? JSONSerialization.data(withJSONObject: boot)).flatMap { String(data: $0, encoding: .utf8) } ?? "null"
        return "window.__PHOTOEARTH_BOOT__ = \(json);"
    }

    // MARK: Messages from the page (src/ios/native.ts)

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
        let origin = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame, origin.protocol == AppSchemeHandler.scheme, origin.host == AppSchemeHandler.host,
              let body = message.body as? [String: Any], let op = body["op"] as? String
        else { return replyHandler(nil, "Untrusted message") }
        Task { @MainActor in
            do {
                replyHandler(try await self.handle(op, body), nil)
            } catch {
                replyHandler(nil, error.localizedDescription)
            }
        }
    }

    private struct BridgeError: LocalizedError {
        var errorDescription: String?
        init(_ message: String) { errorDescription = message }
    }

    private func handle(_ op: String, _ args: [String: Any]) async throws -> Any? {
        func string(_ key: String) throws -> String {
            guard let value = args[key] as? String else { throw BridgeError("\(op): missing \(key)") }
            return value
        }
        switch op {
        case "fs.write":
            let data: Data
            if let text = args["text"] as? String {
                data = Data(text.utf8)
            } else if let base64 = args["base64"] as? String, let bytes = Data(base64Encoded: base64) {
                data = bytes
            } else {
                throw BridgeError("fs.write: no data")
            }
            try await store.write(try string("path"), data: data)
            return true
        case "fs.copy":
            try await store.copy(try string("from"), to: try string("to"))
            return true
        case "fs.rename":
            try await store.rename(try string("from"), to: try string("to"))
            return true
        case "fs.remove":
            try await store.remove(try string("path"))
            return true

        case "keys.set":
            let keys = args["keys"] as? [String: Any] ?? [:]
            for name in Keychain.names where keys.keys.contains(name) {
                try Keychain.write(name, keys[name] as? String)
            }
            return true

        case "http.request":
            let response = await HTTP.request(
                url: try string("url"),
                method: args["method"] as? String ?? "GET",
                headers: args["headers"] as? [String: String] ?? [:],
                body: args["body"] as? String,
                timeout: (args["timeoutMs"] as? Double ?? 10000) / 1000
            )
            return ["status": response.status, "body": response.body]
        case "http.singleHop":
            guard let hop = await HTTP.singleHop(url: try string("url")) else { throw BridgeError("Request failed") }
            return ["status": hop.status, "location": hop.location.map { $0 as Any } ?? NSNull()]

        case "openExternal":
            openExternal(try string("url"))
            return true
        case "photos.pick":
            let picked = await picker.pick(from: self)
            return picked.map { ["token": $0.token, "name": $0.name, "bytes": $0.bytes] }
        case "location.current":
            do {
                let location = try await locationFinder.current(
                    timeout: (args["timeoutMs"] as? Double ?? 15000) / 1000,
                    maxAge: (args["maxAgeMs"] as? Double ?? 0) / 1000
                )
                return [
                    "latitude": location.coordinate.latitude,
                    "longitude": location.coordinate.longitude,
                    "accuracy": location.horizontalAccuracy,
                ]
            } catch let failure as LocationFinder.Failure {
                return ["failure": failure.rawValue]
            }
        case "shots.export":
            return await exportShot(file: try string("file"), suggestedName: try string("suggestedName"))
        case "clipboard.write":
            UIPasteboard.general.string = try string("text")
            return true

        case "log":
            let text = args["message"] as? String ?? ""
            switch args["level"] as? String {
            case "error": log.error("\(text, privacy: .public)")
            case "warn": log.warning("\(text, privacy: .public)")
            default: log.info("\(text, privacy: .public)")
            }
            return true
        default:
            throw BridgeError("Unknown operation \(op)")
        }
    }

    private func openExternal(_ string: String) {
        guard let url = URL(string: string), ["https", "http", "mailto"].contains(url.scheme?.lowercased() ?? "") else { return }
        UIApplication.shared.open(url)
    }

    /// Copies a saved composition PNG to a clean temporary filename and opens the iOS share sheet.
    private func exportShot(file: String, suggestedName: String) async -> [String: Any] {
        let pattern = #"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|gif|avif)$"#
        guard file.range(of: pattern, options: .regularExpression) != nil else {
            return ["ok": false, "error": "The image file could not be found."]
        }
        await store.flush()
        let source = store.photosDirectory.appendingPathComponent(file)
        guard FileManager.default.fileExists(atPath: source.path) else {
            return ["ok": false, "error": "The image file could not be found."]
        }
        let cleanName = suggestedName.components(separatedBy: CharacterSet(charactersIn: "/\\:")).joined(separator: "-")
        let fileName = cleanName.isEmpty ? "photoearth-composition.png" : cleanName
        let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let tempURL = tempDir.appendingPathComponent(fileName)
        do {
            try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
            try FileManager.default.copyItem(at: source, to: tempURL)
        } catch {
            try? FileManager.default.removeItem(at: tempDir)
            return ["ok": false, "error": "Could not prepare image for export."]
        }
        return await withCheckedContinuation { continuation in
            let sheet = UIActivityViewController(activityItems: [tempURL], applicationActivities: nil)
            if let popover = sheet.popoverPresentationController {
                popover.sourceView = self.view
                popover.sourceRect = CGRect(x: self.view.bounds.midX, y: self.view.bounds.midY, width: 1, height: 1)
                popover.permittedArrowDirections = []
            }
            sheet.completionWithItemsHandler = { _, completed, _, _ in
                try? FileManager.default.removeItem(at: tempDir)
                if completed {
                    continuation.resume(returning: ["ok": true, "fileName": fileName])
                } else {
                    continuation.resume(returning: ["ok": true, "cancelled": true])
                }
            }
            self.present(sheet, animated: true)
        }
    }

    // MARK: Navigation: the page stays on app://photoearth; links open in Safari.

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        if url.scheme == AppSchemeHandler.scheme, url.host == AppSchemeHandler.host { return decisionHandler(.allow) }
        if action.targetFrame?.isMainFrame ?? true, action.navigationType == .linkActivated { openExternal(url.absoluteString) }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url { openExternal(url.absoluteString) }
        return nil
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        #if DEBUG
        // Scripted runs (like the desktop app's PHOTOEARTH_BACKGROUND runs over CDP): a script
        // from the launch environment, run once the page has loaded.
        if let script = ProcessInfo.processInfo.environment["PHOTOEARTH_DEBUG_EVAL"], !script.isEmpty {
            webView.evaluateJavaScript(script) { _, error in
                if let error { self.log.error("PHOTOEARTH_DEBUG_EVAL: \(error.localizedDescription, privacy: .public)") }
            }
        }
        #endif
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        log.error("Navigation failed: \(error.localizedDescription, privacy: .public)")
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        log.error("Page failed to load: \(error.localizedDescription, privacy: .public)")
    }

    /// iOS ends the web content process under memory pressure (Cesium's tile caches are large): start again.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        log.error("Web content process terminated; reloading")
        load()
    }
}
