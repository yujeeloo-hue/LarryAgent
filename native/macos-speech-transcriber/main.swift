// macos-speech-transcriber — push-to-talk dictation helper for JellyBot.
//
// Streams the microphone into one SpeechAnalyzer with two SpeechTranscriber
// modules (zh_CN + en_US), picks the winning language by result confidence,
// and prints incremental events as JSON Lines on stdout:
//
//   {"type":"waiting","message":"…"}     model download / engine setup
//   {"type":"ready"}                     mic + engine live, levels incoming
//   {"type":"partial","text":"…","lang":"ZH"|"EN"}
//   {"type":"level","value":0.42}        mic peak 0...1, ~15 Hz
//   {"type":"final","text":"…","lang":"ZH"|"EN"}
//   {"type":"error","message":"…"}
//
// Lifecycle: the parent spawns the helper and holds the session open; closing
// the helper's stdin (EOF) requests a stop — audio is finalized, the winning
// language's accumulated text is emitted as `final`, and the process exits 0.
// SIGTERM/SIGINT follow the same path (close stdin -> graceful final).
//
// Engine verified on macOS 26.5 (ported from JNote's
// SpeechTranscriptionController, see JNote docs/plans/20260812-voice-dictation.md):
// - One analyzer per session; modules must NOT be reused across analyzers.
// - Volatile results grow cumulatively and may revise earlier text, so each
//   module's text is tracked as a whole and replaced wholesale, never appended.
// - Locale identifiers use underscores (zh_CN / en_US).

import AppKit
import AVFoundation
import Foundation
import Speech

// MARK: - Event protocol

private struct SessionOptions: Sendable {
    var voiceProcessing: Bool = false
    var noiseGate: Float = 0
    var snrRatio: Float = 0
    var minConfidence: Double = 0
    var autoEndpointMs: Int = 0
    var strict: Bool = false

    static func parse(_ args: [String]) -> SessionOptions {
        var opts = SessionOptions()
        for arg in args.dropFirst() {
            if arg == "--voice-processing" || arg == "--voice-processing=1" {
                opts.voiceProcessing = true
            } else if arg == "--voice-processing=0" {
                opts.voiceProcessing = false
            } else if arg == "--strict" {
                opts.strict = true
            } else if arg.hasPrefix("--noise-gate="),
                      let v = Float(arg.dropFirst("--noise-gate=".count)), v >= 0 {
                opts.noiseGate = v
            } else if arg.hasPrefix("--snr-ratio="),
                      let v = Float(arg.dropFirst("--snr-ratio=".count)), v >= 0 {
                opts.snrRatio = v
            } else if arg.hasPrefix("--min-confidence="),
                      let v = Double(arg.dropFirst("--min-confidence=".count)), v >= 0 {
                opts.minConfidence = v
            } else if arg.hasPrefix("--auto-endpoint-ms="),
                      let v = Int(arg.dropFirst("--auto-endpoint-ms=".count)), v >= 0 {
                opts.autoEndpointMs = v
            }
        }
        return opts
    }
}

private struct HelperEvent: Encodable {
    let type: String
    var message: String? = nil
    var text: String? = nil
    var lang: String? = nil
    var value: Double? = nil
    var confidence: Double? = nil
    var rmsAvg: Double? = nil
    var rmsPeak: Double? = nil
    var nearFieldStrong: Bool? = nil
}

/// stdout is line-buffered, one JSON object per line, serialized across the
/// result tasks / level timer / main task with a lock.
private let emitLock = NSLock()

private func emit(_ event: HelperEvent) {
    let encoder = JSONEncoder()
    guard let data = try? encoder.encode(event),
        let line = String(data: data, encoding: .utf8) else {
        return
    }
    emitLock.lock()
    FileHandle.standardOutput.write(Data((line + "\n").utf8))
    emitLock.unlock()
}

