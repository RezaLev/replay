// Films the windows of one macOS app, and nothing else on the screen: not the "Automation Running" layer that macOS puts
// over everything during a UI test, no notifications, no other apps. mac_camera.mjs compiles it and talks to it:
// one JSON command per line on stdin, one JSON answer per line on stdout. Everything ends when stdin closes.
//   {"cmd":"check"}                                       -> {"ok":true}   may this process record the screen?
//   {"cmd":"start","app":{…},"rect":{x,y,w,h},"file":"…"} -> {"ok":true,"start":<ms of the first frame>}
//   {"cmd":"shot","app":{…},"rect":{…},"file":"….png"}    -> {"ok":true}
//   {"cmd":"stop"}                                        -> {"ok":true}
// app: {"bundleId":"…"} or {"path":"….app"}; rect: points from the corner of the main display.
import AVFoundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

struct Failure: Error, CustomStringConvertible { let description: String; init(_ s: String) { description = s } }
let maxSide = 2560.0

struct Rect: Decodable { let x, y, w, h: Double; var cg: CGRect { CGRect(x: x, y: y, width: w, height: h) } }
struct App: Decodable {
  let bundleId, path: String?
  func id() throws -> String {
    guard let id = bundleId ?? path.flatMap({ Bundle(path: $0)?.bundleIdentifier }) else { throw Failure("aplikasi tidak dikenal") }
    return id
  }
}
struct Command: Decodable { let cmd: String; let app: App?; let rect: Rect?; let file: String? }

/// The main display with only the windows of this app on it, and the processes it covers (the app may be started again).
func view(of id: String) async throws -> (filter: SCContentFilter, pids: Set<pid_t>) {
  let all = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
  guard let display = all.displays.first(where: { $0.displayID == CGMainDisplayID() }) else { throw Failure("layar utama tidak ditemukan") }
  let apps = all.applications.filter { $0.bundleIdentifier == id }
  guard !apps.isEmpty else { throw Failure("jendela \(id) tidak ditemukan") }
  return (SCContentFilter(display: display, including: apps, exceptingWindows: []), Set(apps.map(\.processID)))
}

func settings(_ rect: Rect, _ filter: SCContentFilter) -> SCStreamConfiguration {
  let c = SCStreamConfiguration(), k = min(Double(filter.pointPixelScale), maxSide / max(rect.w, rect.h, 1))
  c.sourceRect = rect.cg
  c.width = max(2, Int(rect.w * k) / 2 * 2)
  c.height = max(2, Int(rect.h * k) / 2 * 2)
  c.minimumFrameInterval = CMTime(value: 1, timescale: 25)
  c.ignoreShadowsDisplay = true
  return c
}

final class Film: NSObject, SCStreamOutput, @unchecked Sendable {
  let queue = DispatchQueue(label: "replay.film"), id: String
  var writer: AVAssetWriter, input: AVAssetWriterInput, stream: SCStream, pids: Set<pid_t>
  var started: Double?, waiting: CheckedContinuation<Double?, Never>?, watch: Task<Void, Never>?

