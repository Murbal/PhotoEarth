import Foundation
import UIKit

/**
 The app's data folder (Application Support/PhotoEarth): settings.json, bookmarks.json and the
 reference photos in photos/. The page keeps a mirror of it (src/ios/mirrorFs.ts) that starts
 from `snapshot()` and sends every change here. Only plain relative paths inside the folder are
 accepted, at most two levels deep.
 */
final class DataStore {
    struct Snapshot {
        /// Contents of the top-level JSON files, by name.
        var files: [String: String]
        /// Every entry, relative ("settings.json", "photos/<file>").
        var entries: [String]
    }

    enum StoreError: LocalizedError {
        case invalidPath(String)
        var errorDescription: String? {
            switch self {
            case .invalidPath(let path): return "Invalid path: \(path)"
            }
        }
    }

    let root: URL
    /// Writes happen in the order the page sent them.
    private let queue = DispatchQueue(label: "app.photoearth.datastore")

    init() {
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        root = support.appendingPathComponent("PhotoEarth", isDirectory: true)
        try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    }

    var photosDirectory: URL { root.appendingPathComponent("photos", isDirectory: true) }

    func snapshot() -> Snapshot {
        var files: [String: String] = [:]
        var entries: [String] = []
        let fm = FileManager.default
        for name in (try? fm.contentsOfDirectory(atPath: root.path)) ?? [] {
            var isDir: ObjCBool = false
            let url = root.appendingPathComponent(name)
            guard fm.fileExists(atPath: url.path, isDirectory: &isDir) else { continue }
            if isDir.boolValue {
                for child in (try? fm.contentsOfDirectory(atPath: url.path)) ?? [] {
                    entries.append("\(name)/\(child)")
                }
                continue
            }
            entries.append(name)
            if name.hasSuffix(".json"), let data = try? Data(contentsOf: url), let text = String(data: data, encoding: .utf8) {
                files[name] = text
            }
        }
        return Snapshot(files: files, entries: entries)
    }

    /// The file URL for a path from the page, or an error for anything but a plain relative path.
    func url(for path: String) throws -> URL {
        let parts = path.split(separator: "/", omittingEmptySubsequences: false)
        let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-")
        guard (1...2).contains(parts.count),
              parts.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." && $0.unicodeScalars.allSatisfy(allowed.contains) })
        else { throw StoreError.invalidPath(path) }
        return parts.reduce(root) { $0.appendingPathComponent(String($1)) }
    }

    func write(_ path: String, data: Data) async throws {
        let url = try url(for: path)
        try await run {
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try data.write(to: url, options: .atomic)
        }
    }

    func copy(_ from: String, to: String) async throws {
        let source = try url(for: from), target = try url(for: to)
        try await run {
            try? FileManager.default.removeItem(at: target)
            try FileManager.default.copyItem(at: source, to: target)
        }
    }

    func rename(_ from: String, to: String) async throws {
        let source = try url(for: from), target = try url(for: to)
        try await run {
            _ = try FileManager.default.replaceItemAt(target, withItemAt: source)
        }
    }

    func remove(_ path: String) async throws {
        let url = try url(for: path)
        try await run {
            if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
        }
    }

    /// Waits until all queued writes have reached disk.
    func flush() async {
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            queue.async { continuation.resume() }
        }
    }

    /// Runs on the serial queue, inside a background task so a write that has started finishes
    /// even when the app leaves the screen right after.
    private func run(_ work: @escaping () throws -> Void) async throws {
        let task = await BackgroundTask.begin("PhotoEarth save")
        defer { Task { await BackgroundTask.end(task) } }
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            queue.async {
                do {
                    try work()
                    continuation.resume()
                } catch {
                    continuation.resume(throwing: error)
                }
            }
        }
    }
}