private func emitErrorAndExit(_ message: String) -> Never {
    emit(HelperEvent(type: "error", message: message, text: nil, lang: nil, value: nil))
    Foundation.exit(1)
}

// MARK: - Shared state

/// Mic peak since the last timer tick. Written from the realtime audio tap,
/// read + reset ~15 Hz from the level timer — a plain Float box is safe here.
private final class LevelBox: @unchecked Sendable {
    var value: Float = 0
}

/// Winning-language arbitration + cumulative text per module (JNote parity).
private final class TranscriberState: @unchecked Sendable {
    private let lock = NSLock()
    private var texts: [String: String] = [:]
    private var emas: [String: Double] = [:]
    private var language = "ZH"

    func record(text: String, confidence: Double?, for lang: String) {
        lock.lock()
        defer { lock.unlock() }
        texts[lang] = text
        if let confidence {
            let previous = emas[lang] ?? 0
            emas[lang] = previous == 0 ? confidence : previous * 0.8 + confidence * 0.2
        }
    }

    /// Hysteresis margin 0.08, same as JNote.
    func winningLanguage() -> String {
        lock.lock()
        defer { lock.unlock() }
        let zh = emas["ZH"] ?? 0
        let en = emas["EN"] ?? 0
        if zh - en >= 0.08 { return "ZH" }
        if en - zh >= 0.08 { return "EN" }
        return language
    }

    func text(for lang: String) -> String {
        lock.lock()
        defer { lock.unlock() }
        return texts[lang] ?? ""
    }

    func confidence(for lang: String) -> Double? {
        lock.lock()
        defer { lock.unlock() }
        return emas[lang]
    }
}

private struct GateMetrics: Sendable {
    let valid: Bool
    let rmsAvg: Double
    let rmsPeak: Double
    let nearFieldStrong: Bool
}

/// Adaptive high-pass + noise-floor + ZCR gate for near-field speech isolation.
/// Used only when `--noise-gate` is enabled (OS Pilot); composer push-to-talk bypasses it.
private final class AudioGateState: @unchecked Sendable {
    private let lock = NSLock()
    private let options: SessionOptions
    private let sampleRate: Double
    private let hpAlpha: Float
    private var prevX: Float = 0
    private var prevY: Float = 0

    private var noiseFloor: Float
    private var warmupFrames: Int = 0
    private var consecutiveVoiceFrames: Int = 0
    private var preRoll: [AVAudioPCMBuffer] = []

    private var speechActive: Bool = false
    private var speechStartedAt: TimeInterval = 0
    private var silenceSince: TimeInterval = 0
    private var voicedFrames: Int = 0
    private var voicedRmsSum: Float = 0
    private var peakRms: Float = 0
    private var utteranceNoiseFloor: Float = 0.015
    private var validUtterance: Bool = false

    private let maxPreRoll = 4
    private let maxUtteranceSec: TimeInterval = 15.0

    init(options: SessionOptions, sampleRate: Double) {
        self.options = options
        self.sampleRate = max(8_000, sampleRate)
        let rc = Float(1.0 / (2.0 * Double.pi * 100.0))
        let dt = Float(1.0 / self.sampleRate)
        self.hpAlpha = rc / (rc + dt)
        self.noiseFloor = max(0.004, options.noiseGate * 0.55)
    }

    private func cloneBuffer(_ src: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        guard let copy = AVAudioPCMBuffer(pcmFormat: src.format, frameCapacity: src.frameLength) else {
            return nil
        }
        copy.frameLength = src.frameLength
        if let srcData = src.int16ChannelData?[0], let dstData = copy.int16ChannelData?[0] {
            dstData.update(from: srcData, count: Int(src.frameLength))
            return copy
        }
        if let srcData = src.floatChannelData?[0], let dstData = copy.floatChannelData?[0] {
            dstData.update(from: srcData, count: Int(src.frameLength))
            return copy
        }
        return nil
    }

