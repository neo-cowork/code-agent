// microphone-capture.swift
// macOS AVFoundation + CoreAudio 独立麦克风采集工具：
// - 输出 16kHz mono signed 16-bit little-endian (s16le) 原始 PCM
// - 默认写到 stdout；传 --output <path> 时写到目标文件/FIFO
// - 跳过虚拟回环设备（BlackHole / LarkAudioDevice / Microsoft Teams Audio / Soundflower），
//   优先选择真实输入硬件或内置麦克风
// 编译: swiftc -O -framework AVFoundation -framework AudioToolbox -framework CoreAudio -o scripts/microphone-capture scripts/runtime-assets/microphone-capture.swift

import Foundation
import AVFoundation
import AudioToolbox
import CoreAudio

private let targetSampleRate: Double = 16_000
private let targetChannels: AVAudioChannelCount = 1
private let recoveryWindow: TimeInterval = 10
private let maxRecoveriesInWindow = 3
private let virtualDeviceSubstrings = [
    "BlackHole",
    "LarkAudioDevice",
    "Microsoft Teams Audio",
    "Soundflower",
]

private enum MicrophoneCaptureError: Error, CustomStringConvertible {
    case invalidArguments
    case outputOpenFailed(String, Int32)
    case audioFormatUnavailable
    case inputFormatUnavailable

    var description: String {
        switch self {
        case .invalidArguments:
            return "usage: microphone-capture [--output <path>]"
        case .outputOpenFailed(let path, let code):
            return "failed to open output '\(path)' (errno \(code))"
        case .audioFormatUnavailable:
            return "failed to create 16kHz mono s16le PCM format"
        case .inputFormatUnavailable:
            return "audio input format unavailable"
        }
    }
}

private struct Arguments {
    let outputPath: String?

    static func parse(_ raw: [String]) throws -> Arguments {
        var outputPath: String?
        var index = 1
        while index < raw.count {
            switch raw[index] {
            case "--output" where index + 1 < raw.count:
                let value = raw[index + 1]
                guard !value.isEmpty else {
                    throw MicrophoneCaptureError.invalidArguments
                }
                outputPath = value
                index += 2
            default:
                throw MicrophoneCaptureError.invalidArguments
            }
        }
        return Arguments(outputPath: outputPath)
    }
}

private struct InputDeviceInfo {
    let id: AudioDeviceID
    let name: String
    let transportType: UInt32
}

