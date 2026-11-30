import Foundation
import Capacitor
import AVFoundation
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

 It plays audio. It never records, and it touches no file but its own copies
 of the four generated sounds in the caches folder.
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
        DispatchQueue.main.async {
            guard let url = self.fileURL(id, v), FileManager.default.fileExists(atPath: url.path) else {
                call.resolve(["ok": false, "reason": "missing"]); return
            }
            guard ends - self.nowMs() > 1000 else { call.resolve(["ok": false, "reason": "past"]); return }
            self.halt()
            self.soundId = id; self.endsAt = ends; self.from = self.nowMs()
            do {
                try self.begin(url)
                self.observe()
                self.startTicker()
                call.resolve(["ok": true])
            } catch {
                self.halt()
                call.resolve(["ok": false, "reason": "failed", "detail": error.localizedDescription])
            }
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.halt(); call.resolve(["ok": true]) }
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