    private func silentBuffer(like src: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        guard let silent = AVAudioPCMBuffer(pcmFormat: src.format, frameCapacity: src.frameLength) else {
            return nil
        }
        silent.frameLength = src.frameLength
        if let dst = silent.int16ChannelData?[0] {
            dst.initialize(repeating: 0, count: Int(src.frameLength))
            return silent
        }
        if let dst = silent.floatChannelData?[0] {
            dst.initialize(repeating: 0, count: Int(src.frameLength))
            return silent
        }
        return nil
    }

    /// Processes a converted mono PCM buffer in place (100Hz HPF), updates adaptive
    /// noise floor, and returns the buffers to feed to SpeechAnalyzer along with
    /// the visual audio level and whether auto-endpoint should trigger.
    func process(_ buffer: AVAudioPCMBuffer, now: TimeInterval) -> (
        buffers: [AVAudioPCMBuffer],
        displayLevel: Float,
        shouldStop: Bool
    ) {
        lock.lock()
        defer { lock.unlock() }

        let n = Int(buffer.frameLength)
        guard n > 0 else { return ([], 0, false) }

        var sumSq: Float = 0
        var peak: Float = 0
        var zeroCrossings = 0
        var prevSign: Float = 0

        if let data = buffer.int16ChannelData?[0] {
            for i in 0..<n {
                let x = Float(data[i]) / 32768.0
                let y = hpAlpha * (prevY + x - prevX)
                prevX = x
                prevY = y
                let clamped = max(-1.0, min(1.0, y))
                data[i] = Int16(clamped < 0 ? clamped * 32768.0 : clamped * 32767.0)
                sumSq += clamped * clamped
                let a = abs(clamped)
                if a > peak { peak = a }
                if i > 0 && ((clamped >= 0 && prevSign < 0) || (clamped < 0 && prevSign >= 0)) {
                    zeroCrossings += 1
                }
                prevSign = clamped
            }
        } else if let data = buffer.floatChannelData?[0] {
            for i in 0..<n {
                let x = data[i]
                let y = hpAlpha * (prevY + x - prevX)
                prevX = x
                prevY = y
                let clamped = max(-1.0, min(1.0, y))
                data[i] = clamped
                sumSq += clamped * clamped
                let a = abs(clamped)
                if a > peak { peak = a }
                if i > 0 && ((clamped >= 0 && prevSign < 0) || (clamped < 0 && prevSign >= 0)) {
                    zeroCrossings += 1
                }
                prevSign = clamped
            }
        }

        let rms = sqrt(sumSq / Float(n))
        let zcr = Float(zeroCrossings) / Float(n)
        let snrTarget = options.snrRatio > 0 ? options.snrRatio : 2.6
        let minOnsetFrames = options.strict ? 6 : 4
        let startThreshold = max(options.noiseGate, noiseFloor * snrTarget)
        let holdThreshold = max(options.noiseGate * 0.68, noiseFloor * (snrTarget * 0.72))

        if !speechActive {
            let isVoice = rms > startThreshold && zcr < 0.44
            if let cloned = cloneBuffer(buffer) {
                preRoll.append(cloned)
                if preRoll.count > maxPreRoll { preRoll.removeFirst() }
            }
            if isVoice {
                consecutiveVoiceFrames += 1
                if consecutiveVoiceFrames >= minOnsetFrames {
                    speechActive = true
                    validUtterance = true
                    speechStartedAt = now
                    silenceSince = 0
                    utteranceNoiseFloor = noiseFloor
                    voicedFrames = consecutiveVoiceFrames
                    voicedRmsSum = rms * Float(consecutiveVoiceFrames)
                    peakRms = rms
                    let flushed = preRoll
                    preRoll.removeAll(keepingCapacity: true)
                    return (flushed, min(1.0, rms * 8.0), false)
                }
            } else {
                consecutiveVoiceFrames = 0
                if warmupFrames < 6 {
                    warmupFrames += 1
                    noiseFloor = noiseFloor * 0.72 + rms * 0.28
                } else if rms < noiseFloor {
                    noiseFloor = noiseFloor * 0.92 + rms * 0.08
                } else {
                    noiseFloor = noiseFloor * 0.985 + rms * 0.015
                }
                noiseFloor = max(0.002, min(0.14, noiseFloor))
            }
            let silenceOut = silentBuffer(like: buffer).map { [$0] } ?? []
            return (silenceOut, isVoice ? min(1.0, rms * 6.0) : 0.06, false)
        }

        let isVoice = rms > holdThreshold
        if isVoice {
            silenceSince = 0
            voicedFrames += 1
            voicedRmsSum += rms
            if rms > peakRms { peakRms = rms }
        } else {
            if silenceSince == 0 { silenceSince = now }
            if options.autoEndpointMs > 0 && (now - silenceSince) * 1000.0 >= Double(options.autoEndpointMs) {
                let frameMs = (Double(n) / sampleRate) * 1000.0
                let voicedMs = Double(voicedFrames) * frameMs
                let minUtteranceMs = options.strict ? 380.0 : 300.0
                if voicedMs >= minUtteranceMs && voicedFrames >= minOnsetFrames {
                    return ([buffer], 0.08, true)
                }
                // Brief transient burst: silently reset gate and keep listening.
                speechActive = false
                validUtterance = false
                consecutiveVoiceFrames = 0
                voicedFrames = 0
                voicedRmsSum = 0
                peakRms = 0
                silenceSince = 0
                let silenceOut = silentBuffer(like: buffer).map { [$0] } ?? []
                return (silenceOut, 0.06, false)
            }
        }

        if options.autoEndpointMs > 0 && (now - speechStartedAt) >= maxUtteranceSec {
            return ([buffer], min(1.0, rms * 8.0), true)
        }

        return ([buffer], isVoice ? min(1.0, rms * 8.0) : 0.14, false)
    }