  init(id: String, rect: Rect, file: String) async throws {
    let (filter, pids) = try await view(of: id), c = settings(rect, filter)
    c.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
    (self.id, self.pids) = (id, pids)
    writer = try AVAssetWriter(outputURL: URL(fileURLWithPath: file), fileType: .mp4)
    input = AVAssetWriterInput(mediaType: .video, outputSettings: [AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: c.width, AVVideoHeightKey: c.height, AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: 12_000_000]])
    input.expectsMediaDataInRealTime = true
    writer.add(input)
    stream = SCStream(filter: filter, configuration: c, delegate: nil)
    super.init()
    try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
  }

  /// Wall-clock ms of the first frame.
  func start() async throws -> Double {
    guard writer.startWriting() else { throw writer.error ?? Failure("video tidak bisa ditulis") }
    try await stream.startCapture()
    queue.asyncAfter(deadline: .now() + 5) { self.answer(nil) }
    guard let at = await withCheckedContinuation({ c in queue.async { if let s = self.started { c.resume(returning: s) } else { self.waiting = c } } }) else {
      try? await stream.stopCapture()
      throw Failure("tidak ada gambar dari layar")
    }
    watch = Task { // the app was closed and opened again: film the new one
      while (try? await Task.sleep(nanoseconds: 700_000_000)) != nil {
        guard let now = try? await view(of: id), now.pids != pids else { continue }
        if (try? await stream.updateContentFilter(now.filter)) != nil { pids = now.pids }
      }
    }
    return at
  }
  private func answer(_ at: Double?) { waiting?.resume(returning: at); waiting = nil }

  func stream(_ stream: SCStream, didOutputSampleBuffer frame: CMSampleBuffer, of type: SCStreamOutputType) {
    let info = (CMSampleBufferGetSampleAttachmentsArray(frame, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]])?.first
    guard let raw = info?[.status] as? Int, raw == SCFrameStatus.complete.rawValue, frame.imageBuffer != nil else { return } // nothing changed
    let at = frame.presentationTimeStamp
    if started == nil {
      writer.startSession(atSourceTime: at)
      let ago = CMTimeSubtract(CMClockGetTime(CMClockGetHostTimeClock()), at).seconds
      started = (Date().timeIntervalSince1970 - max(0, ago)) * 1000
    }
    if input.isReadyForMoreMediaData { input.append(frame) }
    answer(started)
  }

  func stop() async throws {
    watch?.cancel()
    try? await stream.stopCapture()
    await withCheckedContinuation { c in queue.async { self.input.markAsFinished(); c.resume() } }
    writer.endSession(atSourceTime: CMClockGetTime(CMClockGetHostTimeClock()))
    await writer.finishWriting()
    if writer.status != .completed { throw writer.error ?? Failure("video tidak selesai ditulis") }
  }
}

func shot(_ id: String, _ rect: Rect, _ file: String) async throws {
  let filter = try await view(of: id).filter, c = settings(rect, filter)
  c.showsCursor = false
  let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: c)
  guard let out = CGImageDestinationCreateWithURL(URL(fileURLWithPath: file) as CFURL, UTType.png.identifier as CFString, 1, nil) else { throw Failure("gambar tidak bisa ditulis") }
  CGImageDestinationAddImage(out, image, nil)
  if !CGImageDestinationFinalize(out) { throw Failure("gambar tidak bisa ditulis") }
}

@main struct Camera {
  static var film: Film?

  static func run(_ c: Command) async throws -> [String: Any] {
    switch c.cmd {
    case "check":
      if !CGPreflightScreenCaptureAccess() { CGRequestScreenCaptureAccess(); throw Failure("izin") }
    case "stop":
      let f = film
      film = nil
      try await f?.stop()
    case "start", "shot":
      guard let app = c.app, let rect = c.rect, let file = c.file else { throw Failure("perintah tidak lengkap") }
      if c.cmd == "shot" { try await shot(app.id(), rect, file); break }
      try? await film?.stop()
      film = nil
      let f = try await Film(id: app.id(), rect: rect, file: file), at = try await f.start()
      film = f
      return ["start": at]
    default: throw Failure("perintah tidak dikenal")
    }
    return [:]
  }

  static func main() async {
    _ = CGMainDisplayID() // connects to the window server, which ScreenCaptureKit expects of a command line tool
    setvbuf(stdout, nil, _IOLBF, 0)
    while let line = readLine() {
      var answer: [String: Any]
      do {
        answer = try await run(JSONDecoder().decode(Command.self, from: Data(line.utf8)))
        answer["ok"] = true
      } catch { answer = ["ok": false, "error": (error as? Failure)?.description ?? error.localizedDescription] }
      if let data = try? JSONSerialization.data(withJSONObject: answer) { print(String(decoding: data, as: UTF8.self)) }
    }
    try? await film?.stop()
  }
}
