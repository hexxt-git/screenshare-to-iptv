// Captures the main display and system audio with ScreenCaptureKit.
//
//   capture size                                     prints "<width> <height>" in native pixels
//   capture stream <w> <h> <fps> <video> <audio> [app]
//                                                    writes raw NV12 and f32le 48 kHz stereo to two FIFOs;
//                                                    with an app name, only that app's windows and sound
//
// Raw streams carry no timestamps, so both outputs are kept aligned to one host-clock
// origin: video repeats the latest frame, audio pads missing samples with silence.

import AVFoundation
import Foundation
import ScreenCaptureKit

let sampleRate = 48_000.0
let userStoppedExitCode: Int32 = 10
let permissionExitCode: Int32 = 11
let appMissingExitCode: Int32 = 12

func fail(_ message: String, code: Int32 = 1) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(code)
}

func hostTime() -> Double {
    CMClockGetTime(CMClockGetHostTimeClock()).seconds
}

func writeAll(_ fd: Int32, _ bytes: UnsafeRawBufferPointer) {
    var offset = 0
    while offset < bytes.count {
        let written = write(fd, bytes.baseAddress! + offset, bytes.count - offset)
        if written > 0 {
            offset += written
        } else if errno != EINTR {
            exit(0)
        }
    }
}

func openFifo(_ path: String) -> Int32 {
    let fd = open(path, O_WRONLY)
    if fd < 0 { fail("Cannot open \(path)") }
    return fd
}

final class Capture: NSObject, SCStreamOutput, SCStreamDelegate {
    let width: Int
    let height: Int
    let fps: Double
    let videoPath: String
    let audioPath: String

    let videoQueue = DispatchQueue(label: "video", qos: .userInteractive)
    let audioQueue = DispatchQueue(label: "audio", qos: .userInteractive)

    private let lock = NSLock()
    private var latest: CVPixelBuffer?
    private var started = false

    // Touched only on audioQueue.
    private var audioFd: Int32 = -1
    private var origin = 0.0
    private var samplesWritten = 0
    private var silenceTimer: DispatchSourceTimer?

    init(width: Int, height: Int, fps: Double, videoPath: String, audioPath: String) {
        self.width = width
        self.height = height
        self.fps = fps
        self.videoPath = videoPath
        self.audioPath = audioPath
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer buffer: CMSampleBuffer, of type: SCStreamOutputType) {
        switch type {
        case .screen: receiveVideo(buffer)
        case .audio: receiveAudio(buffer)
        default: break
        }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        let stoppedByUser = (error as? SCStreamError)?.code == .userStopped
        fail("Capture stopped: \(error.localizedDescription)", code: stoppedByUser ? userStoppedExitCode : 1)
    }

    private func receiveVideo(_ buffer: CMSampleBuffer) {
        guard let pixels = buffer.imageBuffer else { return }
        lock.lock()
        latest = pixels
        let isFirst = !started
        started = true
        lock.unlock()
        if isFirst { begin() }
    }

    private func begin() {
        let start = hostTime()
        let thread = Thread { self.videoLoop(start) }
        thread.qualityOfService = .userInteractive
        thread.start()

        audioQueue.async {
            self.origin = start
            self.audioFd = openFifo(self.audioPath)
            let timer = DispatchSource.makeTimerSource(queue: self.audioQueue)
            timer.schedule(deadline: .now(), repeating: .milliseconds(20))
            timer.setEventHandler { self.padSilence(until: hostTime() - 0.25) }
            timer.resume()
            self.silenceTimer = timer
        }
    }

    private func videoLoop(_ start: Double) {
        let fd = openFifo(videoPath)
        var frame = [UInt8](repeating: 0, count: width * height * 3 / 2)
        var copied: CVPixelBuffer?
        var index = 0
        while true {
            let delay = start + Double(index) / fps - hostTime()
            if delay > 0 { Thread.sleep(forTimeInterval: delay) }

            lock.lock()
            let current = latest
            lock.unlock()
            if let current, current !== copied {
                copy(current, into: &frame)
                copied = current
            }
            frame.withUnsafeBytes { writeAll(fd, $0) }
            index += 1
        }
    }

    private func copy(_ pixels: CVPixelBuffer, into frame: inout [UInt8]) {
        CVPixelBufferLockBaseAddress(pixels, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(pixels, .readOnly) }
        frame.withUnsafeMutableBytes { target in
            var offset = 0
            for (plane, rows) in [(0, height), (1, height / 2)] {
                let stride = CVPixelBufferGetBytesPerRowOfPlane(pixels, plane)
                let source = CVPixelBufferGetBaseAddressOfPlane(pixels, plane)!
                for row in 0..<rows {
                    memcpy(target.baseAddress! + offset, source + row * stride, width)
                    offset += width
                }
            }
        }
    }