    func metrics() -> GateMetrics {
        lock.lock()
        defer { lock.unlock() }
        let avg = voicedFrames > 0 ? Double(voicedRmsSum / Float(voicedFrames)) : 0
        let pk = Double(peakRms)
        let nf = max(0.002, Double(utteranceNoiseFloor))
        let snrTarget = Double(options.snrRatio > 0 ? options.snrRatio : 2.6)
        let gateFloor = Double(options.noiseGate)
        let strong = validUtterance
            && avg >= max(gateFloor * 1.3, nf * (snrTarget * 1.15))
            && pk >= max(0.055, gateFloor * 2.0)
        return GateMetrics(valid: validUtterance, rmsAvg: avg, rmsPeak: pk, nearFieldStrong: strong)
    }
}

/// Bridges the stdin-EOF reader thread back into the async session task.
private final class StopContinuationBox: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<Void, Never>?
    private var resumed = false

    func store(_ continuation: CheckedContinuation<Void, Never>) {
        lock.lock()
        defer { lock.unlock() }
        guard !resumed else {
            continuation.resume()
            return
        }
        self.continuation = continuation
    }

    func resume() {
        lock.lock()
        defer { lock.unlock() }
        guard !resumed else { return }
        resumed = true
        continuation?.resume()
        continuation = nil
    }
}

// MARK: - Entry

/// Tiny atomic flag (task thread sets, main thread polls).
final class FinishedFlag: @unchecked Sendable {
    private let lock = NSLock()
    private var value = false
    func set() {
        lock.lock()
        value = true
        lock.unlock()
    }
    var isSet: Bool {
        lock.lock()
        defer { lock.unlock() }
        return value
    }
}

