import Foundation
import Capacitor
import AVFoundation
import CoreMedia
#if canImport(UIKit)
import UIKit
#endif

/**
 PermissionSounds — the player behind the Sounds screen (1.11.1).

 Why it exists. In 1.11.0 the sound was played by the web page: two media
 elements took turns every 84 seconds, and each turn was started by
 JavaScript. That works for as long as iOS keeps the page running behind a
 locked screen, and it was built to fall silent the moment iOS did not. On a
 real night it went quiet before the timer was up.

 What this does instead. The page makes the sound exactly as before, hands
 one seamless 90-second loop to this plugin once, and from then on nothing in
 the night depends on the page:

   - ONE AVAudioPlayer loops the file (numberOfLoops = -1). No hand-over, so
     there is no turn to miss.
   - The end time lives here. A native timer fades the sound out over its
     last twenty seconds and stops it. It can never play past the time asked
     for, and it does not need the page to stop it.
   - If something interrupts it (a call, an alarm) it starts again when the
     interruption ends, for as long as there is time left. If the system's
     audio services restart, the player is rebuilt.
   - The session is .playback, so the ring switch does not silence it, and
     mixes with other audio, so another app making a sound does not knock it
     out and it never takes over someone else's playback. The cost of mixing:
     no lock-screen card. Stop is in the app.

 Recorded sounds (1.13.0). Most sounds are now real field recordings that
 ship inside the app as AAC (the .m4a files in www/sounds, built by
 scripts/build-sounds.py). The first time one is played, `start` gets its
 `src` and `frames`, decodes the bundled file once (AVAssetReader, which
 honours the file's edit list) to a 16-bit WAV in the caches folder, trims
 any encoder priming at the front, keeps exactly `frames` frames, and loops
 that like every other sound. Looping the WAV, not the AAC, is what makes
 the join sample-exact.

 It plays audio. It never records, it reads only its own bundled sounds,
 and it writes only its own loops in the caches folder.
 */