    private func receiveAudio(_ buffer: CMSampleBuffer) {
        guard audioFd >= 0 else { return }
        let time = buffer.presentationTimeStamp.seconds
        let tolerance = 0.05

        let position = Int(((time - origin) * sampleRate).rounded())
        if position - samplesWritten > Int(tolerance * sampleRate) { padSilence(until: time) }
        let late = samplesWritten - position
        let skip = late > Int(tolerance * sampleRate) ? late : 0

        try? buffer.withAudioBufferList { list, _ in
            let count = buffer.numSamples
            guard skip < count, let first = list.first?.mData else { return }
            let left = first.assumingMemoryBound(to: Float.self)
            let right = (list.count > 1 ? list[1].mData! : first).assumingMemoryBound(to: Float.self)
            var interleaved = [Float](repeating: 0, count: (count - skip) * 2)
            for i in skip..<count {
                interleaved[(i - skip) * 2] = left[i]
                interleaved[(i - skip) * 2 + 1] = right[i]
            }
            interleaved.withUnsafeBytes { writeAll(audioFd, $0) }
            samplesWritten += count - skip
        }
    }

    private func padSilence(until time: Double) {
        let missing = Int((time - origin) * sampleRate) - samplesWritten
        guard missing > 0 else { return }
        [Float](repeating: 0, count: missing * 2).withUnsafeBytes { writeAll(audioFd, $0) }
        samplesWritten += missing
    }
}

/// The main display, filtered down to one app's windows when `app` names one.
func mainDisplay(app: String? = nil) async -> (SCDisplay, SCContentFilter) {
    guard CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess() else {
        fail(
            "Screen recording permission is missing. Allow your terminal in System Settings > "
                + "Privacy & Security > Screen & System Audio Recording, then restart the terminal.",
            code: permissionExitCode)
    }
    do {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
        guard let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() }) ?? content.displays.first
        else { fail("No display found") }
        guard let app else { return (display, SCContentFilter(display: display, excludingWindows: [])) }

        let matches = content.applications.filter {
            $0.applicationName.localizedCaseInsensitiveContains(app)
                || $0.bundleIdentifier.localizedCaseInsensitiveContains(app)
        }
        if matches.isEmpty {
            let running = Set(content.applications.map(\.applicationName).filter { !$0.isEmpty }).sorted()
            fail("No running app matches \"\(app)\". Running: \(running.joined(separator: ", "))", code: appMissingExitCode)
        }
        // A display capture only sees the current Space, so follow the app's main window instead:
        // a window capture keeps working on other Spaces and in full screen.
        let ids = Set(matches.map(\.processID))
        let windows = content.windows.filter {
            guard let owner = $0.owningApplication else { return false }
            return ids.contains(owner.processID) && $0.windowLayer == 0 && $0.frame.width >= 200 && $0.frame.height >= 200
        }
        let area = { (window: SCWindow) in window.frame.width * window.frame.height }
        guard let window = windows.max(by: { ($0.isOnScreen ? 1 : 0, area($0)) < ($1.isOnScreen ? 1 : 0, area($1)) })
        else { fail("\(matches[0].applicationName) has no open window.", code: appMissingExitCode) }
        let name = window.owningApplication?.applicationName ?? app
        FileHandle.standardError.write(Data("Capturing the \(name) window \"\(window.title ?? "")\"\n".utf8))
        return (display, SCContentFilter(desktopIndependentWindow: window))
    } catch {
        fail("Cannot read displays: \(error.localizedDescription)")
    }
}

let arguments = CommandLine.arguments

if arguments.count == 2, arguments[1] == "size" {
    let (display, filter) = await mainDisplay()
    let scale = Double(filter.pointPixelScale)
    print(Int(Double(display.width) * scale), Int(Double(display.height) * scale))
    exit(0)
}

guard arguments.count == 7 || arguments.count == 8, arguments[1] == "stream",
    let width = Int(arguments[2]), let height = Int(arguments[3]), let fps = Double(arguments[4])
else { fail("Usage: capture size | capture stream <w> <h> <fps> <video> <audio> [app]") }

let activity = ProcessInfo.processInfo.beginActivity(
    options: [.idleDisplaySleepDisabled, .userInitiated], reason: "Streaming the screen")

let (_, filter) = await mainDisplay(app: arguments.count == 8 ? arguments[7] : nil)
let config = SCStreamConfiguration()
config.width = width
config.height = height
config.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(fps))
config.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
config.colorMatrix = CGDisplayStream.yCbCrMatrix_ITU_R_709_2
config.colorSpaceName = CGColorSpace.itur_709
config.queueDepth = 6
config.showsCursor = true
config.scalesToFit = true
config.preservesAspectRatio = true
config.capturesAudio = true
config.sampleRate = Int(sampleRate)
config.channelCount = 2

let capture = Capture(width: width, height: height, fps: fps, videoPath: arguments[5], audioPath: arguments[6])
let stream = SCStream(filter: filter, configuration: config, delegate: capture)
do {
    try stream.addStreamOutput(capture, type: .screen, sampleHandlerQueue: capture.videoQueue)
    try stream.addStreamOutput(capture, type: .audio, sampleHandlerQueue: capture.audioQueue)
} catch {
    fail("Cannot start capture: \(error.localizedDescription)")
}
stream.startCapture { error in
    if let error { fail("Cannot start capture: \(error.localizedDescription)") }
}

while true { try? await Task.sleep(for: .seconds(3600)) }