@main
private enum SpeechTranscriberHelper {
    /// Run an async body while servicing the main run loop until it returns.
    /// Speech / AssetInventory XPC completions (locale reserve, transcriber
    /// init, format negotiation) are delivered via the main queue — blocking
    /// the main thread on a semaphore deadlocks the pipeline with zero
    /// events. The tick-and-check loop avoids the CFRunLoopStop race when
    /// the body finishes before run() is entered.
    private static func serveMainLoop(_ body: @escaping @Sendable () async -> Void) {
        let finished = FinishedFlag()
        Task {
            await body()
            finished.set()
            CFRunLoopStop(RunLoop.main.getCFRunLoop())
        }
        while !finished.isSet {
            RunLoop.main.run(mode: .default, before: Date(timeIntervalSinceNow: 0.5))
        }
    }

    static func main() {
        // CLI helpers that touch CoreAudio must create NSApplication first
        // (same lesson as macos-window-capture).
        let nsApp = NSApplication.shared
        nsApp.setActivationPolicy(.accessory)

        // macOS 26 SpeechAnalyzer gate (compile target matches).
        guard #available(macOS 26.0, *) else {
            emitErrorAndExit("Voice dictation requires macOS 26 or later.")
        }

        // SIGTERM/SIGINT -> close stdin, which unblocks the EOF reader and
        // stops the session the same way a normal speech:stop does.
        installSignalStop()

        // Diagnostics mode: run the engine init sequence with checkpoints
        // and exit — validates the pipeline without audio hardware.
        if ProcessInfo.processInfo.environment["SPEECH_HELPER_SELFTEST"] == "1" {
            serveMainLoop { await runEngineSelfTest() }
            Foundation.exit(0)
        }

        // Microphone permission is normally granted via the parent app's
        // systemPreferences.askForMediaAccess before spawn; the check below
        // is a fallback for unusual contexts. requestAccess delivers its
        // completion on the main queue, so the main thread must keep
        // servicing the run loop while waiting — a semaphore block would
        // hang forever in this CLI context.
        guard requestMicPermission() else {
            emitErrorAndExit(
                "Microphone access is required for voice input. Enable it in System Settings → Privacy & Security → Microphone."
            )
        }