private func audioObjectString(
    _ objectID: AudioObjectID,
    selector: AudioObjectPropertySelector
) -> String? {
    var address = AudioObjectPropertyAddress(
        mSelector: selector,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    guard AudioObjectHasProperty(objectID, &address) else { return nil }
    var value: Unmanaged<CFString>?
    var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
    let status = AudioObjectGetPropertyData(objectID, &address, 0, nil, &size, &value)
    return status == noErr ? value?.takeUnretainedValue() as String? : nil
}

private func audioObjectUInt32(
    _ objectID: AudioObjectID,
    selector: AudioObjectPropertySelector
) -> UInt32? {
    var address = AudioObjectPropertyAddress(
        mSelector: selector,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    guard AudioObjectHasProperty(objectID, &address) else { return nil }
    var value: UInt32 = 0
    var size = UInt32(MemoryLayout<UInt32>.size)
    let status = AudioObjectGetPropertyData(objectID, &address, 0, nil, &size, &value)
    return status == noErr ? value : nil
}

private func hasInputStreams(_ deviceID: AudioDeviceID) -> Bool {
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioDevicePropertyStreams,
        mScope: kAudioDevicePropertyScopeInput,
        mElement: kAudioObjectPropertyElementMain
    )
    var size: UInt32 = 0
    return AudioObjectGetPropertyDataSize(deviceID, &address, 0, nil, &size) == noErr
        && size >= UInt32(MemoryLayout<AudioStreamID>.size)
}

private func defaultInputDeviceID() -> AudioDeviceID? {
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyDefaultInputDevice,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var deviceID: AudioDeviceID = kAudioObjectUnknown
    var size = UInt32(MemoryLayout<AudioDeviceID>.size)
    let status = AudioObjectGetPropertyData(
        AudioObjectID(kAudioObjectSystemObject),
        &address,
        0,
        nil,
        &size,
        &deviceID
    )
    guard status == noErr, deviceID != kAudioObjectUnknown else { return nil }
    return deviceID
}

private func listInputDevices() -> [InputDeviceInfo] {
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyDevices,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var size: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(
        AudioObjectID(kAudioObjectSystemObject),
        &address,
        0,
        nil,
        &size
    ) == noErr else {
        return []
    }
    let count = Int(size) / MemoryLayout<AudioDeviceID>.size
    guard count > 0 else { return [] }
    var deviceIDs = [AudioDeviceID](repeating: 0, count: count)
    let status = deviceIDs.withUnsafeMutableBytes { bytes in
        AudioObjectGetPropertyData(
            AudioObjectID(kAudioObjectSystemObject),
            &address,
            0,
            nil,
            &size,
            bytes.baseAddress!
        )
    }
    guard status == noErr else { return [] }
    return deviceIDs.compactMap { deviceID in
        guard hasInputStreams(deviceID) else { return nil }
        let name = audioObjectString(deviceID, selector: kAudioObjectPropertyName) ?? ""
        let transportType = audioObjectUInt32(deviceID, selector: kAudioDevicePropertyTransportType) ?? 0
        return InputDeviceInfo(id: deviceID, name: name, transportType: transportType)
    }
}

private func isVirtualLoopbackDevice(_ name: String) -> Bool {
    virtualDeviceSubstrings.contains { substring in
        name.range(of: substring, options: .caseInsensitive) != nil
    }
}

private func isBuiltInMicrophone(_ device: InputDeviceInfo) -> Bool {
    if isVirtualLoopbackDevice(device.name) {
        return false
    }
    return device.transportType == kAudioDeviceTransportTypeBuiltIn
        || (device.name.contains("MacBook") && device.name.contains("Microphone"))
}

private func preferredInputDevice() -> InputDeviceInfo? {
    let devices = listInputDevices()
    guard !devices.isEmpty else { return nil }

    if let defaultID = defaultInputDeviceID(),
       let currentDefault = devices.first(where: { $0.id == defaultID }),
       !isVirtualLoopbackDevice(currentDefault.name) {
        return currentDefault
    }

    if let builtIn = devices.first(where: { isBuiltInMicrophone($0) }) {
        return builtIn
    }

    if let realDevice = devices.first(where: { !isVirtualLoopbackDevice($0.name) }) {
        return realDevice
    }

    return nil
}

private func selectPreferredInputDevice(on inputNode: AVAudioInputNode) {
    guard let chosen = preferredInputDevice() else { return }
    guard let audioUnit = inputNode.audioUnit else {
        fputs("microphone-capture: input audioUnit unavailable; using system default\n", stderr)
        return
    }
    var selectedID = chosen.id
    let status = AudioUnitSetProperty(
        audioUnit,
        kAudioOutputUnitProperty_CurrentDevice,
        kAudioUnitScope_Global,
        0,
        &selectedID,
        UInt32(MemoryLayout<AudioDeviceID>.size)
    )
    if status == noErr {
        fputs("microphone-capture: selected input device '\(chosen.name)'\n", stderr)
    } else {
        fputs(
            "microphone-capture: failed to select input device '\(chosen.name)' (OSStatus \(status)); using system default\n",
            stderr
        )
    }
}

private func openOutputHandle(path: String?) throws -> (handle: FileHandle, shouldClose: Bool) {
    guard let path else {
        return (FileHandle.standardOutput, false)
    }
    var statBuf = stat()
    let isFifo = stat(path, &statBuf) == 0 && (statBuf.st_mode & S_IFMT) == S_IFIFO
    let fd: Int32
    if isFifo {
        fd = Darwin.open(path, O_WRONLY)
    } else {
        fd = Darwin.open(path, O_WRONLY | O_CREAT | O_TRUNC, 0o644)
    }
    guard fd >= 0 else {
        throw MicrophoneCaptureError.outputOpenFailed(path, errno)
    }
    return (FileHandle(fileDescriptor: fd, closeOnDealloc: true), true)
}

private final class MicrophoneCapture {
    private let engine = AVAudioEngine()
    private let targetFormat: AVAudioFormat
    private let outputHandle: FileHandle
    private let closeOutputOnStop: Bool
    private let stateLock = NSLock()
    private let engineLock = NSLock()
    private let writeLock = NSLock()
    private let recoveryQueue = DispatchQueue(label: "microphone-capture.recovery")

    private var converter: AVAudioConverter?
    private var tapInstalled = false
    private var stopped = false
    private var writeClosed = false
    private var recoveryPending = false
    private var recoveryTimestamps: [TimeInterval] = []
    private var configObserver: NSObjectProtocol?
    private var firstFrameLogged = false

    init(outputPath: String?) throws {
        guard let format = AVAudioFormat(
            commonFormat: .pcmFormatInt16,
            sampleRate: targetSampleRate,
            channels: targetChannels,
            interleaved: true
        ) else {
            throw MicrophoneCaptureError.audioFormatUnavailable
        }
        self.targetFormat = format
        let opened = try openOutputHandle(path: outputPath)
        self.outputHandle = opened.handle
        self.closeOutputOnStop = opened.shouldClose
    }

    func start() throws {
        configObserver = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange,
            object: engine,
            queue: nil
        ) { [weak self] _ in
            self?.handleConfigurationChange()
        }
        engineLock.lock()
        defer { engineLock.unlock() }
        try rebuildAndStartEngineLocked()
        fputs("microphone-capture: started (16kHz mono s16le)\n", stderr)
    }

    func stop() {
        stateLock.lock()
        if stopped {
            stateLock.unlock()
            return
        }
        stopped = true
        writeClosed = true
        let observer = configObserver
        configObserver = nil
        stateLock.unlock()

        if let observer {
            NotificationCenter.default.removeObserver(observer)
        }
        engineLock.lock()
        removeTapLocked()
        engine.stop()
        engineLock.unlock()

        if closeOutputOnStop {
            writeLock.lock()
            try? outputHandle.close()
            writeLock.unlock()
        }
        fputs("microphone-capture: stopped\n", stderr)
    }

    private func removeTapLocked() {
        if tapInstalled {
            engine.inputNode.removeTap(onBus: 0)
            tapInstalled = false
        }
    }

    private func rebuildAndStartEngineLocked() throws {
        removeTapLocked()
        engine.stop()

        let inputNode = engine.inputNode
        selectPreferredInputDevice(on: inputNode)

        let inputFormat = inputNode.outputFormat(forBus: 0)
        guard inputFormat.sampleRate > 0, inputFormat.channelCount > 0 else {
            throw MicrophoneCaptureError.inputFormatUnavailable
        }
        guard let converter = AVAudioConverter(from: inputFormat, to: targetFormat) else {
            throw MicrophoneCaptureError.audioFormatUnavailable
        }
        converter.channelMap = [0]
        self.converter = converter
        fputs(
            "microphone-capture: input \(inputFormat.channelCount)ch@\(Int(inputFormat.sampleRate))Hz channelMap=\(converter.channelMap)\n",
            stderr
        )

        inputNode.installTap(onBus: 0, bufferSize: 1024, format: inputFormat) { [weak self, converter] buffer, _ in
            self?.consumeInput(buffer, converter: converter)
        }
        tapInstalled = true

        engine.prepare()
        try engine.start()
    }

    private func handleConfigurationChange() {
        stateLock.lock()
        guard !stopped, !writeClosed, !recoveryPending else {
            stateLock.unlock()
            return
        }
        recoveryPending = true
        stateLock.unlock()

        recoveryQueue.async { [weak self] in
            guard let self else { return }
            let now = Date.timeIntervalSinceReferenceDate

            self.stateLock.lock()
            let inactive = self.stopped || self.writeClosed
            self.recoveryTimestamps.removeAll { now - $0 > recoveryWindow }
            self.recoveryTimestamps.append(now)
            let attempts = self.recoveryTimestamps.count
            self.stateLock.unlock()

            guard !inactive else {
                self.stateLock.lock()
                self.recoveryPending = false
                self.stateLock.unlock()
                return
            }

            if attempts > maxRecoveriesInWindow {
                fputs(
                    "microphone-capture: configuration changed too frequently (\(attempts)/\(maxRecoveriesInWindow) in \(Int(recoveryWindow))s); exiting\n",
                    stderr
                )
                DispatchQueue.main.async {
                    self.stop()
                    exit(1)
                }
                return
            }

            self.engineLock.lock()
            self.stateLock.lock()
            let cancelled = self.stopped || self.writeClosed
            self.stateLock.unlock()
            if cancelled {
                self.engineLock.unlock()
                self.stateLock.lock()
                self.recoveryPending = false
                self.stateLock.unlock()
                return
            }
            var recoveryError: Error?
            do {
                try self.rebuildAndStartEngineLocked()
                fputs(
                    "microphone-capture: restarted after configuration change (\(attempts)/\(maxRecoveriesInWindow))\n",
                    stderr
                )
            } catch {
                recoveryError = error
            }
            self.engineLock.unlock()

            self.stateLock.lock()
            self.recoveryPending = false
            self.stateLock.unlock()

            if let recoveryError {
                fputs("microphone-capture: failed to recover after configuration change: \(recoveryError)\n", stderr)
                DispatchQueue.main.async {
                    self.stop()
                    exit(1)
                }
            }
        }
    }

    private func consumeInput(_ input: AVAudioPCMBuffer, converter: AVAudioConverter) {
        stateLock.lock()
        let inactive = stopped || writeClosed
        stateLock.unlock()
        guard !inactive else { return }

        let ratio = targetSampleRate / input.format.sampleRate
        let capacity = max(1, AVAudioFrameCount(ceil(Double(input.frameLength) * ratio)) + 1)
        guard let output = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: capacity) else {
            return
        }

        var supplied = false
        var conversionError: NSError?
        let status = converter.convert(to: output, error: &conversionError) { _, outStatus in
            if supplied {
                outStatus.pointee = .noDataNow
                return nil
            }
            supplied = true
            outStatus.pointee = .haveData
            return input
        }
        guard status != .error, conversionError == nil, output.frameLength > 0 else {
            return
        }
        guard let raw = output.audioBufferList.pointee.mBuffers.mData else {
            return
        }
        let byteCount = Int(output.frameLength) * MemoryLayout<Int16>.size
        let pcm = Data(bytes: raw, count: byteCount)

        stateLock.lock()
        let shouldSkip = stopped || writeClosed
        let logFirst = !shouldSkip && !firstFrameLogged
        if logFirst {
            firstFrameLogged = true
        }
        stateLock.unlock()
        guard !shouldSkip else { return }

        if logFirst {
            fputs("microphone-capture: capturing (first PCM frame written)\n", stderr)
        }

        var writeFailed = false
        writeLock.lock()
        do {
            try outputHandle.write(contentsOf: pcm)
        } catch {
            writeFailed = true
        }
        writeLock.unlock()

        if writeFailed {
            // Never call removeTap/engine.stop synchronously inside the audio tap callback thread
            // (CoreAudio deadlocks waiting for the in-flight tap callback to return).
            stateLock.lock()
            let shouldScheduleExit = !writeClosed
            writeClosed = true
            stateLock.unlock()
            if shouldScheduleExit {
                DispatchQueue.main.async { [weak self] in
                    self?.stop()
                    exit(0)
                }
            }
        }
    }
}

private let arguments: Arguments
do {
    arguments = try Arguments.parse(CommandLine.arguments)
} catch {
    fputs("microphone-capture: \(error)\n", stderr)
    exit(2)
}

private let capture: MicrophoneCapture
do {
    capture = try MicrophoneCapture(outputPath: arguments.outputPath)
} catch {
    fputs("microphone-capture: \(error)\n", stderr)
    exit(1)
}

private var signalSources: [DispatchSourceSignal] = []

private func installSignalHandler(_ sig: Int32) {
    let source = DispatchSource.makeSignalSource(signal: sig, queue: .main)
    source.setEventHandler {
        capture.stop()
        exit(0)
    }
    source.resume()
    signalSources.append(source)
    signal(sig, SIG_IGN)
}

installSignalHandler(SIGINT)
installSignalHandler(SIGTERM)
installSignalHandler(SIGPIPE)

do {
    try capture.start()
} catch {
    fputs("microphone-capture: failed to start: \(error)\n", stderr)
    capture.stop()
    exit(1)
}

RunLoop.main.run()