@objc(PermissionSoundsPlugin)
public class PermissionSoundsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "PermissionSoundsPlugin"
    public let jsName = "PermissionSounds"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "store", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setEnd", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise)
    ]

    private static let fadeIn: TimeInterval = 2
    private static let fadeOut: Double = 20

    // Everything below is read and written on the main queue only.
    private var player: AVAudioPlayer?
    private var currentURL: URL?
    private var soundId = ""
    private var endsAt: Double = 0          // epoch milliseconds; 0 = nothing is running
    private var from: Double = 0
    private var held = false                // it should be sounding and is not
    private var fading = false
    private var beat = 0
    private var ticker: Timer?
    private var observers: [NSObjectProtocol] = []
    private var savedCategory: AVAudioSession.Category?
    private var savedMode: AVAudioSession.Mode = .default
    private var savedOptions: AVAudioSession.CategoryOptions = []
    private var startSeq = 0                // a newer start (or a stop) supersedes a decode still running

    private func nowMs() -> Double { return Date().timeIntervalSince1970 * 1000 }

    /// caches/permission-sounds/<id>-<v>.wav. Names are letters and digits
    /// only, so nothing the page sends can point outside that folder.
    private func fileURL(_ id: String, _ v: String) -> URL? {
        let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyz0123456789")
        let plain: (String) -> Bool = { s in
            !s.isEmpty && s.count <= 24 && s.unicodeScalars.allSatisfy { allowed.contains($0) }
        }
        guard plain(id), plain(v),
              let base = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else { return nil }
        return base.appendingPathComponent("permission-sounds", isDirectory: true)
                   .appendingPathComponent(id + "-" + v + ".wav")
    }

    private func snapshot(_ done: Bool) -> [String: Any] {
        return ["playing": endsAt > 0, "held": held, "id": soundId, "endsAt": endsAt, "from": from, "done": done]
    }
    private func emit(_ done: Bool) { notifyListeners("state", data: snapshot(done)) }
    private func setHeld(_ h: Bool) { if held != h { held = h; emit(false) } }

    // MARK: - what the page can ask for

    /// Keep one sound's loop: `{id, v, data}` where data is a base64 WAV.
    @objc func store(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        let v = call.getString("v") ?? ""
        guard let url = fileURL(id, v) else { call.resolve(["ok": false, "reason": "bad-name"]); return }
        guard let b64 = call.getString("data"), let data = Data(base64Encoded: b64), data.count > 44 else {
            call.resolve(["ok": false, "reason": "no-audio"]); return
        }
        DispatchQueue.main.async {
            do {
                let fm = FileManager.default
                let dir = url.deletingLastPathComponent()
                try fm.createDirectory(at: dir, withIntermediateDirectories: true, attributes: nil)
                // one file per sound: an older version of the same sound goes
                if let old = try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil, options: []) {
                    for f in old where f.lastPathComponent.hasPrefix(id + "-") && f.lastPathComponent != url.lastPathComponent {
                        try? fm.removeItem(at: f)
                    }
                }
                try data.write(to: url, options: .atomic)
                call.resolve(["ok": true])
            } catch {
                call.resolve(["ok": false, "reason": "write-failed"])
            }
        }
    }

    /// Play `{id, v}` until `endsAt` (epoch ms). Resolves `{ok:false,
    /// reason:"missing"}` when the loop has not been stored (or iOS cleared
    /// the caches), so the page can store it and ask again.
    @objc func start(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        let v = call.getString("v") ?? ""
        let ends = call.getDouble("endsAt") ?? 0
        let src = call.getString("src") ?? ""
        let frames = Int(call.getDouble("frames") ?? 0)
        DispatchQueue.main.async {
            self.startSeq += 1
            let seq = self.startSeq
            guard let url = self.fileURL(id, v) else { call.resolve(["ok": false, "reason": "bad-name"]); return }
            guard ends - self.nowMs() > 1000 else { call.resolve(["ok": false, "reason": "past"]); return }
            if FileManager.default.fileExists(atPath: url.path) { self.play(call, id, url, ends); return }
            guard !src.isEmpty else { call.resolve(["ok": false, "reason": "missing"]); return }
            guard let bundled = self.bundledURL(src) else { call.resolve(["ok": false, "reason": "bad-src"]); return }
            // First play of a recording: decode it once, off the main thread.
            DispatchQueue.global(qos: .userInitiated).async {
                // a `let`: DispatchQueue's closures are @Sendable, and a captured
                // `var` read on the main queue is a compile error there
                let failure: String
                do { try self.decodeLoop(bundled, frames: frames, id: id, to: url); failure = "" } catch { failure = error.localizedDescription }
                DispatchQueue.main.async {
                    if seq != self.startSeq { call.resolve(["ok": false, "reason": "superseded"]); return }
                    if !failure.isEmpty { call.resolve(["ok": false, "reason": "decode-failed", "detail": failure]); return }
                    guard ends - self.nowMs() > 1000 else { call.resolve(["ok": false, "reason": "past"]); return }
                    self.play(call, id, url, ends)
                }
            }
        }
    }

    private func play(_ call: CAPPluginCall, _ id: String, _ url: URL, _ ends: Double) {
        halt()
        soundId = id; endsAt = ends; from = nowMs()
        do {
            try begin(url)
            observe()
            startTicker()
            call.resolve(["ok": true])
        } catch {
            halt()
            call.resolve(["ok": false, "reason": "failed", "detail": error.localizedDescription])
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.startSeq += 1; self.halt(); call.resolve(["ok": true]) }
    }

    // MARK: - recorded sounds

    /// A sound that ships with the app: "sounds/<name>.m4a" inside the web
    /// folder Capacitor bundles as `public`. Nothing else is accepted.
    private func bundledURL(_ src: String) -> URL? {
        let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyz0123456789-")
        guard src.hasPrefix("sounds/"), src.hasSuffix(".m4a") else { return nil }
        let name = String(src.dropFirst("sounds/".count).dropLast(".m4a".count))
        guard !name.isEmpty, name.count <= 32, name.unicodeScalars.allSatisfy({ allowed.contains($0) }),
              let pub = Bundle.main.url(forResource: "public", withExtension: nil) else { return nil }
        let url = pub.appendingPathComponent("sounds", isDirectory: true).appendingPathComponent(name + ".m4a")
        return FileManager.default.fileExists(atPath: url.path) ? url : nil
    }

    private func fail(_ why: String) -> NSError {
        return NSError(domain: "PermissionSounds", code: 2, userInfo: [NSLocalizedDescriptionKey: why])
    }

    /// Decode a bundled recording to a 44.1 kHz stereo 16-bit WAV loop at `dst`.
    private func decodeLoop(_ src: URL, frames: Int, id: String, to dst: URL) throws {
        let asset = AVURLAsset(url: src)
        guard let track = asset.tracks(withMediaType: .audio).first else { throw fail("no audio in the recording") }
        let reader = try AVAssetReader(asset: asset)
        let settings: [String: Any] = [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVSampleRateKey: 44100,
            AVNumberOfChannelsKey: 2,
            AVLinearPCMBitDepthKey: 16,
            AVLinearPCMIsFloatKey: false,
            AVLinearPCMIsBigEndianKey: false,
            AVLinearPCMIsNonInterleaved: false
        ]
        let output = AVAssetReaderTrackOutput(track: track, outputSettings: settings)
        output.alwaysCopiesSampleData = false
        guard reader.canAdd(output) else { throw fail("the recording cannot be read") }
        reader.add(output)
        guard reader.startReading() else { throw fail("the recording cannot be read") }
        var pcm = Data()
        pcm.reserveCapacity(max(frames, 44100) * 4 + 65536)
        while let buffer = output.copyNextSampleBuffer() {
            guard let block = CMSampleBufferGetDataBuffer(buffer) else { continue }
            let length = CMBlockBufferGetDataLength(block)
            if length == 0 { continue }
            var chunk = Data(count: length)
            let status = chunk.withUnsafeMutableBytes { (raw: UnsafeMutableRawBufferPointer) -> OSStatus in
                guard let base = raw.baseAddress else { return -1 }
                return CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: length, destination: base)
            }
            if status == kCMBlockBufferNoErr { pcm.append(chunk) }
        }
        guard reader.status == .completed else { throw fail("the recording stopped part way") }
        let total = pcm.count / 4
        // An encoder's priming decodes as near-silence at the very front; a
        // recording never has 1,000 samples running that quiet, so a run of
        // them at the start is priming and is dropped (at most 2,112, AAC's).
        var lead = 0
        pcm.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
            let s = raw.bindMemory(to: Int16.self)
            let cap = min(2112, total)
            while lead < cap && abs(Int(s[lead * 2])) <= 64 && abs(Int(s[lead * 2 + 1])) <= 64 { lead += 1 }
        }
        if lead < 256 { lead = 0 }          // a short quiet start is the recording itself
        let keep = frames > 0 ? min(frames, total - lead) : total - lead
        guard keep >= 22050 else { throw fail("the recording is too short") }
        var wav = Data()
        func u32(_ v: UInt32) { var x = v.littleEndian; withUnsafeBytes(of: &x) { wav.append(contentsOf: $0) } }
        func u16(_ v: UInt16) { var x = v.littleEndian; withUnsafeBytes(of: &x) { wav.append(contentsOf: $0) } }
        let bytes = UInt32(keep * 4)
        wav.append(contentsOf: Array("RIFF".utf8)); u32(36 + bytes); wav.append(contentsOf: Array("WAVE".utf8))
        wav.append(contentsOf: Array("fmt ".utf8)); u32(16); u16(1); u16(2); u32(44100); u32(44100 * 4); u16(4); u16(16)
        wav.append(contentsOf: Array("data".utf8)); u32(bytes)
        wav.append(pcm.subdata(in: (lead * 4)..<((lead + keep) * 4)))
        let fm = FileManager.default
        let dir = dst.deletingLastPathComponent()
        try fm.createDirectory(at: dir, withIntermediateDirectories: true, attributes: nil)
        if let old = try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil, options: []) {
            for f in old where f.lastPathComponent.hasPrefix(id + "-") && f.lastPathComponent != dst.lastPathComponent {
                try? fm.removeItem(at: f)
            }
        }
        try wav.write(to: dst, options: .atomic)
    }

    /// A new end time for the sound that is playing.
    @objc func setEnd(_ call: CAPPluginCall) {
        let ends = call.getDouble("endsAt") ?? 0
        DispatchQueue.main.async {
            guard self.endsAt > 0, ends - self.nowMs() > 1000 else { call.resolve(["ok": false]); return }
            self.endsAt = ends; self.from = self.nowMs()
            if self.fading, let p = self.player {       // it had begun its last fade: bring it back up
                self.fading = false
                p.setVolume(1, fadeDuration: 1)
            }
            call.resolve(["ok": true])
        }
    }

    @objc func status(_ call: CAPPluginCall) {
        DispatchQueue.main.async { call.resolve(self.snapshot(false)) }
    }

    // MARK: - the player

    private func claimSession() throws {
        let s = AVAudioSession.sharedInstance()
        if savedCategory == nil { savedCategory = s.category; savedMode = s.mode; savedOptions = s.categoryOptions }
        try s.setCategory(.playback, mode: .default, options: [.mixWithOthers])
        try s.setActive(true)
    }
    /// Hand the session back as it was found (the app sets it up for voice
    /// notes at launch), so recording and playback of entries are untouched.
    private func releaseSession() {
        guard let c = savedCategory else { return }
        savedCategory = nil
        try? AVAudioSession.sharedInstance().setCategory(c, mode: savedMode, options: savedOptions)
    }

    private func begin(_ url: URL) throws {
        try claimSession()
        let p = try AVAudioPlayer(contentsOf: url)
        p.numberOfLoops = -1
        p.volume = 0
        guard p.prepareToPlay(), p.play() else {
            throw NSError(domain: "PermissionSounds", code: 1, userInfo: [NSLocalizedDescriptionKey: "the player would not start"])
        }
        p.setVolume(1, fadeDuration: PermissionSoundsPlugin.fadeIn)
        player = p; currentURL = url; fading = false; beat = 0
    }

    private func halt() {
        ticker?.invalidate(); ticker = nil
        player?.stop(); player = nil
        currentURL = nil; soundId = ""; endsAt = 0; from = 0; held = false; fading = false; beat = 0
        releaseSession()
    }

    private func finish() { halt(); emit(true) }

    /// Get it sounding again, if there is still time on the clock.
    private func resume() {
        guard endsAt > 0 else { return }
        if endsAt - nowMs() <= 0 { finish(); return }
        if let p = player {
            if p.isPlaying { beat = 0; setHeld(false); return }
            do { try AVAudioSession.sharedInstance().setActive(true) } catch { setHeld(true); return }
            fading = false
            p.volume = 0
            if p.play() {
                p.setVolume(1, fadeDuration: PermissionSoundsPlugin.fadeIn)
                beat = 0; setHeld(false); return
            }
            player = nil                    // a player that will not start again is replaced
        }
        guard let url = currentURL else { setHeld(true); return }
        do { try begin(url); setHeld(false) } catch { setHeld(true) }
    }

    private func startTicker() {
        ticker?.invalidate()
        let t = Timer(timeInterval: 1, repeats: true) { [weak self] _ in self?.tick() }
        RunLoop.main.add(t, forMode: .common)
        ticker = t
    }

    private func tick() {
        guard endsAt > 0 else { ticker?.invalidate(); ticker = nil; return }
        let left = (endsAt - nowMs()) / 1000
        if left <= 0 { finish(); return }
        guard let p = player, p.isPlaying else {
            beat += 1
            setHeld(true)
            if beat == 1 || beat % 5 == 0 { resume() }
            return
        }
        beat = 0
        setHeld(false)
        if left <= PermissionSoundsPlugin.fadeOut && !fading {
            fading = true
            p.setVolume(0, fadeDuration: max(0.2, left))
        }
    }

    // MARK: - what the system does to it

    private func observe() {
        guard observers.isEmpty else { return }
        let nc = NotificationCenter.default
        observers.append(nc.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
            self?.interrupted(note)
        })
        observers.append(nc.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: .main) { [weak self] _ in
            guard let me = self, me.endsAt > 0 else { return }
            me.player = nil                 // the old player died with the audio server
            me.resume()
        })
        #if canImport(UIKit)
        observers.append(nc.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
            self?.resume()
        })
        #endif
    }

    private func interrupted(_ note: Notification) {
        guard endsAt > 0 else { return }
        let raw = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? NSNumber)?.uintValue ?? 1
        if AVAudioSession.InterruptionType(rawValue: raw) == .ended {
            // There is still time on the timer the person set, so it carries
            // on whether or not the system says it "should".
            resume()
        } else {
            setHeld(true)
        }
    }
}