        let options = SessionOptions.parse(CommandLine.arguments)
        let stopBox = StopContinuationBox()
        serveMainLoop { await runSession(stopBox: stopBox, options: options) }
        Foundation.exit(0)
    }

    /// Dispatch-signal sources are async-safe; the handler closes stdin so the
    /// blocking reader in the session task observes EOF.
    private static func installSignalStop() {
        for sig in [SIGTERM, SIGINT] {
            signal(sig, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: sig, queue: DispatchQueue.global(qos: .userInitiated))
            source.setEventHandler {
                close(FileHandle.standardInput.fileDescriptor)
                // During engine setup nothing reads stdin yet, so the EOF can
                // go unobserved; make SIGTERM terminal within the parent's
                // escalation window regardless.
                DispatchQueue.global().asyncAfter(deadline: .now() + 0.6) {
                    Foundation.exit(0)
                }
            }
            source.resume()
        }
    }

    /// Requests microphone access. The requestAccess completion lands on the
    /// main queue, so the main thread must keep servicing its run loop while
    /// the TCC prompt is up — blocking on a semaphore would deadlock the CLI.
    /// Already-granted sessions take a synchronous fast path.
    private static func requestMicPermission() -> Bool {
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized:
            return true
        case .notDetermined:
            // While the TCC prompt (if any) is up, tell the parent so the UI
            // can show a waiting state instead of a silent mic button.
            emit(HelperEvent(type: "waiting", message: "Waiting for microphone permission…", text: nil, lang: nil, value: nil))
            var granted = false
            var answered = false
            AVCaptureDevice.requestAccess(for: .audio) { ok in
                granted = ok
                answered = true
            }
            // Upper bound covers a dismissed/ignored system prompt.
            let deadline = Date().addingTimeInterval(120)
            while !answered && Date() < deadline {
                _ = RunLoop.main.run(mode: .default, before: Date(timeIntervalSinceNow: 0.05))
            }
            return granted
        default:
            // Denied or restricted by MDM — no prompt possible.
            return false
        }
    }

    /// Consumes stdin until EOF (parent closed the pipe). Blocking POSIX read
    /// on a background thread; also released by fd-close from signal handlers.
    private static func readStdinUntilEOF() {
        let fd = FileHandle.standardInput.fileDescriptor
        let bufferSize = 4096
        let buffer = UnsafeMutablePointer<UInt8>.allocate(capacity: bufferSize)
        defer { buffer.deallocate() }
        while true {
            let n = read(fd, buffer, bufferSize)
            if n <= 0 { return }
        }
    }

    // MARK: - Session

    /// SPEECH_HELPER_SELFTEST checkpoint pass — mirrors runSession's engine
    /// init sequence without touching audio hardware or permissions.
    @available(macOS 26.0, *)
    private static func runEngineSelfTest() async {
        func step(_ label: String) {
            emit(HelperEvent(type: "waiting", message: "selftest: \(label)", text: nil, lang: nil, value: nil))
        }
        step("start")
        step("reserve zh_CN…")
        _ = try? await AssetInventory.reserve(locale: Locale(identifier: "zh_CN"))
        step("reserve en_US…")
        _ = try? await AssetInventory.reserve(locale: Locale(identifier: "en_US"))
        step("create transcribers…")
        let zh = SpeechTranscriber(
            locale: Locale(identifier: "zh_CN"),
            transcriptionOptions: [],
            reportingOptions: [.volatileResults, .fastResults],
            attributeOptions: [.transcriptionConfidence]
        )
        let en = SpeechTranscriber(
            locale: Locale(identifier: "en_US"),
            transcriptionOptions: [],
            reportingOptions: [.volatileResults, .fastResults],
            attributeOptions: [.transcriptionConfidence]
        )
        step("asset status…")
        let status = await AssetInventory.status(forModules: [zh, en])
        step("status=\(String(describing: status))")
        step("negotiate format…")
        let native = AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 1)
        let best = await SpeechAnalyzer.bestAvailableAudioFormat(
            compatibleWith: [zh, en], considering: native)
        step("best=\(best.map { String(Int($0.sampleRate)) } ?? "nil")")
        step("done")
    }

    @available(macOS 26.0, *)
    private static func runSession(stopBox: StopContinuationBox, options: SessionOptions) async {
        // Engine setup (XPC + model checks) can take a moment on first use;
        // surface it before the first await so the UI never sits silent.
        emit(HelperEvent(type: "waiting", message: "Preparing speech engine…", text: nil, lang: nil, value: nil))

        // 1. Reserve the locales we use (two of the five allowed slots).
        _ = try? await AssetInventory.reserve(locale: Locale(identifier: "zh_CN"))
        _ = try? await AssetInventory.reserve(locale: Locale(identifier: "en_US"))

        // 2. Fresh modules per session (reusing across analyzers crashes).
        let zhModule = SpeechTranscriber(
            locale: Locale(identifier: "zh_CN"),
            transcriptionOptions: [],
            reportingOptions: [.volatileResults, .fastResults],
            attributeOptions: [.transcriptionConfidence]
        )
        let enModule = SpeechTranscriber(
            locale: Locale(identifier: "en_US"),
            transcriptionOptions: [],
            reportingOptions: [.volatileResults, .fastResults],
            attributeOptions: [.transcriptionConfidence]
        )

        // 3. Ensure the speech models are installed (first run downloads).
        let status = await AssetInventory.status(forModules: [zhModule, enModule])
        switch status {
        case .supported, .downloading:
            emit(HelperEvent(type: "waiting", message: "Downloading speech model…", text: nil, lang: nil, value: nil))
            guard let request = try? await AssetInventory.assetInstallationRequest(supporting: [zhModule, enModule]) else {
                emitErrorAndExit("Could not start a speech model download.")
            }
            do {
                try await request.downloadAndInstall()
            } catch {
                emitErrorAndExit("Speech model download failed: \(error.localizedDescription)")
            }
        case .unsupported:
            emitErrorAndExit("Speech transcription is not supported for Chinese or English on this Mac.")
        default:
            break
        }

        let state = TranscriberState()
        let levelBox = LevelBox()

        do {
            // 4. Audio format + optional Apple Voice Processing (AEC + NS, AGC off) + analyzer.
            let engine = AVAudioEngine()
            let input = engine.inputNode
            if options.voiceProcessing {
                do {
                    try input.setVoiceProcessingEnabled(true)
                    input.isVoiceProcessingBypassed = false
                    input.isVoiceProcessingAGCEnabled = false
                    input.voiceProcessingOtherAudioDuckingConfiguration =
                        AVAudioVoiceProcessingOtherAudioDuckingConfiguration(
                            enableAdvancedDucking: false,
                            duckingLevel: .min
                        )
                } catch {
                    // Gracefully fall back to standard HAL input on unsupported devices.
                }
            }
            let native = input.outputFormat(forBus: 0)
            guard native.sampleRate > 0, native.channelCount > 0 else {
                emitErrorAndExit("No microphone input is available on this Mac.")
            }
            guard let best = await SpeechAnalyzer.bestAvailableAudioFormat(
                compatibleWith: [zhModule, enModule], considering: native) else {
                emitErrorAndExit("No compatible audio format could be negotiated for speech transcription.")
            }
            guard let converter = AVAudioConverter(from: native, to: best) else {
                emitErrorAndExit("Could not create the audio format converter.")
            }
            let analyzer = SpeechAnalyzer(modules: [zhModule, enModule])
            try await analyzer.prepareToAnalyze(in: best)

            let gate: AudioGateState? = options.noiseGate > 0
                ? AudioGateState(options: options, sampleRate: best.sampleRate)
                : nil

            // 5. Mic tap -> convert -> optional noise gate -> analyzer input stream (+ peak level).
            let outCapacity = AVAudioFrameCount(best.sampleRate * 0.12)
            var streamContinuation: AsyncStream<AnalyzerInput>.Continuation?
            let stream = AsyncStream<AnalyzerInput> { continuation in
                streamContinuation = continuation
                input.installTap(onBus: 0, bufferSize: AVAudioFrameCount(native.sampleRate * 0.05), format: native) { buffer, _ in
                    guard let out = AVAudioPCMBuffer(pcmFormat: best, frameCapacity: outCapacity) else { return }
                    var fed = false
                    let status = converter.convert(to: out, error: nil) { _, outStatus in
                        if fed {
                            outStatus.pointee = .noDataNow
                            return nil
                        }
                        fed = true
                        outStatus.pointee = .haveData
                        return buffer
                    }
                    if (status == .haveData || status == .inputRanDry), out.frameLength > 0 {
                        if let gate {
                            let res = gate.process(out, now: ProcessInfo.processInfo.systemUptime)
                            if res.displayLevel > levelBox.value { levelBox.value = res.displayLevel }
                            for b in res.buffers {
                                continuation.yield(AnalyzerInput(buffer: b))
                            }
                            if res.shouldStop {
                                stopBox.resume()
                            }
                        } else {
                            if let data = out.int16ChannelData?[0] {
                                let n = Int(out.frameLength)
                                var peak: Float = 0
                                for i in 0..<n {
                                    let v = abs(Float(data[i]) / 32768.0)
                                    if v > peak { peak = v }
                                }
                                if peak > levelBox.value { levelBox.value = peak }
                            }
                            continuation.yield(AnalyzerInput(buffer: out))
                        }
                    }
                }
            }
            guard let streamContinuation else {
                emitErrorAndExit("Could not start the microphone tap.")
            }

            // 6. Consume results from both modules (volatile + final).
            let resultTasks = [zhModule, enModule].map { module in
                Task {
                    do {
                        for try await result in module.results {
                            handleResult(
                                result,
                                lang: module === zhModule ? "ZH" : "EN",
                                state: state,
                                minConfidence: options.minConfidence
                            )
                        }
                    } catch {}
                }
            }

            // 7. Drive the analyzer from the stream (no exit on completion —
            // the session ends via stdin EOF, not analyzer completion).
            let analysisTask = Task {
                do {
                    _ = try await analyzer.analyzeSequence(stream)
                } catch {}
            }

            // 8. Level timer: report the tap peak ~15 Hz (JNote polls 10 Hz;
            // a bit faster reads better for a compact waveform).
            let levelTimer = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .utility))
            levelTimer.schedule(deadline: .now() + .milliseconds(66), repeating: .milliseconds(66))
            levelTimer.setEventHandler {
                let peak = levelBox.value
                levelBox.value = 0
                emit(HelperEvent(type: "level", message: nil, text: nil, lang: nil, value: Double(peak)))
            }
            levelTimer.resume()

            engine.prepare()
            try engine.start()
            emit(HelperEvent(type: "ready", message: nil, text: nil, lang: nil, value: nil))

            // 9. Suspend until stdin closes (stop request) — signal handlers
            // close the same fd, covering SIGTERM/SIGINT identically.
            await withCheckedContinuation { continuation in
                stopBox.store(continuation)
                DispatchQueue.global(qos: .userInitiated).async {
                    readStdinUntilEOF()
                    stopBox.resume()
                }
            }

            // 10. Graceful teardown: stop audio, finalize, emit final.
            levelTimer.cancel()
            // Tail grace for push-to-talk only; auto-endpoint already waited out trailing silence.
            if options.autoEndpointMs == 0 {
                try? await Task.sleep(nanoseconds: 300_000_000)
            }
            engine.stop()
            streamContinuation.finish()
            try? await analyzer.finalizeAndFinishThroughEndOfInput()
            // Cancel consumers only after finalize: their results streams
            // deliver the finalized transcript, cancelling early loses it.
            for task in resultTasks { task.cancel() }
            analysisTask.cancel()

            let winner = state.winningLanguage()
            var text = state.text(for: winner)
            let conf = state.confidence(for: winner)
            let gateMetrics = gate?.metrics()
            if let gateMetrics, !gateMetrics.valid {
                text = ""
            }
            if options.minConfidence > 0, let conf, conf < options.minConfidence {
                text = ""
            }
            emit(HelperEvent(
                type: "final",
                text: text,
                lang: winner,
                confidence: conf.map { ($0 * 1000).rounded() / 1000 },
                rmsAvg: gateMetrics.map { ($0.rmsAvg * 10000).rounded() / 10000 },
                rmsPeak: gateMetrics.map { ($0.rmsPeak * 10000).rounded() / 10000 },
                nearFieldStrong: gateMetrics?.nearFieldStrong
            ))
        } catch {
            emitErrorAndExit("Speech transcription failed: \(error.localizedDescription)")
        }
    }

    @available(macOS 26.0, *)
    private static func handleResult(
        _ result: SpeechTranscriber.Result,
        lang: String,
        state: TranscriberState,
        minConfidence: Double
    ) {
        let text = String(result.text.characters)
        let conf = averageConfidence(result.text)
        state.record(text: text, confidence: conf, for: lang)
        if minConfidence > 0, let conf, conf < minConfidence {
            return
        }
        // Only surface the winning module's text as partial (whole-tail replace).
        if state.winningLanguage() == lang {
            emit(HelperEvent(
                type: "partial",
                text: text,
                lang: lang,
                confidence: conf.map { ($0 * 1000).rounded() / 1000 }
            ))
        }
    }

    @available(macOS 26.0, *)
    private static func averageConfidence(_ text: AttributedString) -> Double? {
        var total = 0.0
        var count = 0
        for run in text.runs {
            if let confidence = run.attributes[keyPath: \.transcriptionConfidence] {
                total += confidence
                count += 1
            }
        }
        guard count > 0 else { return nil }
        return total / Double(count)
    }
}
