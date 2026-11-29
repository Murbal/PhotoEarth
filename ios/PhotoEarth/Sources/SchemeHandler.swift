import Foundation
import WebKit

/// Image type from a file's first bytes (never its name), as sniffImage in src/host/photos.ts.
func sniffImage(_ data: Data) -> String? {
    let b = [UInt8](data.prefix(12))
    guard b.count >= 12 else { return nil }
    let ascii = { (from: Int, to: Int) in String(bytes: b[from..<to], encoding: .ascii) ?? "" }
    if b[0] == 0xFF, b[1] == 0xD8, b[2] == 0xFF { return "image/jpeg" }
    if b[0] == 0x89, ascii(1, 4) == "PNG", b[4] == 0x0D, b[5] == 0x0A { return "image/png" }
    if ascii(0, 6) == "GIF87a" || ascii(0, 6) == "GIF89a" { return "image/gif" }
    if ascii(0, 4) == "RIFF", ascii(8, 12) == "WEBP" { return "image/webp" }
    if ascii(4, 8) == "ftyp", ["avif", "avis"].contains(ascii(8, 12)) { return "image/avif" }
    return nil
}

/// Base of both scheme handlers: reads off the main thread, answers on it, and never answers a stopped task.
class FileSchemeHandler: NSObject, WKURLSchemeHandler {
    private var stopped = Set<ObjectIdentifier>()
    private let queue = DispatchQueue(label: "app.photoearth.scheme", qos: .userInitiated, attributes: .concurrent)

    /// The answer to a request: status, headers and body. Runs on a background queue.
    func respond(to url: URL) -> (Int, [String: String], Data) {
        (404, [:], Data())
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        let id = ObjectIdentifier(task)
        queue.async {
            let (status, headers, body) = self.respond(to: url)
            DispatchQueue.main.async {
                guard self.stopped.remove(id) == nil else { return }
                var fields = headers
                fields["Content-Length"] = String(body.count)
                fields["X-Content-Type-Options"] = "nosniff"
                let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: fields)!
                task.didReceive(response)
                task.didReceive(body)
                task.didFinish()
            }
        }
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        stopped.insert(ObjectIdentifier(task))
    }

    static func notFound() -> (Int, [String: String], Data) {
        (404, ["Content-Type": "text/plain"], Data("Not found".utf8))
    }
}

/**
 Serves the bundled web content (www/, built by `npm run build:ios`) at app://photoearth/: a real
 origin, so Cesium's module workers, wasm and fetches load as on the desktop app's app:// scheme.
 Also hands out photos picked in the native picker, once each, at /__native/picked/<token>.
 */
final class AppSchemeHandler: FileSchemeHandler {
    static let scheme = "app"
    static let host = "photoearth"
    static let origin = "\(scheme)://\(host)"

    private let root: URL
    private let takePicked: (String) -> URL?

    init(root: URL, takePicked: @escaping (String) -> URL?) {
        self.root = root.standardizedFileURL
        self.takePicked = takePicked
    }

    private static let mime: [String: String] = [
        "html": "text/html; charset=utf-8",
        "js": "text/javascript; charset=utf-8",
        "mjs": "text/javascript; charset=utf-8",
        "css": "text/css; charset=utf-8",
        "json": "application/json",
        "wasm": "application/wasm",
        "png": "image/png",
        "jpg": "image/jpeg",
        "jpeg": "image/jpeg",
        "gif": "image/gif",
        "svg": "image/svg+xml",
        "ico": "image/x-icon",
        "ktx2": "image/ktx2",
        "glb": "model/gltf-binary",
        "gltf": "model/gltf+json",
        "txt": "text/plain; charset=utf-8",
        "xml": "application/xml",
        "woff2": "font/woff2",
    ]

    override func respond(to url: URL) -> (Int, [String: String], Data) {
        guard url.host == Self.host else { return Self.notFound() }
        let path = url.path.isEmpty || url.path == "/" ? "/index.html" : url.path

        let picked = "/__native/picked/"
        if path.hasPrefix(picked) {
            let token = String(path.dropFirst(picked.count))
            guard let file = DispatchQueue.main.sync(execute: { takePicked(token) }), let data = try? Data(contentsOf: file) else { return Self.notFound() }
            try? FileManager.default.removeItem(at: file)
            return (200, ["Content-Type": sniffImage(data) ?? "application/octet-stream", "Cache-Control": "no-store"], data)
        }

        let file = root.appendingPathComponent(String(path.dropFirst())).standardizedFileURL
        guard file.path.hasPrefix(root.path + "/"), let data = try? Data(contentsOf: file) else { return Self.notFound() }
        let type = Self.mime[file.pathExtension.lowercased()] ?? "application/octet-stream"
        return (200, ["Content-Type": type, "Cache-Control": "no-cache"], data)
    }
}

/// Serves stored reference photos at photo://local/<file>. Only names the photo store writes resolve.
final class PhotoSchemeHandler: FileSchemeHandler {
    static let scheme = "photo"
    private static let file = #"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.thumb)?\.(jpg|png|webp|gif|avif)$"#

    private let directory: URL

    init(directory: URL) {
        self.directory = directory
    }

    override func respond(to url: URL) -> (Int, [String: String], Data) {
        let name = String(url.path.dropFirst())
        guard url.host == "local", name.range(of: Self.file, options: .regularExpression) != nil,
              let data = try? Data(contentsOf: directory.appendingPathComponent(name)), let type = sniffImage(data)
        else { return Self.notFound() }
        return (200, ["Content-Type": type, "Cache-Control": "private, max-age=31536000, immutable"], data)
    }
}
