// Offline OCR for local macOS previews. Input is bytes on stdin, never a path or URL.
import Foundation
import Vision
import PDFKit
import AppKit

let data = FileHandle.standardInput.readDataToEndOfFile()
var lines = [[String: Any]]()
func recognize(_ image: CGImage, _ page: Int) throws {
    guard image.width * image.height <= 24_000_000 else { exit(2) }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["zh-Hans", "en-US"]
    request.usesLanguageCorrection = false
    try VNImageRequestHandler(cgImage: image).perform([request])
    var retries = [VNRecognizedTextObservation]()
    var roi = CGRect.zero
    let low = (request.results ?? []).filter { ($0.topCandidates(1).first?.confidence ?? 0) < 0.8 }
    if !low.isEmpty {
        let retry = VNRecognizeTextRequest()
        retry.recognitionLevel = .accurate
        retry.recognitionLanguages = ["en-US"]
        retry.usesLanguageCorrection = false
        let region = low.reduce(CGRect.null) { $0.union($1.boundingBox) }
        roi = region.insetBy(dx: -0.02, dy: -0.04).intersection(CGRect(x: 0, y: 0, width: 1, height: 1))
        retry.regionOfInterest = roi
        try? VNImageRequestHandler(cgImage: image).perform([retry])
        retries = retry.results ?? []
    }
    for observation in request.results ?? [] {
        guard let best = observation.topCandidates(1).first else { continue }
        let rect = observation.boundingBox
        let box = [rect.minX, 1 - rect.maxY, rect.maxX, 1 - rect.minY].map { max(0, min(1, $0)) }
        var line: [String: Any] = ["text": best.string, "page": page, "recognition_confidence": best.confidence, "bbox": box]
        if best.confidence < 0.8 {
            let matches = retries.filter {
                // Vision gives normalized coordinates relative to the retry region.
                let box = $0.boundingBox
                let original = CGRect(x: roi.minX + box.minX * roi.width, y: roi.minY + box.minY * roi.height,
                                      width: box.width * roi.width, height: box.height * roi.height)
                let overlap = original.intersection(rect)
                return overlap.width * overlap.height > rect.width * rect.height * 0.6
            }
            if matches.count == 1, let second = matches[0].topCandidates(1).first,
               second.confidence > best.confidence,
               best.string.filter({ !$0.isWhitespace }) == second.string.filter({ !$0.isWhitespace }) {
                line["text"] = second.string
                line["recognition_confidence"] = second.confidence
                line["retry"] = true
            }
        }
        lines.append(line)
    }
}
if CommandLine.arguments.count > 1 {
    guard let doc = PDFDocument(data: data) else { exit(2) }
    for arg in CommandLine.arguments.dropFirst() {
        guard let page = Int(arg), let pdf = doc.page(at: page - 1) else { exit(2) }
        let size = pdf.bounds(for: .mediaBox).size
        let scale = 2000 / max(size.width, size.height)
        let thumb = pdf.thumbnail(of: NSSize(width: size.width * scale, height: size.height * scale), for: .mediaBox)
        guard let image = thumb.cgImage(forProposedRect: nil, context: nil, hints: nil) else { exit(2) }
        try recognize(image, page)
    }
} else {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
          let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
              kCGImageSourceCreateThumbnailFromImageAlways: true,
              kCGImageSourceCreateThumbnailWithTransform: true,
              kCGImageSourceThumbnailMaxPixelSize: 4096
          ] as CFDictionary) else { exit(2) }
    try recognize(image, 1)
}
FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: lines))
