import PhotosUI
import UniformTypeIdentifiers
import UIKit

/**
 Picks reference photos from the library. The page never sees a path: each chosen photo is
 copied to a temporary file and gets a one-time token, and the page reads the files one by one
 from app://photoearth/__native/picked/<token> (SchemeHandler.swift).
 */
@MainActor
final class PhotoPicker: NSObject, PHPickerViewControllerDelegate {
    struct Picked {
        var token: String
        var name: String
        var bytes: Int
    }

    /// The formats the app stores; anything else (HEIC, RAW…) is asked for as JPEG.
    private static let stored: [UTType] = [.jpeg, .png, .webP, .gif, UTType("public.avif")].compactMap { $0 }

    private var files: [String: URL] = [:]
    private var continuation: CheckedContinuation<[PHPickerResult], Never>?
    private let directory = FileManager.default.temporaryDirectory.appendingPathComponent("picked", isDirectory: true)

    func pick(from presenter: UIViewController) async -> [Picked] {
        clear()
        var config = PHPickerConfiguration(photoLibrary: .shared())
        config.filter = .images
        config.selectionLimit = 0
        config.preferredAssetRepresentationMode = .compatible
        let picker = PHPickerViewController(configuration: config)
        picker.delegate = self
        let results = await withCheckedContinuation { continuation in
            self.continuation = continuation
            presenter.present(picker, animated: true)
        }
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var picked: [Picked] = []
        for result in results {
            if let item = await copy(result.itemProvider) { picked.append(item) }
        }
        return picked
    }

    nonisolated func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        Task { @MainActor in
            picker.dismiss(animated: true)
            self.continuation?.resume(returning: results)
            self.continuation = nil
        }
    }

    /// Hands out a picked file once.
    func take(_ token: String) -> URL? {
        files.removeValue(forKey: token)
    }

    private func clear() {
        files.removeAll()
        try? FileManager.default.removeItem(at: directory)
    }

    private func copy(_ provider: NSItemProvider) async -> Picked? {
        let registered = provider.registeredTypeIdentifiers.compactMap(UTType.init)
        let type = Self.stored.first(where: { stored in registered.contains { $0.conforms(to: stored) } }) ?? .jpeg
        let ext = type.preferredFilenameExtension ?? "jpg"
        let token = UUID().uuidString.lowercased()
        let target = directory.appendingPathComponent("\(token).\(ext)")
        let copied: Bool = await withCheckedContinuation { continuation in
            // The provided file is deleted when the handler returns: copy it out first.
            _ = provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
                guard let url else { return continuation.resume(returning: false) }
                continuation.resume(returning: (try? FileManager.default.copyItem(at: url, to: target)) != nil)
            }
        }
        guard copied else { return nil }
        let bytes = (try? FileManager.default.attributesOfItem(atPath: target.path)[.size] as? Int) ?? 0
        files[token] = target
        let base = provider.suggestedName ?? "Photo"
        return Picked(token: token, name: "\(base).\(ext)", bytes: bytes)
    }
}
