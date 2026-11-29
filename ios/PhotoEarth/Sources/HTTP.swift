import Foundation

/**
 The page's API requests (src/host/network.ts), made with URLSession: no CORS, and the fixed
 Referer and bundle id that restricted Google keys check. Only the hosts the app talks to are
 reachable, over https.
 */
enum HTTP {
    static let referer = "https://photoearth.local/"
    static let apiHosts: Set<String> = ["places.googleapis.com", "tile.googleapis.com", "api.cesium.com", "api.open-meteo.com"]

    struct Response {
        var status: Int
        var body: String
    }

    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieAcceptPolicy = .never
        config.httpShouldSetCookies = false
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: config)
    }()

    static func request(url string: String, method: String, headers: [String: String], body: String?, timeout: TimeInterval) async -> Response {
        guard let url = URL(string: string), url.scheme == "https", let host = url.host, apiHosts.contains(host), url.port == nil else {
            return Response(status: 0, body: "")
        }
        var request = URLRequest(url: url, timeoutInterval: max(1, min(timeout, 60)))
        request.httpMethod = method == "POST" ? "POST" : "GET"
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        if host.hasSuffix(".googleapis.com") {
            request.setValue(referer, forHTTPHeaderField: "Referer")
            // Keys restricted to iOS apps check this header on REST requests.
            if let bundle = Bundle.main.bundleIdentifier { request.setValue(bundle, forHTTPHeaderField: "X-Ios-Bundle-Identifier") }
        }
        if let body { request.httpBody = Data(body.utf8) }
        do {
            let (data, response) = try await session.data(for: request)
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            return Response(status: status, body: String(decoding: data, as: UTF8.self))
        } catch {
            return Response(status: 0, body: "")
        }
    }

    // MARK: Short links

    /// maps.app.goo.gl/…, goo.gl/maps/… and google.<tld>/maps…: the hosts resolveShortLink (src/host/shortLinks.ts) follows.
    static func isShortLinkHost(_ url: URL) -> Bool {
        guard url.scheme == "https", url.port == nil, url.user == nil, url.password == nil, let host = url.host else { return false }
        if host == "maps.app.goo.gl" || host == "goo.gl" { return true }
        return host.range(of: #"^(?:www\.|maps\.)?google\.(?:com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$"#, options: .regularExpression) != nil
    }

    private final class NoRedirects: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }

    /// One request that stops at the first redirect and reports its status and Location. No cookies, no headers of ours.
    static func singleHop(url string: String) async -> (status: Int, location: String?)? {
        guard let url = URL(string: string), isShortLinkHost(url) else { return nil }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
        request.httpShouldHandleCookies = false
        do {
            let (_, response) = try await session.data(for: request, delegate: NoRedirects())
            guard let http = response as? HTTPURLResponse else { return nil }
            return (http.statusCode, http.value(forHTTPHeaderField: "Location"))
        } catch {
            return nil
        }
    }
}
