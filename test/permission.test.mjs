/* ============================================================
   Permission — smoke + logic tests (no deps, run with: npm test)
   Validates the pieces most likely to break the live app:
   pronoun templating, prompt tagging + inclusivity sweep, the
   hand-rolled PDF byte offsets, the drawing coordinate fix, and
   that the removed Tapping feature leaves no remnants.
   ============================================================ */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const html = fs.readFileSync(path.join(ROOT, "www/index.html"), "utf8");
const pkgRaw = fs.readFileSync(path.join(ROOT, "package.json"), "utf8");
const cm = fs.readFileSync(path.join(ROOT, "codemagic.yaml"), "utf8");
const PLUGIN_SWIFT = "native/permission-speech/ios/Sources/PermissionSpeechPlugin/PermissionSpeechPlugin.swift";
const pluginSrc = fs.readFileSync(path.join(ROOT, PLUGIN_SWIFT), "utf8");
/* comment-free view: the doc comments quote the exact APIs they warn against,
   so absence checks must not see them. Strips block comments AND // lines. */
const pluginCode = pluginSrc
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
const pluginPkg = fs.readFileSync(path.join(ROOT, "native/permission-speech/Package.swift"), "utf8");

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log("  ✓ " + name); }
  else { fail++; console.error("  ✗ " + name + (extra ? "  — " + extra : "")); }
}
function section(t){ console.log("\n" + t); }
/* Removal checks must look at CODE, not at the comments that explain the
   removal — those deliberately name what was taken out. */
function stripComments(src){
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/<!--[\s\S]*?-->/g, "");
}

/* --- helper: slice real source verbatim from a start marker up to an
       end anchor (brace-counting is unsafe here: fillTokens contains
       "{" inside string/regex literals). --- */
function sliceTo(src, startMarker, endAnchor) {
  const s = src.indexOf(startMarker);
  if (s < 0) return null;
  const e = src.indexOf(endAnchor, s + startMarker.length);
  if (e < 0) return null;
  return src.slice(s, e).trimEnd();
}

/* ============================================================ */
section("1) Tapping feature fully removed");
ok("no 'tapping' word", !/tapping/i.test(html));
ok("no tab bar", !/permTabbar|__permTab|class="tabbar"/.test(html));
ok("no external feed fetch", !/FEED_URL|wp-json\/tapping/.test(html));
ok("no tapping player", !/tapPlayer|v-tapping/.test(html));
ok("tapping-config.js gone", !fs.existsSync(path.join(ROOT, "www/tapping-config.js")));
ok("tapping-sample.json gone", !fs.existsSync(path.join(ROOT, "www/tapping-sample.json")));

/* ============================================================ */
section("2) Single script block parses");
const scripts = html.match(/<script>/g) || [];
ok("exactly one inline <script>", scripts.length === 1, "found " + scripts.length);
const jsMatch = html.match(/<script>\n([\s\S]*?)\n<\/script>/);
ok("script body extracted", !!jsMatch);
if (jsMatch) {
  const tmp = path.join(ROOT, "test", ".extracted.js");
  fs.writeFileSync(tmp, jsMatch[1]);
  let syntaxOk = true;
  try { execSync(`node --check "${tmp}"`, { stdio: "pipe" }); }
  catch (e) { syntaxOk = false; console.error(String(e.stderr || e)); }
  fs.unlinkSync(tmp);
  ok("inline JS passes node --check", syntaxOk);
}

/* ============================================================ */
section("3) Prompts tagged by depth + inclusive");
const promptsSrc = html.match(/var PROMPTS=\[([\s\S]*?)\n  \];/);
ok("PROMPTS array found", !!promptsSrc);
const entries = [...(promptsSrc ? promptsSrc[1] : "").matchAll(/\{t:"(quick|deep|playful)",\s*q:"((?:[^"\\]|\\.)*)"\}/g)]
  .map(m => ({ t: m[1], q: m[2] }));
ok("parsed many prompts", entries.length >= 80, "got " + entries.length);
const byType = t => entries.filter(e => e.t === t).length;
ok("has Quick prompts", byType("quick") >= 10, byType("quick") + "");
ok("has Deep prompts", byType("deep") >= 40, byType("deep") + "");
ok("has Playful prompts", byType("playful") >= 8, byType("playful") + "");

// Inclusivity sweep: no gendered/heteronormative assumptions in prompt text.
// (Pronoun tokens {they}/{them} are allowed; "he"/"she" only inside tokens elsewhere.)
const banned = /\b(woman|women|girl|girls|good girl|husband|wife|boyfriend|girlfriend)\b/i;
const offenders = entries.filter(e => banned.test(e.q));
ok("no gendered/heteronormative terms in prompts", offenders.length === 0,
   offenders.map(o => o.q).join(" | "));
// prompts that address a partner should stay neutral
ok("uses inclusive 'someone you love' not gendered partner", /someone you love/.test(html));

/* ============================================================ */
section("4) Pronoun templating resolves + defaults to they/them");
const PRON = sliceTo(html, "var PRON_TABLE=", "function currentPronouns(");
const capFn = sliceTo(html, "function cap(", "\n  // Resolve");
const fillFn = sliceTo(html, "function fillTokens(", "\n\n  /* ===");
ok("templating pieces present", PRON && capFn && fillFn);
if (PRON && capFn && fillFn) {
  // Build an isolated harness with an injectable pronoun choice.
  const make = new Function("__which", `
    ${PRON}
    ${capFn}
    function currentPronouns(){ return PRON_TABLE[__which]; }
    ${fillFn}
    return fillTokens;
  `);
  const fillThey = make("they");
  const fillShe  = make("she");
  const fillHe   = make("he");
  const T = "Picture the you of a year from now. What have {they} finally let {themself} have?";
  ok("they/them resolves", fillThey(T) === "Picture the you of a year from now. What have they finally let themself have?", fillThey(T));
  ok("she/her resolves", fillShe(T) === "Picture the you of a year from now. What have she finally let herself have?", fillShe(T));
  ok("he/him resolves", fillHe(T) === "Picture the you of a year from now. What have he finally let himself have?", fillHe(T));
  ok("capitalized token preserved", fillThey("{They} know") === "They know", fillThey("{They} know"));
  ok("no-token string untouched", fillThey("just you") === "just you");
  // PRON_TABLE completeness
  ok("PRON_TABLE has she/he/they", /she:\{/.test(PRON) && /he:\{/.test(PRON) && /they:\{/.test(PRON));
}

/* ============================================================ */
section("5) Drawing coordinate fix present (rect-offset + scale)");
ok("maps through bounding-rect offset", /cx-rect\.left/.test(html) && /cy-rect\.top/.test(html));
ok("scales CSS size -> logical size (x)", /cw\s*\/\s*\(rect\.width/.test(html));
ok("scales CSS size -> logical size (y)", /ch\s*\/\s*\(rect\.height/.test(html));
ok("retina backing store (dpr)", /canvas\.width=Math\.round\(cw\*dpr\)/.test(html));
ok("uses pointer events", /addEventListener\("pointerdown"/.test(html));

/* ============================================================ */
section("6) Hand-rolled PDF builder produces valid byte offsets");
const buildPdfSrc = sliceTo(html, "function buildPdf(", "\n  // Rasterize all notebook");
ok("buildPdf present", !!buildPdfSrc);
if (buildPdfSrc) {
  const buildPdf = new Function("TextEncoder", buildPdfSrc + "\nreturn buildPdf;")(globalThis.TextEncoder);
  // two fake JPEG "pages"
  const pages = [
    { bytes: new Uint8Array([0xFF, 0xD8, 1, 2, 3, 0xFF, 0xD9]), w: 100, h: 140 },
    { bytes: new Uint8Array([0xFF, 0xD8, 9, 8, 7, 6, 0xFF, 0xD9]), w: 100, h: 140 },
  ];
  const pdf = buildPdf(pages);
  const buf = Buffer.from(pdf);
  const txt = buf.toString("latin1");
  ok("starts with %PDF", txt.startsWith("%PDF-1.3"));
  ok("has trailer + EOF", txt.includes("trailer") && txt.trimEnd().endsWith("%%EOF"));
  // parse startxref, then verify each xref offset points at "N 0 obj"
  const sx = txt.match(/startxref\n(\d+)\n%%EOF/);
  ok("startxref present", !!sx);
  if (sx) {
    const xrefStart = parseInt(sx[1], 10);
    ok("startxref points to 'xref'", txt.slice(xrefStart, xrefStart + 4) === "xref", txt.slice(xrefStart, xrefStart + 4));
    const sizeM = txt.match(/\/Size (\d+)/);
    const size = sizeM ? parseInt(sizeM[1], 10) : 0;
    // pull the 'n' entries (skip object 0 free entry)
    const xrefBody = txt.slice(xrefStart);
    const rows = [...xrefBody.matchAll(/(\d{10}) (\d{5}) n /g)].map(m => parseInt(m[1], 10));
    ok("xref has an entry per object", rows.length === size - 1, rows.length + " vs " + (size - 1));
    let allGood = rows.length > 0;
    rows.forEach((off, idx) => {
      const objNum = idx + 1;
      const at = txt.slice(off, off + (objNum + " 0 obj").length);
      if (at !== objNum + " 0 obj") allGood = false;
    });
    ok("every xref offset lands on its 'N 0 obj'", allGood);
  }
}

/* ============================================================ */
section("7) Coordinated features + versioning in place");
ok("dark theme defined", /\[data-theme="dark"\]/.test(html));
ok("theme follows OS by default", /prefers-color-scheme: dark/.test(html));
ok("accent customization", /perm_accent/.test(html) && /var ACCENTS=/.test(html));
ok("profile + pronoun onboarding", /perm_profile/.test(html) && /id="onboard"/.test(html));
ok("gender options include self-describe + prefer not to say", /Self-describe/.test(html) && /Prefer not to say/.test(html));
ok("prompt modes quick/deep/playful selectable", /data-depth="quick"/.test(html) && /data-depth="playful"/.test(html));
ok("low-effort quick chips", /QUICK_CHIPS/.test(html));
ok("notebook multi-page + export", /id="v-notebook"/.test(html) && /buildPdf/.test(html) && /nbExportPdf/.test(html));
ok("brush/eraser/undo/redo tools", /setErasing/.test(html) && /redoOp/.test(html));
ok("website link uses Capacitor Browser.open + window.open fallback",
   /Browser\.open\(\{ url:url \}\)/.test(html) && /window\.open\(url,"_blank"/.test(html));
ok("in-app rating after success moment, not first launch", /requestReview/.test(html) && /n===3/.test(html));
/* exact version is re-asserted in section 20; here just check it moved past 1.2 */
ok("version bumped past the live 1.2", /APP_VERSION = "1\.([3-9]|\d\d)(\.\d+)?"/.test(html) && />v1\.([3-9]|\d\d)/.test(html));
ok("IndexedDB name preserved for existing users", /indexedDB\.open\("awaken_db"/.test(html));
ok("passcode keys preserved", /"awaken_pin"/.test(html) && /"awaken_face"/.test(html));
ok("creator link jonathanscribbles.com present + clickable",
   /jonathanscribbles\.com/.test(html) && /makerLink/.test(html) && /MAKER_URL/.test(html));
ok("Jessica's link kept as the headline link", /SITE_URL="https:\/\/jessicaleighbiles\.com"/.test(html));

/* ============================================================ */
section("8) v1.5.0 — TRANSCRIPTION is back; LIVE DICTATION stays gone");
/* The two halves of the old feature had different fates and this is the fence
   that keeps them apart.
     IN  — file transcription: the finished recording is transcribed on-device.
           It touches no audio hardware and never crashed.
     OUT — live dictation ("Dictate"): AVAudioEngine + installTap raises an
           ObjC exception Swift cannot catch. It crashed the app in 1.3.5. */

/* ---- the half that is IN ---- */
ok("first-party speech plugin declared", /"permission-speech": "file:native\/permission-speech"/.test(pkgRaw));
ok("the SPM-incompatible community plugin is still not used",
   !/@capacitor-community\/speech-recognition/.test(pkgRaw));
ok("plugin accessed through the guarded Capacitor.Plugins lookup",
   /Capacitor\.Plugins\.PermissionSpeech/.test(html));
ok("transcript textarea exists and is editable", /id="vTranscript"/.test(html) && /class="transcript"/.test(html));
ok("transcription runs on the finished file, on BOTH recorder paths",
   (html.match(/runTranscription\(/g) || []).length >= 3 && /transcribeFile/.test(html));
ok("the transcript is persisted on the voice entry",
   /type:"voice"[^}]*transcript:transcript/.test(html));
ok("the transcript is rendered in the entry viewer alongside the audio",
   /e\.transcript/.test(html) && /Transcript</.test(html));
ok("user edits to the transcript are not clobbered", /trUserEdited/.test(html));
ok("a stuck transcription times out rather than hanging", /TRANSCRIBE_TIMEOUT_MS/.test(html));
ok("first-use warm-up retry retained", /WARMUP_REASONS/.test(html) && /LSK_STT_OK/.test(html));
ok("transcripts saved by 1.3.x still travel with a shared voice note",
   /var body=tr \? \("Permission — "/.test(html));

/* ---- the half that is OUT: no Dictate control, no live listener ---- */
ok("the Dictate button is gone", !/id="vDictate"/.test(html));
ok("no Dictate control of any name is in the transcript header",
   /<div class="tr-head">\s*<div class="tr-lbl" id="trLabel">Transcript<\/div>\s*<\/div>/.test(html));
for (const sym of ["srStart", "srStop", "srAttach", "srDetach", "syncDictateBtn",
                   "startLive", "stopLive", "srListening", "srPartial", "srHandles",
                   "partialResults", "listeningState"]) {
  ok(`no live-dictation symbol "${sym}" in the app`, !new RegExp(`\\b${sym}\\b`).test(stripComments(html)), sym);
}
/* Scoped, not blanket: MediaQueryList.addListener is a legitimate legacy
   fallback elsewhere in the app. What must not exist is a listener on the
   SPEECH PLUGIN — those only ever carried live dictation partials, and the
   plugin no longer declares the method to the bridge at all. */
ok("nothing subscribes to the speech plugin",
   !/sr\.addListener|PermissionSpeech[\s\S]{0,80}?addListener/.test(stripComments(html)));
ok("no Web Speech API crept in as a replacement",
   !/webkitSpeechRecognition|window\.SpeechRecognition|new SpeechRecognition/.test(stripComments(html)));
ok("no live-dictation-only failure copy remains",
   !/"mic-busy":|"no-audio-input":|"engine-failed":|"already-listening":|"input-unavailable":/.test(html));

/* ---- the crash APIs are absent from the native plugin, not merely unused ---- */
ok("the plugin has NO audio engine", !/AVAudioEngine/.test(pluginCode));
ok("the plugin never installs a tap (the uncatchable ObjC raise)", !/installTap/.test(pluginCode));
ok("the plugin has no live buffer request", !/SFSpeechAudioBufferRecognitionRequest/.test(pluginCode));
ok("the plugin exposes no live methods", !/func startLive|func stopLive|func teardownLive/.test(pluginCode));
ok("the bridge does not even declare a live method to JS",
   !/CAPPluginMethod\(name: "startLive"|CAPPluginMethod\(name: "stopLive"|CAPPluginMethod\(name: "addListener"/.test(pluginSrc));
ok("the plugin never mutates the shared audio session",
   !/setCategory|setActive/.test(pluginCode));
ok("the plugin never requests the microphone (the recorder owns it)",
   !/requestRecordPermission|AVAudioApplication\.requestRecordPermission/.test(pluginCode));

/* ---- the plugin is still built the way that makes it un-droppable ---- */
ok("our plugin HAS a Package.swift (the thing that was missing in 1.3.0-1.3.2)",
   fs.existsSync(path.join(ROOT, "native/permission-speech/Package.swift")));
ok("it declares an SPM library target", /\.library\(\s*name: "PermissionSpeech"/.test(pluginPkg));
ok("source sits where SPM expects it", /path: "ios\/Sources\/PermissionSpeechPlugin"/.test(pluginPkg));
ok("registered via CAPBridgedPlugin (pure Swift, no ObjC macro)",
   /CAPBridgedPlugin/.test(pluginSrc) && /jsName = "PermissionSpeech"/.test(pluginSrc));
ok("every JS-called method is declared to the bridge",
   ["diagnostics","checkPermissions","requestPermissions","transcribeFile"]
     .every((m) => new RegExp(`CAPPluginMethod\\(name: "${m}"`).test(pluginSrc)));
ok("checkPermissions is an override", /@objc override public func checkPermissions/.test(pluginSrc));
ok("requestPermissions is an override", /@objc override public func requestPermissions/.test(pluginSrc));
ok("file transcription uses SFSpeechURLRecognitionRequest", /SFSpeechURLRecognitionRequest/.test(pluginSrc));
ok("speech authorization is actually requested", /SFSpeechRecognizer\.requestAuthorization/.test(pluginSrc));
ok("a real type-check harness is committed",
   fs.existsSync(path.join(ROOT, "native/permission-speech/typecheck/run.sh")) &&
   fs.existsSync(path.join(ROOT, "native/permission-speech/typecheck/CapacitorStubs.swift")));
ok("the build runs that type-check before xcodebuild",
   /typecheck\/run\.sh/.test(cm) && /does not type-check/.test(cm));

/* ---- the build enforces both halves ---- */
ok("build BLOCKS unless the plugin is in the GENERATED SPM manifest",
   /CapApp-SPM\/Package\.swift/.test(cm) && /PermissionSpeech is NOT in/.test(cm));
ok("build checks the artefact, not node_modules", !/node_modules\/@capacitor-community/.test(cm));
ok("build BLOCKS if live dictation returns to the native plugin",
   /"AVAudioEngine", "installTap", "SFSpeechAudioBufferRecognitionRequest"/.test(cm) &&
   /"startLive", "stopLive", "setCategory", "setActive"/.test(cm) &&
   /BLOCKED: live dictation is back/.test(cm));
ok("build BLOCKS if a Dictate control returns to the web app",
   /'id="vDictate"', "startLive", "stopLive", "partialResults"/.test(cm));
/* A naive grep flags the doc comments that explain WHY these APIs are banned,
   so it would fail every build until someone deleted the explanation. */
ok("the guard reads code, not the comments that name the banned APIs",
   /Grep the CODE, not the prose/.test(cm) &&
   /l\.lstrip\(\)\.startswith\("\/\/"\)/.test(cm));
ok("build BLOCKS if the transcript panel or transcriber goes missing",
   /never calls the transcriber/.test(cm) && /transcript panel is missing/.test(cm));

/* ---- on-device only, as before ---- */
ok("on-device flag forced on the file request",
   /SFSpeechURLRecognitionRequest[\s\S]{0,400}?requiresOnDeviceRecognition = true/.test(pluginSrc));
ok("if on-device is unavailable it REFUSES rather than using the network",
   /supportsOnDeviceRecognition/.test(pluginSrc) && /"reason": "no-on-device"/.test(pluginSrc));
ok("no server-recognition fallback exists",
   !/requiresOnDeviceRecognition = false/.test(pluginCode) && !/server/i.test(pluginCode));
ok("the build refuses a server fallback too",
   /requiresOnDeviceRecognition = true is missing/.test(cm) &&
   /a server-recognition fallback was introduced/.test(cm));
ok("the UI explains that refusal honestly", /won.t send your audio anywhere/.test(html));
ok("no network APIs introduced", !/fetch\(|XMLHttpRequest|WebSocket|sendBeacon/.test(html));

/* ---- failure is never silent ---- */
ok("a visible 'Transcribing…' state exists", /Transcribing on this phone/.test(html));
ok("success states that the audio stayed on device", /The audio never left your device/.test(html));
ok("failures render as 'Transcription unavailable — <reason>'", /Transcription unavailable — /.test(html));
for (const reason of ["permission-denied", "no-on-device", "recognizer-unavailable",
                      "no-speech", "recognition-failed", "timeout", "unsupported"]) {
  ok(`reason "${reason}" has human copy`, new RegExp(`"${reason}":`).test(html));
}
ok("a missing native engine is named, not silent",
   /engine: none/.test(html) && /function renderDiag/.test(html));
ok("the diagnostic line stays hidden while everything is healthy",
   /if\(!bad\)\{ diagHide\(\); return; \}/.test(html));

section("8b) v1.5.0 — RECORDING itself is untouched");
ok("the record button and its handler are intact",
   /id="recBtn"/.test(html) && /\$\("recBtn"\)\.addEventListener\("click", toggleRecord\)/.test(html));
ok("both recorder paths survive (native plugin + MediaRecorder fallback)",
   /capacitor-voice-recorder/.test(pkgRaw) && /vp\.startRecording\(\)/.test(html) &&
   /new MediaRecorder\(/.test(html));
ok("the microphone is still requested by the recorder itself",
   /vp\.requestAudioRecordingPermission\(\)/.test(html) &&
   /getUserMedia\(\{audio:true\}\)/.test(html));
ok("audio is still saved as a Blob on the entry", /audio:recBlob/.test(html) && /duration:recSeconds/.test(html));
ok("playback after recording still appears", /id="playbackWrap"/.test(html) && /\$\("playback"\)\.src/.test(html));
ok("a failed recording explains itself in the recorder's own words",
   /That recording couldn.t be read/.test(html));
/* Ordering is enforced by CONTROL FLOW now, not by where the lines sit: the
   only caller of takeFinished() on this path is mediaRec.onstop, and it stops
   every track before calling it. Assert that shape inside the handler. */
ok("transcription never runs while the recorder holds the microphone",
   /mediaRec\.onstop=function\(\)\{[\s\S]{0,600}?recStream\.getTracks\(\)\.forEach\(function\(t\)\{t\.stop\(\);\}\);[\s\S]{0,200}?takeFinished\(/.test(html));
ok("the Voice|Video switch still works", /id="speakSeg"/.test(html) && /function setSpeakMode/.test(html));
ok("mic denial still leaves the rest of the app usable",
   /You can still write or draw an entry/.test(html));
ok("saving is not blocked by anything that was removed", !/if\(!transcript\)/.test(html));

section("8c) v1.6.0 — the mic PAUSES a take; it never ends or wipes one");
/* The bug: stop-then-start began a brand new recording, silently discarding
   the audio and the transcript. The fix is a real MediaRecorder pause/resume,
   so one take is one continuous session and one valid file. */
ok("there is an explicit take state machine",
   /var recState="idle"/.test(html) && /function recSetState/.test(html));
ok("the mic button dispatches on state and never stops a take",
   /function toggleRecord\(\)\{[\s\S]{0,400}?if\(recState==="recording"\)\{ pauseTake\(\); return; \}/.test(html) &&
   /if\(recState==="paused"\)\{ resumeTake\(\); return; \}/.test(html));
ok("pause is a REAL MediaRecorder pause, not a stop in disguise",
   /mediaRec\.pause\(\)/.test(html) && /mediaRec\.resume\(\)/.test(html));
ok("pause verifies the recorder actually paused before saying so",
   /if\(mediaRec\.state!=="paused"\)\{ toast/.test(html));
ok("a platform that cannot pause keeps RECORDING rather than discarding",
   /Pause isn.t available here/.test(html) && /recording is still going/.test(html));
ok("every chunk of the take lands in the SAME array across pauses",
   /Every chunk of the take lands in the SAME array/.test(html) &&
   !/mediaRec\.onstop[\s\S]{0,300}?chunks=\[\]/.test(html));
ok("only Done stops the recorder", /function finishTake\(\)\{[\s\S]{0,400}?mediaRec\.stop\(\)/.test(html));
ok("Done and Start over exist as their own controls",
   /id="recDone"/.test(html) && /id="recRestart"/.test(html) &&
   /\$\("recDone"\)\.addEventListener\("click", finishTake\)/.test(html) &&
   /\$\("recRestart"\)\.addEventListener\("click", restartTake\)/.test(html));
ok("Start over is the ONLY thing that clears a take",
   /function restartTake\(\)\{[\s\S]{0,300}?chunks=\[\]/.test(html));
ok("the mic is hidden once a take is finished, so it cannot be mistaken for one",
   /btn\.classList\.toggle\("hidden", next==="finished"\)/.test(html));
ok("paused has its own look, distinct from idle",
   /\.rec-btn\.paused\{/.test(html) && /btn\.classList\.toggle\("paused", next==="paused"\)/.test(html));
ok("the paused hint promises nothing is lost", /Paused — nothing is lost/.test(html));
ok("Save is enabled only for a finished take",
   /disableSave\(\$\("vSave"\), next!=="finished" \|\| !recBlob\)/.test(html));
/* Elapsed time is MEASURED. Counting 1s ticks made any segment shorter than a
   tick count as zero, so a take of several short bursts saved duration 0. */
ok("recorded time is measured, not counted in interval ticks",
   /function recElapsedMs\(\)\{ return recMs \+/.test(html) && !/recSeconds\+\+/.test(html));
ok("a paused segment is banked, and the clock stops with it",
   /if\(segStart\)\{ recMs \+= Date\.now\(\)-segStart; segStart=0; \}/.test(html));
ok("a real but sub-second take never saves duration 0",
   /if\(!recSeconds\) recSeconds=Math\.max\(1, Math\.round\(recElapsedMs\(\)\/1000\)\)/.test(html));
ok("the ten-minute cap now measures elapsed recorded time",
   /recElapsedMs\(\)>=REC_MAX_SECONDS\*1000/.test(html));
ok("the native recorder pauses through the plugin when it can",
   /function nativeCanPause/.test(html) && /vp\.pauseRecording\(\)/.test(html) && /vp\.resumeRecording\(\)/.test(html));
ok("leaving the screen mid-take ENDS it rather than abandoning a live recorder",
   /function stopRecord\(\)\{ if\(recState==="recording"\|\|recState==="paused"\) finishTake\(\); \}/.test(html));
/* The whole point: pausing the RECORDER has nothing to do with the removed
   live-dictation crash path, and must not smuggle it back. */
ok("pause/resume introduced no audio-engine or live-recognition API",
   !/AVAudioEngine|installTap|startLive|webkitSpeechRecognition/.test(stripComments(html)));
ok("transcription still runs exactly once, on the finished take",
   (html.match(/runTranscription\(/g) || []).length === 3 &&
   /function takeFinished[\s\S]{0,900}?runTranscription\(/.test(html));

section("8d) v1.7.0 — zero network: the typefaces are embedded");
/* The app used to fetch three families from a font CDN. That was the ONE thing
   it ever requested, and it forced the privacy policy to hedge. The policy now
   says outright that the app makes no network connections, so these assertions
   are what stops that from becoming a 5.1.1(i) misstatement. */
const htmlCode = stripComments(html);
ok("no font CDN host appears anywhere in the app", !/googleapis|gstatic/.test(html));
ok("nothing is loaded over http(s) — no link, script, media, url() or @import",
   !/<link\b[^>]*href=["']https?:/i.test(htmlCode) &&
   !/<script\b[^>]*src=["']https?:/i.test(htmlCode) &&
   !/<(?:img|video|audio|source|iframe)\b[^>]*src=["']https?:/i.test(htmlCode) &&
   !/url\(\s*["']?https?:/i.test(htmlCode) &&
   !/@import\s+(?:url\()?["']https?:/i.test(htmlCode));
ok("the typefaces are embedded as data URIs",
   /@font-face/.test(html) && /data:font\/woff2;base64,/.test(html));
ok("all three families are present",
   ["Caveat","Oswald","Poppins"].every((f) => new RegExp(`font-family:'${f}'`).test(html)));
/* Caveat and Oswald are variable fonts: Google answers four discrete weights
   with four rules pointing at ONE file. Embedding it four times would quadruple
   it for no visual difference, so each is declared with a weight RANGE. */
ok("the variable faces are embedded once, with a weight range",
   /font-family:'Oswald';font-style:normal;font-weight:400 700/.test(html) &&
   /font-family:'Caveat';font-style:normal;font-weight:600 700/.test(html));
ok("only one copy of each variable file is embedded",
   (html.match(/font-family:'Oswald'/g) || []).length === 2 &&
   (html.match(/font-family:'Caveat'/g) || []).length === 1);
/* Poppins carries every word the user writes, so it must keep latin-ext or
   accented characters silently fall back to a system font. */
ok("Poppins keeps latin-ext, for accented characters in entries",
   (html.match(/font-family:'Poppins'/g) || []).length === 8);
ok("the regenerator is committed, so the embed is reproducible",
   fs.existsSync(path.join(ROOT, "scripts/build-embedded-fonts.py")));
ok("the licence of the embedded fonts is stated",
   /SIL Open Font License/.test(html) && /openfontlicense\.org/.test(html));
ok("a baseline of how the fonts RENDER is committed",
   fs.existsSync(path.join(ROOT, "test/font-baseline.json")));
ok("the no-network check is runnable and wired up",
   fs.existsSync(path.join(ROOT, "scripts/verify-no-network.mjs")) &&
   /verify:no-network/.test(pkgRaw));
ok("the build BLOCKS anything network-loaded creeping back",
   /BLOCKED: the app would fetch something over the network/.test(cm) &&
   /BLOCKED: the embedded typefaces are gone/.test(cm));
/* The old claim was hedged because it had to be. It no longer is. */
ok("the app still has zero network APIs", !/fetch\(|XMLHttpRequest|WebSocket|sendBeacon/.test(html));

section("9) v1.3 — Speak: video option");
ok("video pane + capture input present", /id="speakVideoPane"/.test(html) && /id="vidInput"/.test(html));
ok('video input uses a plain accept="video/*"', /accept="video\/\*"/.test(html));
/* capture="" forces the camera as the ONLY source, so on a device with no
   camera (or one blocked by Screen Time / MDM) iOS has no fallback and the
   picker dies. Check the <input> tags themselves — the word also appears in
   the comment that explains why we don't use it. */
ok('NO capture attribute on any file input (forces camera-only, dies with no camera)',
   !(html.match(/<input\b[^>]*>/g) || []).some((tag) => /\bcapture\s*=/.test(tag)));
ok("a real <video> element lives in the DOM for iOS capture/playback",
   /<video id="vidPlayback"/.test(html) && /playsinline/.test(html));
ok("video entries are saved, viewed, and exported",
   /type:"video"/.test(html) && /e\.type==="video"/.test(html));
ok("oversized videos are refused with a message, not a crash", /MAX_VIDEO_BYTES/.test(html));
ok("cancelling the picker is a no-op", /if\(!f\)\{ return; \}/.test(html));

section("11) v1.3 — Info.plist usage strings for every new capability");
for (const key of [
  "NSMicrophoneUsageDescription",
  "NSCameraUsageDescription",
  "NSPhotoLibraryUsageDescription",
  "NSFaceIDUsageDescription",
]) {
  ok(`${key} set in codemagic.yaml`, new RegExp(key).test(cm));
}
ok("usage strings are printed back so the build log proves they landed",
   /Print :\$K/.test(cm));
ok("build FAILS if a usage string is missing", /BLOCKED: a required usage string is missing/.test(cm));
ok("usage strings name the app and the reason (not 'we need access')",
   /Permission uses the camera only so you can record/.test(cm));
/* 1.5.0: transcription is back, so the permission it needs must be declared.
   iOS hard-CRASHES (SIGABRT) the instant an app touches SFSpeechRecognizer
   with no matching usage string — a missing key here is a shipped crash. */
ok("the speech usage string is set again", /setkey NSSpeechRecognitionUsageDescription/.test(cm));
ok("it is in the required-keys readback loop, so a miss FAILS the build",
   /for K in NSMicrophoneUsageDescription NSSpeechRecognitionUsageDescription/.test(cm));
ok("the string says transcription is on-device and nothing is uploaded",
   /on-device speech recognition/.test(cm) && /never uploaded/.test(cm));
ok("the build blocks a returning DICTATE control",
   /'id="vDictate"', "startLive", "stopLive", "partialResults"/.test(cm) &&
   /BLOCKED: live dictation is back/.test(cm));
ok("the build still proves the recorder survived", /the record button is gone/.test(cm));

section("12) v1.5.0 — the privacy promise is still literal");
ok("the only recogniser is on-device, and refuses rather than uploading",
   /requiresOnDeviceRecognition = true/.test(pluginSrc) &&
   /"reason": "no-on-device"/.test(pluginSrc) &&
   !/requiresOnDeviceRecognition = false/.test(pluginCode));
ok("recordings still cannot be written to Photos",
   !/NSPhotoLibraryAddUsageDescription *[:=]/.test(cm));
ok("no network calls anywhere in the app",
   !/fetch\(["'`]https?:/.test(html) && !/XMLHttpRequest\(\)[\s\S]{0,80}https?:/.test(html));

section("13) v1.3 — Notebook canvas sized to the screen, exports above the fold");
ok("canvas height is measured, not a fixed ratio", /function nbHeightFor/.test(html) && /function nbSpace/.test(html));
ok("measurement subtracts the export row", /nbExportRow/.test(html));
ok("export row has the id the measurement needs", /id="nbExportRow"/.test(html));
ok("BOTH export controls kept", /id="nbExportPage"/.test(html) && /id="nbExportPdf"/.test(html));
ok("page scroll is locked only while the notebook fits", /nb-open/.test(html) && /nbApplyScrollLock/.test(html));
ok("scroll lock is released when leaving the notebook",
   /id!=="notebook"\) document\.body\.classList\.remove\("nb-open"\)/.test(html));
ok("canvas refits on resize AND orientation change", /orientationchange/.test(html) && /nbFit/.test(html));
ok("stored pages keep their aspect ratio when the canvas shape changes",
   /Math\.min\(cw\/iw, ch\/ih\)/.test(html));
ok("a minimum canvas height is enforced", /NB_MIN_H/.test(html));

/* ============================================================ */
section("14) v1.3 — iPad / large screen (Guideline 4 'designed for iPad')");
/* The audit greps for a min-width between 620 and 899 — below that it is a
   phone breakpoint, above it would miss iPad mini portrait (744pt). */
const bigMq = html.match(/@media *\( *min-width: *(\d+)px *\)/g) || [];
ok("a large-screen @media block exists", bigMq.length > 0);
ok("its breakpoint is in the iPad range the gate requires (620–899)",
   bigMq.some((m) => { const n = +m.match(/(\d+)px/)[1]; return n >= 620 && n <= 899; }),
   bigMq.join(" "));
ok("body widens past the 540px phone column from 600pt (Duo open, iPad)",
   /@media \(min-width: 600px\)\{\s*body\{max-width:1\d\d\dpx/.test(html));
ok("home becomes a two-column grid on iPad", /#v-home\.active\{display:grid/.test(html));
ok("grid rows are assigned explicitly (auto-flow can't reshuffle)",
   /#v-home \.greet\s*\{grid-column:1 \/ -1; grid-row:1;\}/.test(html) &&
   /#v-home #homeList\{grid-column:2/.test(html));
/* 1.12.0 reversed this on purpose: Jonathan asked for the screens to fill the
   iPad, so the editors use the whole width (the body's own cap still holds). */
ok("editors use the whole width on a tablet (1.12.0), no 820pt reading measure",
   /#v-text, #v-voice, #v-entry\{max-width:none;\}/.test(html) && !/#v-text, #v-voice, #v-entry\{max-width:8\d\dpx/.test(html));
ok("Draw is NOT width-capped on a big screen (more width = more paper)",
   !/#v-draw\{max-width/.test(html) && !/#v-draw, [^{]*\{max-width/.test(html));
ok("notebook is NOT width-capped on iPad (more width = more paper)",
   !/#v-notebook\{max-width/.test(html));
ok("settings sheet is centred at panel width, transform untouched",
   /\.sheet\{max-width:6\d\dpx; margin-left:auto/.test(html));
ok("onboarding logo is excluded from the column constraint",
   /#onboard > \*:not\(\.ob-logo\)/.test(html));
ok("home preview count adapts to screen size", /function homePreviewCount/.test(html) && /matches \? 6 : 3/.test(html));
ok("crossing the breakpoint re-renders the preview (Split View / Slide Over)",
   /addEventListener\("change", onBreakpoint\)/.test(html));
ok("no feature is hidden by screen size — layout only",
   !/@media[^{]*min-width[^{]*\{[\s\S]{0,3000}?(display:none *!important|visibility:hidden)/.test(
      html.slice(html.indexOf("iPAD / LARGE SCREEN"))));

section("15) v1.3 — App Store assets");
const iconPath = path.join(ROOT, "appicon-1024.png");
ok("appicon-1024.png exists at repo root", fs.existsSync(iconPath));
if (fs.existsSync(iconPath)) {
  const buf = fs.readFileSync(iconPath);
  const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20), colorType = buf[25];
  ok("app icon is exactly 1024x1024", w === 1024 && h === 1024, `${w}x${h}`);
  /* PNG colour types 4 and 6 carry an alpha channel; Apple rejects an app
     icon with transparency. */
  ok("app icon has NO alpha channel (Apple rejects it)", colorType !== 4 && colorType !== 6,
     `colorType=${colorType}`);
}
ok("build regenerates the icon from appicon-1024.png", /cp appicon-1024\.png assets\/icon\.png/.test(cm));
ok("build references AppIcon.appiconset", /AppIcon\.appiconset/.test(cm));
ok("build FAILS rather than shipping the Capacitor placeholder",
   /the Capacitor placeholder would ship/.test(cm) && /that is a placeholder, not the real artwork/.test(cm));

/* Screenshots must exist at the EXACT pixel sizes ASC expects — a wrong size
   is a hard upload rejection, and a stale one is the 2.3.3 that hit 1.2. */
const SLOTS = { iphone69: [1290, 2796], iphone65: [1242, 2688], ipad13: [2048, 2732] };
for (const [slot, [ew, eh]] of Object.entries(SLOTS)) {
  const dir = path.join(ROOT, "screenshots", slot);
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".png")) : [];
  ok(`${slot}: screenshots rendered`, files.length > 0, `${files.length} file(s)`);
  const bad = files.filter((f) => {
    const b = fs.readFileSync(path.join(dir, f));
    return b.readUInt32BE(16) !== ew || b.readUInt32BE(20) !== eh;
  });
  ok(`${slot}: every shot is exactly ${ew}x${eh}`, files.length > 0 && bad.length === 0, bad.join(", "));
}
ok("iPad 13\" screenshots present (hard upload block without them)",
   fs.existsSync(path.join(ROOT, "screenshots/ipad13")) &&
   fs.readdirSync(path.join(ROOT, "screenshots/ipad13")).some((f) => f.endsWith(".png")));
ok("screenshot renderer is committed so shots can be re-rendered per build",
   fs.existsSync(path.join(ROOT, "scripts/render-screenshots.mjs")));

/* ============================================================ */
section("16) v1.3.1 — header Notebook shortcut removed");
ok("no #btnNotebook element", !/id="btnNotebook"/.test(html));
ok("no listener bound to it either", !/\$\("btnNotebook"\)/.test(html));
ok("header keeps only Settings + Lock",
   /id="btnSettings"/.test(html) && /id="btnLock"/.test(html));
ok("Notebook still reachable from the home card",
   /id="cardNotebook"/.test(html) && /\$\("cardNotebook"\)\.addEventListener\("click", openNotebook\)/.test(html));

section("17) v1.3.1 — 'Speak' renamed to 'Record'");
ok('home mode card reads "Record"', /<div class="nm">Record<\/div>/.test(html));
ok("its subtitle covers both media", /<div class="dsc">voice or video<\/div>/.test(html));
ok('editor title reads "Record"', /<div class="ttl serif">Record<\/div>/.test(html));
ok("empty state says Write, Record, or Draw", /then Write, Record, or Draw\./.test(html));
ok("no user-visible 'Speak' label left",
   !/<div class="nm">Speak<\/div>/.test(html) &&
   !/<div class="ttl serif">Speak<\/div>/.test(html) &&
   !/Write, Speak, or Draw/.test(html));
/* "Speak it gently to this page" is a journal prompt, not a label — it stays. */
ok("the journal prompt that uses the word 'Speak' is untouched",
   /Speak it gently to this page/.test(html));

section("18) v1.3.1 — recordings stay INSIDE the app");
ok("no camera / photo-library plugin is even installed",
   !/@capacitor\/camera|capacitor-plugin-camera|photo-library|@capacitor-community\/media/.test(pkgRaw));
ok("no Photos-write API anywhere in the app",
   !/savePhoto|saveToGallery|CameraRoll|writePhoto|UISaveVideo|PhotoLibraryAdd/.test(html));
/* Without NSPhotoLibraryAddUsageDescription iOS will not let the app add
   anything to Photos at all — the guarantee is enforced by the OS. */
ok("NSPhotoLibraryAddUsageDescription is NOT set", !/NSPhotoLibraryAddUsageDescription *[:=]/.test(cm));
ok("the build FAILS if that key ever appears",
   /Print :NSPhotoLibraryAddUsageDescription/.test(cm) &&
   /must never be able to write to the photo library/.test(cm));
ok("audio + video entries are stored as Blobs in IndexedDB",
   /audio:recBlob/.test(html) && /video:vidBlob/.test(html) && /indexedDB\.open\("awaken_db"/.test(html));
ok("the only filesystem write is the app's own CACHE, for an explicit share",
   (html.match(/writeFile\(/g) || []).length === 1 && /directory:"CACHE"/.test(html));
ok("that staging copy is deleted after sharing", /function cleanupCache/.test(html) && /deleteFile\(/.test(html));
ok("nothing shares automatically — every export sits behind a click",
   !/setTimeout[^)]*shareFile|setInterval[^)]*shareFile/.test(html));
ok("camera usage string states videos never reach Photos",
   /never added to your Photos library/.test(cm));

section("19) v1.3.1 — Draw: actions above the fold, scrolling leaves no ink");
ok("Discard + Save live in a bar ABOVE the canvas",
   html.indexOf('id="drawActions"') < html.indexOf('id="drawWrap"'));
ok("both actions are in that bar", /id="drawActions"[\s\S]{0,400}?data-discard="1"[\s\S]{0,400}?id="dSave"/.test(html));
ok("the bar also holds the draw controls", /id="drawBar"[\s\S]{0,200}?id="drawTools"/.test(html));
ok("draw canvas is measured to fit the screen", /function drawHeightFor/.test(html) && /canvasSpace\("drawWrap", \[\]\)/.test(html));
ok("fit + scroll-lock helpers exist", /function drawFit/.test(html) && /function drawApplyScrollLock/.test(html));
ok("scroll is locked while Draw fits", /body\.nb-open, body\.draw-open\{overflow:hidden/.test(html));
ok("draw-open is cleared when leaving Draw", /if\(id!=="draw"\) document\.body\.classList\.remove\("draw-open"\)/.test(html));
ok("measurement helper is shared with the Notebook",
   /function canvasSpace/.test(html) && /function nbSpace\(\)\{ return canvasSpace\("nbWrap"/.test(html));
/* the two guards that keep a scroll from painting */
ok("a stroke is discarded if the page scrolls under it", /function abortStroke/.test(html) && /Math\.abs\(scrollPos\(\)-startScroll\)>2/.test(html));
ok("pointercancel ABORTS rather than finishing the stroke",
   /addEventListener\("pointercancel",abortStroke\)/.test(html));
ok("touchcancel does the same on the non-pointer path",
   /addEventListener\("touchcancel",abortStroke\)/.test(html));
ok("a scroll starting outside the canvas also kills an in-flight stroke",
   /addEventListener\("scroll", function\(\)\{\s*if\(drawing/.test(html));

section("20) v1.3.1 — kept intact (explicitly requested)");
ok("passcode lock on open still gates the app", /if\(hasPin\(\)\)\{ showLock\("enter"/.test(html) && /showLock\("set"/.test(html));
ok("passcode + Face ID storage keys unchanged", /"awaken_pin"/.test(html) && /"awaken_face"/.test(html));
ok("Settings still has passcode, website, theme + accent, erase",
   /id="setPin"/.test(html) && /id="setSite"/.test(html) &&
   /id="themeSeg"/.test(html) && /id="accentRow"/.test(html) && /id="setErase"/.test(html));
ok("writing section intact", /id="v-text"/.test(html) && /id="tSave"/.test(html) && /id="tChips"/.test(html));
ok("Jessica's headline link + jonathanscribbles footer both present",
   /SITE_URL="https:\/\/jessicaleighbiles\.com"/.test(html) && /MAKER_URL="https:\/\/jonathanscribbles\.com"/.test(html));
ok("notebook PNG + PDF exports still there", /id="nbExportPage"/.test(html) && /id="nbExportPdf"/.test(html));
ok("zero network APIs still hold",
   !/fetch\(|XMLHttpRequest|WebSocket|sendBeacon/.test(html));
/* exact version re-asserted in section 25 */
ok("version moved past 1.6.x", /APP_VERSION = "1\.([7-9]|\d\d)\.\d+"/.test(html));

/* ============================================================ */
section("25) v1.7.1 — the permissionjournal:// URL scheme, nothing else changed");
/* exact version re-asserted in section 32 */
ok("version moved past 1.7.0", /APP_VERSION = "1\.(7\.[1-9]|[8-9]\.\d+|\d\d\.\d+)"/.test(html));
/* Slow Burn's Journal button opens Permission by this exact scheme
   (SlowBurn-iOS www/index.html PERMISSION_URL). Renaming it breaks that
   button silently, so the scheme is asserted AND read back in the build. */
ok("URL scheme permissionjournal is registered and read back",
   /CFBundleURLSchemes:0 string permissionjournal"/.test(cm) && /\[ "\$GOT_SCHEME" = "permissionjournal" \]/.test(cm));
/* The build-number scheme must stay monotonic and 12-digit: computing it from
   "latest visible in TestFlight + 1" deadlocks silently, every build green and
   nothing ever landing. */
ok("build number is a 12-digit UTC stamp, read back and asserted",
   /date -u \+%Y%m%d%H%M/.test(cm) && /is not a 12-digit stamp/.test(cm));
ok("build number is never derived from the latest visible build",
   !/get-latest-testflight-build-number/.test(cm));
ok("this lane still publishes to TestFlight ONLY",
   /submit_to_testflight: true/.test(cm) && !/^\s*submit_to_app_store: true/m.test(cm));
ok("header still has no Notebook icon", !/id="btnNotebook"/.test(html));
ok('Record label intact', /<div class="nm">Record<\/div>/.test(html) && /<div class="ttl serif">Record<\/div>/.test(html));
ok("voice entries saved with audio, duration AND transcript",
   /type:"voice"[\s\S]{0,200}?audio:recBlob/.test(html) && /transcript:transcript/.test(html));
ok("video entries intact", /type:"video"/.test(html) && /id="vidInput"/.test(html));
ok("Draw actions still above the canvas", html.indexOf('id="drawActions"') < html.indexOf('id="drawWrap"'));
ok("scroll-does-not-draw guards intact", /function abortStroke/.test(html) && /addEventListener\("pointercancel",abortStroke\)/.test(html));
ok("passcode lock + Settings + writing intact",
   /showLock\("enter"/.test(html) && /id="setPin"/.test(html) && /id="v-text"/.test(html));
ok("both links intact",
   /SITE_URL="https:\/\/jessicaleighbiles\.com"/.test(html) && /MAKER_URL="https:\/\/jonathanscribbles\.com"/.test(html));
ok("recordings still cannot reach Photos", !/NSPhotoLibraryAddUsageDescription *[:=]/.test(cm));

section("31) v1.4.0 — home options are one balanced 2x2 grid");
/* Notebook used to be a full-width .bigcard BELOW a 3-across row, which read
   as a different class of thing and left the row unbalanced. */
ok("the mode grid is two columns, not three", /\.modes\{display:grid; grid-template-columns:1fr 1fr;/.test(html));
ok("all four options are .mode tiles in ONE .modes container",
   /<div class="modes">[\s\S]*?class="mode write"[\s\S]*?class="mode speak"[\s\S]*?class="mode draw"[\s\S]*?class="mode notebook"[\s\S]*?<\/div>\s*<\/div>/.test(html));
ok("each tile has the same icon/name/description shape",
   (html.match(/<div class="mode [a-z]+"[^>]*>\s*<div class="ic">[\s\S]*?<div class="nm">[\s\S]*?<div class="dsc">/g) || []).length === 4);
ok("the stray full-width Notebook card is gone",
   !/class="bigcard"/.test(html) && !/\.bigcard\{/.test(html));
ok("Notebook keeps its own accent, matching the old card's icon",
   /\.mode\.notebook \.ic\{background:linear-gradient\(155deg,var\(--secondary\)/.test(html));
ok("Notebook still opens from its tile, and only from there",
   /id="cardNotebook"/.test(html) &&
   /\$\("cardNotebook"\)\.addEventListener\("click", openNotebook\)/.test(html) &&
   !/id="btnNotebook"/.test(html));
/* The .mode delegation used to end in a bare `else startDrawView()`. With a
   fourth .mode tile that would have opened Draw UNDERNEATH the Notebook. */
ok("the mode delegation is explicit, never a fall-through to Draw",
   /if\(mode==="text"\) startText\(\); else if\(mode==="voice"\) startVoice\(\); else if\(mode==="draw"\) startDrawView\(\);/.test(html));
ok("the Notebook tile carries NO data-mode, so the delegation ignores it",
   !/class="mode notebook"[^>]*data-mode/.test(html));
ok("iPad two-column layout no longer positions a .bigcard row",
   !/#v-home \.bigcard/.test(html));
ok("the tiles still occupy the iPad's left column", /#v-home \.modes\s*\{grid-column:1/.test(html));

section("32) v1.8.0 — made for iPad and the iPhone Duo");
ok("version is 1.13.0 everywhere it must agree",
   /APP_VERSION = "1\.13\.0"/.test(html) && />v1\.13\.0</.test(html) &&
   /CFBundleShortVersionString 1\.13\.0/.test(cm) && /expected 1\.13\.0/.test(cm) &&
   /"version": "1\.13\.0"/.test(pkgRaw));
ok("build sets TARGETED_DEVICE_FAMILY \"1,2\" and reads it back",
   /TARGETED_DEVICE_FAMILY = "1,2";/.test(cm) && /is not \\"1,2\\" everywhere/.test(cm));
ok("build sets UIDeviceFamily [1,2] and asserts it",
   /UIDeviceFamily:0 integer 1/.test(cm) && /UIDeviceFamily:1 integer 2/.test(cm) && /"\$GOT_FAM" = "Array\{12\}"/.test(cm));
ok("all four iPad orientations are set and each one is asserted (ITMS-90474)",
   ["Portrait", "PortraitUpsideDown", "LandscapeLeft", "LandscapeRight"].every((o) =>
     new RegExp("UISupportedInterfaceOrientations~ipad:\\d string UIInterfaceOrientation" + o + '"').test(cm)) &&
   /iPad orientation \$O missing/.test(cm));
ok("iPhone is never forced on its own (no iPhone-only device family)",
   !/TARGETED_DEVICE_FAMILY = "?1"?;/.test(cm) && !/UIDeviceFamily:0 integer 1"[^\n]*\n[^\n]*Print :UIDeviceFamily/.test(cm));
ok("big-screen layout is width/orientation based, never device-sniffed",
   /@media \(min-width: 600px\)/.test(html) &&
   /@media \(min-width: 760px\) and \(orientation: landscape\)/.test(html) &&
   !/navigator\.(userAgent|platform)|isIPad|isTablet/i.test(stripComments(html)));
ok("portrait big screen: the four ways to answer go one row of four",
   /#v-home \.modes\{grid-template-columns:repeat\(4,1fr\)/.test(html));
ok("landscape: Write / Record / Entry put the prompt beside the page",
   /#v-text\.active, #v-voice\.active, #v-entry\.active\{display:grid/.test(html));
ok("landscape: Draw + Notebook tools move to a side column",
   /#v-draw\.active, #v-notebook\.active\{display:grid; grid-template-columns:minmax\(0,1fr\) \d+px/.test(html));
ok("canvas sizing only reserves room for controls actually BELOW the paper",
   /if\(el\.getBoundingClientRect\(\)\.top < wr\.bottom - 1\) return;/.test(html));
ok("home preview breakpoint matches the CSS (600pt)", /var BIG_SCREEN="\(min-width: 600px\)"/.test(html));
ok("a browser layout check covers phone, Duo and iPad sizes",
   fs.existsSync(path.join(ROOT, "scripts/check-layout.mjs")) && /"verify:layout"/.test(pkgRaw) &&
   ["390, 844", "466, 678", "669, 951", "951, 669", "820, 1180", "1180, 820", "1024, 1366", "1366, 1024"].every((z) =>
     fs.readFileSync(path.join(ROOT, "scripts/check-layout.mjs"), "utf8").includes("[" + z + "]")));

section("29) v1.3.6 — dark-mode safe-area background");
const capCfg = fs.readFileSync(path.join(ROOT, "capacitor.config.json"), "utf8");
/* ios.contentInset "always" insets the WKWebView viewport away from the safe
   area, so even `position:fixed; inset:0` could not paint the home-indicator
   strip — what showed there was the native background, hardcoded to the LIGHT
   theme colour, i.e. a white bar in dark mode. */
ok('contentInset is "never" so the web layer paints edge to edge', /"contentInset"\s*:\s*"never"/.test(capCfg));
ok('contentInset "always" is gone', !/"contentInset"\s*:\s*"always"/.test(capCfg));
ok("viewport-fit=cover is set", /viewport-fit=cover/.test(html));
ok("html itself carries the themed background (not just body)",
   /\n  html\{[\s\S]{0,400}?linear-gradient\(180deg,var\(--bg\) 0%, var\(--bg2\) 100%\)/.test(html));
ok("html has a solid fallback colour for overscroll", /background-color:var\(--bg2\);/.test(html));
ok("html background is viewport-anchored so it lines up with body's",
   /\n  html\{[\s\S]{0,400}?background-attachment:fixed;/.test(html));
ok("no hardcoded white on the root", !/\n  html\{[\s\S]{0,400}?(#fff|#ffffff|white)/i.test(html));
ok("color-scheme follows the chosen theme",
   /:root\[data-theme="light"\]\{color-scheme:light;\}/.test(html) &&
   /:root\[data-theme="dark"\]\{color-scheme:dark;\}/.test(html));
ok("theme-color meta still tracks the theme", /tc\.setAttribute\("content", dark\?"#160512":"#FCE9F0"\)/.test(html));
ok("full-screen overlays stay themed", /#lock\{position:fixed; inset:0/.test(html) && /#onboard\{position:fixed; inset:0/.test(html));


section("33) v1.9.0 — Morning practice, the app's own audio player, one header per screen");
const code19 = stripComments(html);
ok("Home has exactly one Morning card, and it is a real <button>",
   (html.match(/id="cardMorning"/g) || []).length === 1 && /<button class="morningcard" id="cardMorning" type="button">/.test(html));
ok("the card moves with the time of day instead of being duplicated",
   /function placeMorningCard\(\)[\s\S]{0,360}?insertBefore\(c, top \? \$\("depths"\) : home\.querySelector\("\.sechead"\)\)/.test(html) &&
   /updateProfileSub\(\); placeMorningCard\(\);/.test(html));
ok("landscape Home places Morning explicitly, above the journal column",
   /#v-home #cardMorning\{grid-column:2; grid-row:2;/.test(html) && /#v-home \.depths\{grid-column:1; align-self:center;\}/.test(html));
ok("there are six practices, in order", (() => {
  const ids = [...html.matchAll(/\{id:"(silence|affirm|picture|move|read|write)", nm:"/g)].map((m) => m[1]);
  return ids.join(",") === "silence,affirm,picture,move,read,write"; })());
ok("only the last practice of each routine is untimed", (html.match(/timed:false/g) || []).length === 2 && /id:"write", nm:"Write", timed:false/.test(html) && /id:"tomorrow", nm:"Tomorrow", timed:false/.test(html));
ok("a running practice is an end time, not a counter",
   /r\.endsAt=Date\.now\(\)\+r\.total/.test(html) && /Math\.max\(0, r\.endsAt-Date\.now\(\)\)/.test(html));
ok("pause keeps what is left and resume re-derives the end time",
   /r\.left=Math\.max\(0, r\.endsAt-Date\.now\(\)\); r\.paused=true/.test(html) && /r\.endsAt=Date\.now\(\)\+r\.left; r\.paused=false/.test(html));
ok("leaving Morning by any route stops the timer, the wake lock and the chime",
   /if\(id!=="morning"\) mStop\(\);/.test(html) && /function mStop\(\)\{ mStopTick\(\); mWake\(false\); mAudioOff\(\); mRun=null; \}/.test(html));
ok("the chime is off unless asked for, and is armed inside the Begin tap",
   /function mChimeOn\(\)\{ return lsGet\(mK\("chime"\),"0"\)==="1"; \}/.test(html) &&
   /if\(mChimeOn\(\)\)\{ mAudioOn\(\); mAudioPrime\(\); \}/.test(html));
ok("the chime is a media element, not Web Audio (an iPad's mute setting silences Web Audio)",
   /mChimeEl=new Audio\(\)/.test(code19) && /new Blob\(\[buf\], \{type:"audio\/wav"\}\)/.test(code19) &&
   !/createOscillator|AudioContext\(\)|new AC\(\)/.test(code19.slice(code19.indexOf("var mChimeEl"), code19.indexOf("function mStopTick"))));
ok("turning the chime on plays it once, so you hear what you chose",
   /if\(mChimeOn\(\)\)\{ mAudioOn\(\); mChime\(\); \}/.test(html));
ok("there is still no streak and no score",
   !/streak/i.test(code19.replace(/no streak/gi, "")) && !/Notification\.requestPermission|new Notification\(/.test(code19));
ok("Morning fetches nothing", !/fetch\(|XMLHttpRequest|sendBeacon|WebSocket\(/.test(html.slice(html.indexOf("MORNING (1.9.0)\n     Six quiet"), html.indexOf("SETTINGS SHEET"))));
ok("the source is credited on the screen, with a plain non-affiliation line",
   /inspired by the S\.A\.V\.E\.R\.S\. routine in Hal Elrod&rsquo;s book <em>The Miracle Morning<\/em>/.test(html) &&
   /not affiliated with or endorsed by Hal Elrod or Miracle Morning/.test(html) && /id="mCreditLink"/.test(html));
ok("the feature is named Morning: the mark appears once, in the credit, nowhere in the UI",
   (html.replace(/<!--[\s\S]*?-->/g, "").replace(/\/\*[\s\S]*?\*\//g, "").match(/S\.A\.V\.E\.R\.S|SAVERS/g) || []).length === 1);
ok("affirmations are the user's words: kept on the phone, erased with everything else",
   /lsSet\(LSK_AFFIRM, \$\("mAffirm"\)\.value\)/.test(html) &&
   /\["perm_morning_last","perm_evening_last","perm_morning_remind","perm_evening_remind", LSK_AFFIRM, LSK_KNOW, LSK_TOMORROW\]\s*\.forEach\(function\(k\)\{ localStorage\.removeItem\(k\); \}\)/.test(html));
ok("Write happens inside Morning: a page to type on and a pad to write on by hand",
   /<textarea id="mWrite"/.test(html) && /<canvas id="mPadCanvas" class="pad">/.test(html) &&
   /mPad=createPad\(\$\("mPadCanvas"\)/.test(html) && !/mStop\(\); startText\(\)/.test(html));
ok("finishing keeps the morning by itself: no Keep-a-note choice left",
   !/id="mDoneKeep"/.test(html) && !/function mKeepNote/.test(html) && /id="mDoneClose" type="button">Go have your day</.test(html));
ok("what was typed and what was drawn are ordinary entries under today's invitation",
   /saves\.push\(\{ type:"text", prompt:currentPrompt, promptTemplate:currentTemplate, text:typed, morning:line \}\)/.test(html) &&
   /saves\.push\(\{ type:"draw", prompt:currentPrompt, promptTemplate:currentTemplate, image:inked, morning:line \}\)/.test(html));
ok("with nothing written, one short entry still records the morning",
   /if\(!saves\.length && names\.length\)\{/.test(html) && /prompt:"Morning practice", text: line/.test(html));
ok("the finish screen only says Kept after the save really happened",
   /\.then\(function\(\)\{ if\(saves\.length\)\{ afterSaveSuccess\(\); \$\("mDoneKept"\)\.textContent="Kept in your journal\."; \} \}\)/.test(html));
ok("a first-time Affirm has somewhere to start, and more one tap away",
   /if\(lsGet\(LSK_AFFIRM,null\)===null\) lsSet\(LSK_AFFIRM, M_AFFIRM_START\.join\("\\n"\)\);/.test(html) && /id="mAffirmChips"/.test(html) &&
   (html.match(/var M_AFFIRM_MORE=\[([^\]]*)\]/) || ["", ""])[1].split('","').length >= 6);
ok("the footer and Settings use the names they go by: Glitoris and Honeywood",
   />A gift from Glitoris &#8599;<\/a>/.test(html) && />Honeywood &#8599;<\/a>/.test(html) &&
   /<div class="a">Visit Glitoris<\/div>/.test(html) && /<div class="b">Honeywood<\/div>/.test(html) &&
   !/A gift from Jessica|Visit Jessica/.test(html));
ok("Settings has a Done button, and a change made from Settings returns to Settings",
   /id="sheetDone" type="button">Done</.test(html) && /\$\("sheetDone"\)\.addEventListener\("click", function\(\)\{ haptic\(6\); closeSheet\(\); \}\)/.test(html) &&
   /if\(obFromSettings\)\{ obFromSettings=false; openSheet\(\); \}/.test(html) &&
   /showLock\("change-old", function\(\)\{ showApp\(\); openSheet\(\); \}\)/.test(html));
ok("any accent colour can be chosen, and stays legible",
   /inp\.type="color"; inp\.id="accentPick"/.test(html) && /function customAccent\(hex\)/.test(html) &&
   /while\(relLum\(d\)>0\.22 && guard\+\+<40\)/.test(html) && /on: relLum\(c\)>0\.55 \? "#3A0E2E" : "#FFFFFF"/.test(html) &&
   /r\.style\.removeProperty\("--on-accent"\)/.test(html));
ok("the system audio control is gone from both places", !/<audio[^>]*\bcontrols\b/.test(html));
ok("both recordings use the app's player, fed the measured length",
   /bindPlayer\(\$\("playbackUi"\), \$\("playback"\), recSeconds\)/.test(html) &&
   /bindPlayer\(\$\("ePlayer"\), \$\("eAudio"\), e\.duration\|\|0\)/.test(html));
ok("the player falls back to the measured length when the file cannot say",
   /function dur\(\)\{ var d=audio\.duration; return \(isFinite\(d\) && d>0\) \? d : \(knownSec\|\|0\); \}/.test(html));
ok("the scrubber is draggable anywhere on the page", /\.pl-seek\{[^}]*touch-action:none/.test(html) && /\.pl-seek\{[^}]*height:44px/.test(html));
ok("every screen but Home and the Notebook hides the brand header",
   /body\.sub-view header\{display:none;\}/.test(html) &&
   /classList\.toggle\("sub-view", id!=="home" && id!=="notebook"\)/.test(html));
ok("the entry and the journal keep a Lock button of their own",
   (html.match(/<button class="iconbtn" data-lock type="button" aria-label="Lock">/g) || []).length === 2 &&
   /querySelectorAll\("\[data-lock\]"\)/.test(html));
ok("release.json names a real version and a 12-digit build",
   /"version": "1\.\d+\.\d+"/.test(fs.readFileSync(path.join(ROOT, "release.json"), "utf8")) &&
   /"build": "\d{12}"/.test(fs.readFileSync(path.join(ROOT, "release.json"), "utf8")));

section("34) v1.9.0 — wording for a 13+ rating, and What you need lately");
const lower = html.replace(/<!--[\s\S]*?-->/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\n\s*\/\/[^\n]*/g, "");
ok("nothing shown to the reader is about touch or an intimate life",
   !/slow touch|someone’s you love|intimate life|your own touch/i.test(lower));
ok("Move is about enjoying your body, said plainly",
   /Move the way that feels good, not the way that looks good\. Your body is allowed to enjoy this\./.test(html));
ok("the store screenshot sample was changed with it",
   !/intimate/i.test(fs.readFileSync(path.join(ROOT, "scripts/render-screenshots.mjs"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "")));
const knBlock = html.slice(html.indexOf("var KN_LOUD=["), html.indexOf("var knDraft="));
const knLinesAll = [...knBlock.matchAll(/l:\[("(?:[^"\\]|\\.)*"(?:,"(?:[^"\\]|\\.)*")*)\]/g)].map((m) => JSON.parse("[" + m[1] + "]"));
ok("sixteen answers, each said three ways (gentle, straight, playful)",
   knLinesAll.length === 16 && knLinesAll.every((a) => a.length === 3 && a.every((t) => t.length > 8 && t.length < 70)), String(knLinesAll.length));
ok("every affirmation it can produce is first person and none repeats",
   (() => { const all = knLinesAll.flat(); return new Set(all).size === all.length && all.filter((t) => /\b(I|I’m|My|me|my)\b/.test(t)).length >= all.length - 12; })());
ok("the questions ask nothing private and collect no free text",
   !/<input[^>]*id="kn/.test(html) && !/<textarea[^>]*id="kn/.test(html) &&
   !/sex|pleasure|desire|intima|weight|diet|diagnos/i.test(knBlock));
ok("answers stay on the phone and go with Erase everything",
   /lsSet\(LSK_KNOW, JSON\.stringify\(/.test(html) && /LSK_AFFIRM, LSK_KNOW, LSK_TOMORROW\]/.test(html) &&
   !/fetch\(|XMLHttpRequest/.test(html.slice(html.indexOf("WHAT YOU NEED LATELY (1.9.0)\n     Three questions"), html.indexOf("SETTINGS SHEET\n"))));
ok("it opens from Settings and from Affirm, and goes back where it came from",
   /\$\("setKnow"\)\.addEventListener\("click", function\(\)\{ closeSheet\(\); openKnow\("settings"\); \}\)/.test(html) &&
   /\$\("mFit"\)\.addEventListener\("click", function\(\)\{ openKnow\("affirm"\); \}\)/.test(html) &&
   /if\(knFrom==="settings"\) openSheet\(\);/.test(html));
ok("a running practice waits while the questions are open",
   /if\(mRun && mRun\.plan\[mRun\.i\]\.timed && !mRun\.paused && !mRun\.rang\)\{ mPauseTap\(\); knResume=true; \}/.test(html));
ok("the questions screen is themed like the other full-screen overlays", /#know\{position:fixed; inset:0/.test(html));
const promptText = (html.match(/var PROMPTS=\[([\s\S]*?)\n  \];/) || ["", ""])[1];
ok("no prompt uses the words pleasure, desire or intimate (13+ wording)", !/pleasure|desire|intimate/i.test(promptText));
ok("the prompt pool is the same size as before the rewording", (promptText.match(/\{t:"/g) || []).length === 94);
ok("the app no longer points to Slow Burn, in the footer or the store description",
   !/id="slowburnLink"/.test(html) && !/\$\("slowburnLink"\)/.test(html) &&
   !/Slow Burn/.test(fs.readFileSync(path.join(ROOT, "store/listing.json"), "utf8")) &&
   !/Slow Burn/.test(fs.readFileSync(path.join(ROOT, "store/listing-1.9.0.json"), "utf8")));
ok("Slow Burn can still open Permission by its URL scheme", /permissionjournal/.test(cm));

section("35) v1.10.0 — an evening wind down, and an optional daily reminder");
const code110 = stripComments(html);
ok("the two routines share one screen and one Home card",
   (html.match(/id="v-morning"/g) || []).length === 1 && (html.match(/id="cardMorning"/g) || []).length === 1 &&
   /function mAll\(\)\{ return mEve\(\) \? E_STEPS : M_STEPS; \}/.test(html));
ok("Morning's stored settings keep the names 1.9.0 wrote",
   /function mK\(name\)\{ return "perm_"\+mKind\+"_"\+name; \}/.test(html) && /var mKind="morning"/.test(html));
ok("the evening has four practices, in order", (() => {
  const blk = html.slice(html.indexOf("var E_STEPS=["), html.indexOf("function mAll()"));
  return [...blk.matchAll(/\{id:"(\w+)", nm:"/g)].map((m) => m[1]).join(",") === "unwind,setdown,good,tomorrow"; })());
ok("the Home card offers the evening from 7pm until 4am, and the morning otherwise",
   /function clockKind\(\)\{ var h=new Date\(\)\.getHours\(\); return \(h>=19 \|\| h<4\) \? "evening" : "morning"; \}/.test(html) &&
   /openMorning\(clockKind\(\)\)/.test(html));
ok("either routine can be reached from the other at any hour",
   /\$\("mSwap"\)\.addEventListener\("click", function\(\)\{ haptic\(6\); openMorning\(mEve\(\) \? "morning" : "evening"\); \}\)/.test(html));
ok("the book credit is shown for Morning only",
   /\$\("mCredit"\)\.classList\.toggle\("hidden", mEve\(\)\)/.test(html));
ok("the evening keeps one ordinary text entry, marked as the evening's",
   /prompt:ROUTINE\.evening\.entry, text: parts\.length \? parts\.join\("\\n\\n"\) : line, morning:line, routine:"evening"/.test(html) &&
   /e\.routine==="evening" \? " · Evening" : " · Morning"/.test(html));
ok("what you want from tomorrow is shown back the next morning, then let go",
   /lsSet\(LSK_TOMORROW, JSON\.stringify\(\{ts:Date\.now\(\), text:want\}\)\)/.test(html) &&
   /\(Date\.now\(\)-w\.ts < 30\*3600\*1000\) \? w\.text : ""/.test(html) &&
   /localStorage\.removeItem\(LSK_TOMORROW\); \}catch\(e\)\{\}     \/\/ last night/.test(html));
ok("the evening's words are fit for a 13+ reader",
   !/pleasure|desire|intimate|touch|sex/i.test(html.slice(html.indexOf("var E_STEPS=["), html.indexOf("function clockKind()"))));
ok("reminders are off unless switched on",
   /function remindOn\(\)\{ return lsGet\(mK\("remind"\),"0"\)==="1"; \}/.test(html) && /aria-label="Remind me every day" aria-checked="false"/.test(html));
ok("a reminder is a local notification: asked for, scheduled daily, one fixed id per routine",
   /var REMIND_ID=\{morning:7101, evening:7102\}/.test(html) && /p\.requestPermissions\(\)/.test(code110) &&
   /schedule:\{ on:\{ hour:parseInt\(at\[0\],10\), minute:parseInt\(at\[1\],10\) \}, allowWhileIdle:true \}/.test(code110) &&
   (code110.match(/\.schedule\(\{notifications:/g) || []).length === 1);
ok("re-scheduling replaces the old one instead of stacking a second",
   /return cancelRemind\(kind\)\.then\(function\(\)\{\s*return p\.schedule\(/.test(code110));
ok("the switch only turns on after the phone said yes and the schedule succeeded",
   /if\(!r \|\| r\.display!=="granted"\)\{ toast\(/.test(code110) && /if\(!ok\)\{ toast\("Couldn’t set the reminder"\); return; \}\s*var was=mKind; mKind=kind; lsSet\(mK\("remind"\),"1"\)/.test(code110));
ok("the words on the lock screen say nothing about the journal",
   (() => { const b = [...html.matchAll(/remindBody:"([^"]+)"/g)].map((m) => m[1]); return b.length === 2 && b.every((t) => !/journal|entry|affirm|write|private|passcode/i.test(t) && t.length < 70); })());
ok("no reminder ever mentions a missed day", !/missed|yesterday you|don’t break|keep it going/i.test(code110));
ok("a tapped reminder waits for the passcode before opening anything",
   /if\(!\$\("lock"\)\.classList\.contains\("show"\) && !\$\("onboard"\)\.classList\.contains\("show"\)\) openPendingRoutine\(\);/.test(html) &&
   /if\(pendingRoutine\) setTimeout\(openPendingRoutine, 0\);/.test(html));
ok("Erase everything also cancels both reminders", /cancelRemind\("morning"\); cancelRemind\("evening"\);/.test(html));
ok("reminders make no network request", !/fetch\(|XMLHttpRequest|sendBeacon/.test(html.slice(html.indexOf("---- reminders (1.10.0) ----"), html.indexOf("function openPendingRoutine"))));
ok("the plugin is a dependency and the build refuses to ship without it",
   /"@capacitor\/local-notifications": "\^8\.0\.0"/.test(pkgRaw) && /grep -q "local-notifications" "\$SPM" \|\| \{/.test(cm));

section("36) the build uses the iOS 27 SDK (Apple's ITMS-90725)");
ok("the TestFlight lane is pinned to Xcode 27 or later, not `latest`",
   /\n      xcode: (2[7-9]|[3-9]\d)(\.\d+)*\n/.test(cm) && !/\n      xcode: latest\n/.test(cm));

section("37) v1.11.0 — Sounds: rain, ocean, brown and white noise, ten minutes to ten hours");
{
  const sStart = html.indexOf("     SOUNDS (1.11.0; recordings since 1.13.0)");
  const sndAll = html.slice(sStart, html.indexOf("     SETTINGS SHEET\n     =====", sStart));
  const sndCode = stripComments(sndAll);
  const sndView = html.slice(html.indexOf('<div class="view" id="v-sounds">'), html.indexOf("<!-- JOURNAL (all entries) -->"));
  /* The synthesis and the wording helpers are pure functions, so they are
     lifted out of the page and run here exactly as the phone runs them. */
  const stored = { perm_sound_id: null, perm_sound_min: null };
  const S = new Function("lsGet",
    sliceTo(html, "  var SND_SR=22050", "  /* ---- what is loaded:") + "\n" +
    sliceTo(html, "  function sndDef(id)", "  /* ---- two players, taking turns ---- */") +
    "\n; return {SND_SR,SND_LEN,SND_FADE,SND_MIN,SND_MAX,SND,SND_STOPS,SND_RMS,sndMake,sndWav,sndDurText,sndLeftText,sndStopAt,sndMinutes,sndPick};"
  )((k, d) => (stored[k] === null || stored[k] === undefined ? d : stored[k]));
  const sr = S.SND_SR;

  ok("Home has exactly one Sounds card, and it is a real <button>",
     (html.match(/id="cardSounds"/g) || []).length === 1 && /<button class="morningcard" id="cardSounds" type="button">/.test(html));
  ok("the card stays the last thing above the journal, under the Morning card when that sits below the tiles",
     /function sndHome\(\)\{ var home=\$\("v-home"\); home\.insertBefore\(\$\("cardSounds"\), home\.querySelector\("\.sechead"\)\); sndPaint\(\); \}/.test(html) &&
     /updateProfileSub\(\); placeMorningCard\(\); sndHome\(\);/.test(html));
  ok("landscape Home places the card explicitly, beside the greeting",
     /#v-home \.greet\{grid-column:1;\}\s*#v-home #cardSounds\{grid-column:2; grid-row:1;/.test(html));
  ok("one Sounds screen, with its own back button and title",
     (html.match(/id="v-sounds"/g) || []).length === 1 && /id="sBack" type="button" aria-label="Back"/.test(sndView) && /<div class="ttl serif">Sounds<\/div>/.test(sndView));
  ok("the screen is built at boot", /buildKnow\(\); buildSounds\(\); initReminders\(\);/.test(html));

  /* 1.13.0: four sounds became twenty-two, in five groups; only the three
     noises are generated (GEN), the rest are recordings (section 41). */
  const GEN = S.SND.filter((x) => !x.file);
  ok("the noises are brown, pink and white, in that order, at the end of the list",
     GEN.map((x) => x.id).join(",") === "brown,pink,white" && S.SND.slice(-3).every((x) => !x.file) && GEN.every((x) => x.grp === "Noise"));
  ok("each sound says what it is in a few plain words",
     S.SND.every((x) => x.dsc.length > 8 && x.dsc.length < 48 && /\.$/.test(x.dsc)) && !/pleasure|desire|intimate|sexy|naughty/i.test(sndAll + sndView));

  ok("the timer runs from 10 minutes to 10 hours",
     S.SND_MIN === 10 && S.SND_MAX === 600 && S.SND_STOPS[0] === 10 && S.SND_STOPS[S.SND_STOPS.length - 1] === 600 && /10 minutes to 10 hours/.test(sndView));
  ok("the slider's stops only ever rise, in whole 5 minutes, and the slider has exactly that many positions",
     S.SND_STOPS.every((m, i) => m % 5 === 0 && (i === 0 || m > S.SND_STOPS[i - 1])) &&
     new RegExp('id="sRange" type="range" min="0" max="' + (S.SND_STOPS.length - 1) + '" step="1"').test(sndView));
  ok("short times are fine-grained, long ones are not fiddly",
     S.SND_STOPS.filter((m) => m <= 60).length === 11 && S.SND_STOPS.filter((m) => m > 180).every((m) => m % 30 === 0));
  ok("every length in between can be reached: two buttons move it by 5 minutes",
     /id="sLess" type="button" aria-label="Five minutes less"/.test(sndView) && /id="sMore" type="button" aria-label="Five minutes more"/.test(sndView) &&
     /sndSetMin\(sndMinutes\(\)-5, false\)/.test(html) && /sndSetMin\(sndMinutes\(\)\+5, false\)/.test(html));
  ok("the quick picks are all inside the range and include both ends", (() => {
    const picks = [...sndView.matchAll(/data-min="(\d+)"/g)].map((m) => +m[1]);
    return picks.length === 6 && picks.every((m) => m >= 10 && m <= 600) && picks.includes(10) && picks.includes(600); })());
  ok("a saved length outside the range is brought back inside it", (() => {
    const at = (v) => { stored.perm_sound_min = v; const m = S.sndMinutes(); stored.perm_sound_min = null; return m; };
    return at("5") === 10 && at("9999") === 600 && at("junk") === 30 && at("47") === 45 && at(null) === 30; })());
  ok("an unknown saved sound falls back to rain", (() => {
    stored.perm_sound_id = "thunder"; const a = S.sndPick(); stored.perm_sound_id = "ocean"; const b = S.sndPick(); stored.perm_sound_id = null;
    return a === "rain" && b === "ocean" && S.sndPick() === "rain"; })());
  ok("lengths are said plainly",
     S.sndDurText(10) === "10 minutes" && S.sndDurText(60) === "1 hour" && S.sndDurText(90) === "1 hr 30 min" && S.sndDurText(600) === "10 hours" &&
     S.sndLeftText(30) === "under a minute left" && S.sndLeftText(61) === "2 minutes left" && S.sndLeftText(5400) === "1 hr 30 min left");

  /* ---- the sound itself ---- */
  const stat = (x) => {
    let q = 0, dq = 0, mean = 0, peak = 0, bad = 0;
    for (let i = 0; i < x.length; i++) { const v = x[i]; if (!Number.isFinite(v)) bad++; q += v * v; mean += v; if (i) dq += (v - x[i - 1]) ** 2; if (Math.abs(v) > peak) peak = Math.abs(v); }
    mean /= x.length; let va = 0, m4 = 0;
    for (let i = 0; i < x.length; i++) { const e = x[i] - mean; va += e * e; m4 += e * e * e * e; }
    va /= x.length; m4 /= x.length;
    const win = [];
    for (let s = 0; s + sr <= x.length; s += sr) { let w = 0; for (let i = s; i < s + sr; i++) w += x[i] * x[i]; win.push(10 * Math.log10(w / sr)); }
    return { rms: Math.sqrt(q / x.length), bright: dq / q, kurt: m4 / (va * va), peak, bad, mean, range: Math.max(...win) - Math.min(...win) };
  };
  const made = {}, st = {};
  for (const x of GEN) { made[x.id] = S.sndMake(x.id, 40 * sr, sr); st[x.id] = stat(made[x.id]); }
  ok("every noise is made of real numbers and never clips",
     GEN.every((x) => st[x.id].bad === 0 && st[x.id].peak <= 1), JSON.stringify(st));
  ok("each noise comes out at its own set loudness, with no DC",
     GEN.every((x) => Math.abs(20 * Math.log10(st[x.id].rms / S.SND_RMS[x.id])) < 0.3 && Math.abs(st[x.id].mean) < 0.002), JSON.stringify(st));
  ok("the same noise is the same every time (a seeded generator, not Math.random)",
     GEN.every((x) => { const again = S.sndMake(x.id, 2 * sr, sr), first = S.sndMake(x.id, 2 * sr, sr); return again.every((v, i) => v === first[i]); }) &&
     !/Math\.random/.test(sndCode));
  ok("white noise is bright and brown noise is low",
     st.white.bright > 1.8 && st.brown.bright < 0.15, `white ${st.white.bright} brown ${st.brown.bright}`);
  ok("pink noise sits between them", st.pink.bright > st.brown.bright * 2 && st.pink.bright < st.white.bright / 2, `pink ${st.pink.bright}`);
  ok("all three noises hold steady", st.white.range < 0.5 && st.brown.range < 3 && st.pink.range < 2,
     `white ${st.white.range} brown ${st.brown.range} pink ${st.pink.range}`);
  ok("the synthesised rain and ocean are gone from the code", !/id==="rain"|id==="ocean"/.test(sndCode));

  /* ---- the pieces the players are given ---- */
  const F = S.SND_FADE * sr, nLoop = S.SND_LEN * sr;
  const ones = new Float32Array(20 * sr).fill(1);
  const wav = new DataView(S.sndWav(ones, ones.length, sr, F, F, false));
  const tag = (o) => String.fromCharCode(wav.getUint8(o), wav.getUint8(o + 1), wav.getUint8(o + 2), wav.getUint8(o + 3));
  const smp = (v, i) => v.getInt16(44 + i * 2, true) / 32767;
  ok("a piece is a real 16-bit mono WAV at 22.05 kHz",
     tag(0) === "RIFF" && tag(8) === "WAVE" && tag(12) === "fmt " && tag(36) === "data" && wav.getUint16(20, true) === 1 && wav.getUint16(22, true) === 1 &&
     wav.getUint32(24, true) === 22050 && wav.getUint32(28, true) === 44100 && wav.getUint16(32, true) === 2 && wav.getUint16(34, true) === 16 &&
     wav.getUint32(40, true) === ones.length * 2 && wav.getUint32(4, true) === 36 + ones.length * 2 && wav.byteLength === 44 + ones.length * 2);
  ok("it starts from silence, ends in silence, and is untouched in between",
     smp(wav, 0) === 0 && Math.abs(smp(wav, ones.length - 1)) < 0.001 && smp(wav, F) === 1 && smp(wav, ones.length - F - 1) === 1);
  ok("the fade out and the next fade in add up to an even level (equal power)", (() => {
    let worst = 0;
    for (let j = 0; j < F; j += 97) { const a = smp(wav, j), b = smp(wav, ones.length - F + j); worst = Math.max(worst, Math.abs(a * a + b * b - 1)); }
    return worst < 0.002; })());
  ok("the loop is 90 seconds with 6-second fades, so a new piece starts every 84",
     S.SND_LEN === 90 && S.SND_FADE === 6 && /\(el\.currentTime\|\|0\)>=SND_LEN-SND_FADE\) sndHand\(\);/.test(sndCode) &&
     /sndWav\(buf, n, SND_SR, SND_FADE\*SND_SR, SND_FADE\*SND_SR, false\)/.test(sndCode));
  const soft = new DataView(S.sndWav(ones, ones.length, sr, F, 8 * sr, true));
  ok("the ending is a slower, softer fade",
     Math.abs(smp(soft, ones.length - 4 * sr) - 0.5) < 0.01 && Math.abs(smp(soft, ones.length - 1)) < 0.0001 &&
     /sndWav\(sndBuf, Math\.round\(sec\*SND_SR\), SND_SR, SND_FADE\*SND_SR, Math\.min\(20, sec\/2\)\*SND_SR, true\)/.test(sndCode));
  ok("an ending is exactly as long as the time that is left", (() => {
    const t = new DataView(S.sndWav(made.brown, Math.round(12.5 * sr), sr, F, 6.25 * sr, true));
    return t.byteLength === 44 + Math.round(12.5 * sr) * 2 && smp(t, 0) === 0 && Math.abs(smp(t, Math.round(12.5 * sr) - 1)) < 0.001; })());
  ok("a piece never reads past the sound it was cut from",
     S.sndWav(ones, ones.length * 3, sr, F, F, false).byteLength === 44 + ones.length * 2 && S.sndWav(ones, 0, sr, F, F, false).byteLength === 44);
  ok("a whole loop is the size the players expect", S.sndWav(new Float32Array(nLoop), nLoop, sr, F, F, false).byteLength === 44 + 90 * 22050 * 2);

  /* ---- how it plays ---- */
  ok("sounds play through media elements, not Web Audio (which iOS stops behind a locked screen)",
     /var el=new Audio\(\)/.test(sndCode) && /new Blob\(\[ab\], \{type:"audio\/wav"\}\)/.test(sndCode) &&
     !/AudioContext|createOscillator|createBufferSource|webkitAudio|AudioWorklet/.test(sndCode));
  /* 1.13.0: the one exception is a RECORDING in a browser (never on the
     phone, where the native player does it): sndFileStart loops one element. */
  const fileSrc = sliceTo(sndCode, "  function sndFileStart(def, endsAt){", "  function sndStart(id, endsAt){");
  const noFile = sndCode.replace(fileSrc, "");
  ok("a generated sound never loops by itself: every piece ends, and the next one is started",
     !!fileSrc && !/\.loop\s*=\s*true|setAttribute\("loop"/.test(noFile) && /el\.addEventListener\("ended", function\(\)\{ sndEnded\(i\); \}\)/.test(sndCode));
  ok("a generated sound's fades are in the samples: volume is only reset to 1, except on a browser recording",
     (noFile.match(/\.volume\s*=/g) || []).length === 1 && /try\{ el\.volume=1; \}catch\(e\)\{\}/.test(noFile));
  ok("the timer is an end time, not a counter",
     /sndStart\(sndPick\(\), Date\.now\(\)\+sndMinutes\(\)\*60000\)/.test(sndCode) && /left=\(r\.endsAt-Date\.now\(\)\)\/1000/.test(sndCode));
  ok("both players are started inside the Play tap, the second one silently",
     /var a=sndSet\(0, url\);[\s\S]{0,80}?var p=sndGo\(a\);/.test(sndCode) && /var b=sndSet\(1, url\);\s*try\{ b\.muted=true; var q=b\.play\(\)/.test(sndCode));
  ok("a player taking its turn is always unmuted, and never left looping", /function sndSet\(i, url\)\{[^}]*\} el\.muted=false; el\.loop=false;/.test(sndCode));
  const tickSrc = sliceTo(sndCode, "  function sndTick(){", "  function sndEnded(i){");
  ok("a pause from outside is noticed, never answered with a pause of our own (iOS would then not resume it after a call)",
     !!tickSrc && /var held=!!el\.paused;/.test(tickSrc) && !/\.pause\(|sndHalt\(/.test(tickSrc));
  ok("when the time is up it stops even if the last fade never reported its end",
     /if\(held \? left<=0 : left<=-2\)\{ sndStop\(true\); return; \}/.test(tickSrc));
  ok("a player that restarts by itself after Stop is stopped again",
     /el\.addEventListener\("play", function\(\)\{ if\(!sndRun\)\{ try\{ el\.pause\(\); \}catch\(e\)\{\} return; \} sndTick\(\); \}\)/.test(sndCode));
  ok("with seconds left the fade already under way is the ending; with less than a piece left, an ending cut to fit",
     /if\(left<8 \|\| !sndLoad\(r\.id\)\)\{ r\.last=true; return; \}/.test(sndCode) && /var url = left>=SND_LEN \? sndLoop : sndTailUrl\(left\);/.test(sndCode));

  /* ---- what stops it, and what does not ---- */
  ok("a recording never hears it: starting or resuming a take stops the sound first",
     /function startTake\(\)\{\n    sndStop\(false\);/.test(html) && /function resumeTake\(\)\{\n    sndStop\(false\);/.test(html) &&
     /\$\("vidPick"\)\.addEventListener\("click", function\(\)\{ haptic\(8\); sndStop\(false\);/.test(html));
  ok("Erase everything stops it and forgets the sound and the length",
     /sndStop\(false\); try\{ localStorage\.removeItem\(LSK_SND\); localStorage\.removeItem\(LSK_SNDMIN\); \}catch\(e\)\{\}/.test(html) &&
     /var LSK_SND="perm_sound_id", LSK_SNDMIN="perm_sound_min";/.test(html));
  const viewSrc = sliceTo(html, "  function showView(id){", "  function showApp(){"), lockSrc = sliceTo(html, "  function showLock(mode, cb){", "\n  }\n");
  ok("leaving the screen and locking the app do not stop it",
     !!viewSrc && viewSrc.length > 400 && !/snd(Stop|Halt)\(/.test(viewSrc) && !!lockSrc && lockSrc.length > 200 && !/snd(Stop|Halt)\(/.test(lockSrc));
  ok("choosing the sound that is already playing does not restart it; another sound, or a paused one, does",
     /if\(r && \(r\.id!==id \|\| r\.held\)\)\{ sndStart\(id, r\.endsAt\); return; \}/.test(sndCode));
  ok("a new length runs from now, and starts the sound up again if its last fade had begun",
     /r\.from=Date\.now\(\); r\.endsAt=r\.from\+m\*60000;\s*if\(r\.last && !r\.held\)\{ sndStart\(r\.id, r\.endsAt\); return; \}/.test(sndCode));
  ok("while the slider is still moving nothing about a playing sound changes",
     /if\(r && !live\)\{/.test(sndCode) && /addEventListener\("input", function\(\)\{ sndSetMin\([^;]*, true\); \}\)/.test(sndCode) &&
     /addEventListener\("change", function\(\)\{ haptic\(6\); sndSetMin\([^;]*, false\); \}\)/.test(sndCode));

  /* ---- nothing shipped, nothing fetched ---- */
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
  const shipped = walk(path.join(ROOT, "www")).filter((f) => /\.(mp3|m4a|wav|ogg|aac|caf|flac)$/i.test(f)).map((f) => path.relative(path.join(ROOT, "www"), f)).sort();
  ok("the only audio that ships is the recordings in www/sounds, one per recorded sound (1.13.0)",
     shipped.join(",") === S.SND.filter((x) => x.file).map((x) => x.file).sort().join(",") && !/src=["'][^"']+\.(mp3|m4a|wav|ogg|aac)/i.test(html), shipped.join(","));
  ok("Sounds make no network request", !/fetch\(|XMLHttpRequest|sendBeacon|WebSocket\(|https?:\/\//.test(sndCode));
  ok("the screen says so, in one line", /Real recordings, kept inside the app; the noises are made on your phone\. Nothing is downloaded, and nothing leaves it\./.test(sndView));
  ok("every control on the screen is a real button or the slider",
     !/<(div|span|a)\b[^>]*(onclick|role="button"|tabindex)/.test(sndView) && (sndView.match(/<button\b/g) || []).length === 11 && (sndView.match(/<input\b/g) || []).length === 1);

  /* ---- the build ---- */
  ok("the build's read-back names the current version", /expected 1\.13\.0/.test(cm));
  ok("the build declares the audio background mode, so the sound survives the lock screen",
     /Delete :UIBackgroundModes/.test(cm) && /Add :UIBackgroundModes array/.test(cm) && /Add :UIBackgroundModes:0 string audio/.test(cm));
  ok("and it is the only background mode", (cm.match(/Add :UIBackgroundModes:\d+ string/g) || []).length === 1);
  ok("the build reads it back and refuses to ship without it",
     /\[ "\$GOT_BG" = "Array\{audio\}" \] \|\| \{ echo "BLOCKED: UIBackgroundModes is/.test(cm));
  ok("the store notes for 1.11.0 exist, and tell App Review where background audio is used",
     fs.existsSync(path.join(ROOT, "release-notes/1.11.0.txt")) && fs.existsSync(path.join(ROOT, "store/review-notes-1.11.0.txt")) &&
     /background/i.test(fs.readFileSync(path.join(ROOT, "store/review-notes-1.11.0.txt"), "utf8")) &&
     /Sounds/.test(fs.readFileSync(path.join(ROOT, "store/review-notes-1.11.0.txt"), "utf8")));
}

section("38) v1.11.1 — on the phone, Sounds play through the app's own native player");
{
  const sStart = html.indexOf("     SOUNDS (1.11.0; recordings since 1.13.0)");
  const sndCode = stripComments(html.slice(sStart, html.indexOf("     SETTINGS SHEET\n     =====", sStart)));
  const swiftPath = path.join(ROOT, "native/permission-sounds/ios/Sources/PermissionSoundsPlugin/PermissionSoundsPlugin.swift");
  const swiftRaw = fs.existsSync(swiftPath) ? fs.readFileSync(swiftPath, "utf8") : "";
  const swift = swiftRaw.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
  const stored = {};
  const S = new Function("lsGet", "capNative", "window",
    sliceTo(html, "  var SND_SR=22050", "  /* ---- what is loaded:") + "\n" +
    sliceTo(html, "  function sndSeam(src, n, f){", "  function sndB64(ab){") +
    "\n; return {SND_SR,SND_LEN,SND_FADE,SND,SND_RMS,sndMake,sndWav,sndSeam};"
  )((k, d) => (stored[k] == null ? d : stored[k]), () => false, {});
  const sr = S.SND_SR, n = 20 * sr, f = S.SND_FADE * sr;

  /* ---- the loop the phone is given ---- */
  const ramp = new Float32Array(n + f); for (let i = 0; i < ramp.length; i++) ramp[i] = i;
  const seam = S.sndSeam(ramp, n, f);
  ok("the loop is as long as asked, and untouched after its first six seconds", seam.length === n && seam[f] === f && seam[n - 1] === n - 1);
  ok("its first sample is the one that would have followed its last, so it joins itself", seam[0] === n && Math.abs(seam[1] - (n + 1)) < 2);
  ok("the fold is equal power, like the turns between the two web players", (() => {
    let worst = 0;
    for (let j = 0; j < f; j += 101) {
      const one = new Float32Array(n + f); one[j] = 1; const two = new Float32Array(n + f); two[n + j] = 1;
      const a = S.sndSeam(one, n, f)[j], b = S.sndSeam(two, n, f)[j]; worst = Math.max(worst, Math.abs(a * a + b * b - 1));
    }
    return worst < 1e-6; })());
  for (const x of S.SND.filter((y) => !y.file)) {
    const src = S.sndMake(x.id, n + f, sr), lp = S.sndSeam(src, n, f);
    const rms = (a, z) => { let q = 0; for (let i = a; i < z; i++) q += lp[i] * lp[i]; return Math.sqrt(q / (z - a)); };
    let mean = 0; for (let i = 1; i < n; i++) mean += Math.abs(lp[i] - lp[i - 1]); mean /= n;
    ok(`${x.id}: the step from the loop's end back to its start is an ordinary one, and the join is as loud as the rest`,
       Math.abs(lp[0] - lp[n - 1]) < 12 * mean + 0.02 && Math.abs(20 * Math.log10(rms(0, f) / rms(f, n))) < (x.id === "ocean" ? 6 : 2),
       `join ${Math.abs(lp[0] - lp[n - 1])} mean ${mean} head ${rms(0, f)} rest ${rms(f, n)}`);
  }
  ok("the loop goes to the phone unfaded (the phone fades it in and out itself)",
     /sndB64\(sndWav\(sndSeam\(sndMake\(id, n\+f, SND_SR\), n, f\), n, SND_SR, 0, 0, false\)\)/.test(sndCode));
  const flat = new DataView(S.sndWav(new Float32Array(sr).fill(0.5), sr, sr, 0, 0, false));
  ok("a piece with no fades really has none", Math.abs(flat.getInt16(44, true) / 32767 - 0.5) < 0.001 && Math.abs(flat.getInt16(44 + (sr - 1) * 2, true) / 32767 - 0.5) < 0.001);

  /* ---- the page hands over, and stays out of the way ---- */
  ok("the phone's player is used whenever the app has it, and only then",
     /function sndNat\(\)\{\s*try\{ var p=capNative\(\) && window\.Capacitor\.Plugins && window\.Capacitor\.Plugins\.PermissionSounds;/.test(sndCode) &&
     /function sndStart\(id, endsAt\)\{\s*var nat=sndNat\(\); if\(nat\) return sndNatStart\(nat, id, endsAt\);/.test(sndCode));
  const natStart = sliceTo(sndCode, "  function sndNatStart(n, id, endsAt){", "  function sndNatEnd(r){");
  ok("a native start never touches the page's own players or the lock-screen session",
     !!natStart && !/sndSet\(|sndGo\(|sndSession\(|new Audio/.test(natStart) && /: \{id:id, v:SND_NATV, endsAt:r\.endsAt\}\)\); \}/.test(natStart));
  ok("a missing loop is made and handed over once, then asked for again",
     /var data=sndNatData\(id\); if\(!data\) return res;\s*return Promise\.resolve\(n\.store\(\{id:id, v:SND_NATV, data:data\}\)\)\.then\(function\(\)\{ return sndRun===r \? go\(\) : null; \}\);/.test(natStart));
  ok("Stop pressed while it was starting still stops the phone", /else if\(!sndRun\)\{ try\{ n\.stop\(\); \}catch\(e\)\{\} \}/.test(natStart));
  const tick38 = sliceTo(sndCode, "  function sndTick(){", "  function sndEnded(i){");
  ok("the page's turn-taking is skipped entirely for a native run", /var r=sndRun; if\(!r\) return;\s*if\(r\.nat\)\{ sndNatTick\(r\); return; \}/.test(tick38));
  const natTick = sliceTo(sndCode, "  function sndNatTick(r){", "  function sndFileStart(def, endsAt){");
  ok("the page never ends a native sound early: it only clears up once the time is past",
     !!natTick && /if\(r\.held \? left<=0 : left<=-2\)\{ sndStop\(true\); return; \}/.test(natTick) && (natTick.match(/sndStop\(/g) || []).length === 1);
  ok("every way of stopping reaches the phone", /if\(was && was\.nat\)\{ var nat=sndNat\(\); if\(nat\)\{ try\{ var q=nat\.stop\(\);/.test(sndCode));
  ok("a new length is sent to the phone as a new end time", /if\(r\.nat\) sndNatEnd\(r\);/.test(sndCode) && /n\.setEnd\(\{endsAt:r\.endsAt\}\)/.test(sndCode));
  ok("the page listens for the phone's state, and picks up a sound already playing when it loads",
     /nat\.addListener\("state", function\(s\)\{ sndNatState\(s, false\); \}\)/.test(sndCode) && /sndNatSync\(true\);/.test(sndCode) &&
     /else if\(!r && adopt && s\.endsAt>Date\.now\(\)\)/.test(sndCode));
  ok("the web sound is not built for nothing on the phone", /sndWarmT=null; if\(sndNat\(\) \|\| sndDef\(sndPick\(\)\)\.file\) return;/.test(sndCode));

  /* ---- the player itself ---- */
  ok("the plugin exists, with its own Package.swift (cap sync silently drops a plugin without one)",
     swiftRaw.length > 2000 && fs.existsSync(path.join(ROOT, "native/permission-sounds/Package.swift")) &&
     /"permission-sounds": "file:native\/permission-sounds"/.test(pkgRaw) &&
     /"capacitor": \{\s*"ios": \{ "src": "ios" \}/.test(fs.readFileSync(path.join(ROOT, "native/permission-sounds/package.json"), "utf8")));
  ok("it is the plugin the page asks for, with exactly the five calls the page makes",
     /@objc\(PermissionSoundsPlugin\)/.test(swift) && /public let jsName = "PermissionSounds"/.test(swift) &&
     [...swift.matchAll(/CAPPluginMethod\(name: "(\w+)"/g)].map((m) => m[1]).join(",") === "store,start,stop,setEnd,status" &&
     ["store", "start", "stop", "setEnd", "status"].every((m) => new RegExp("@objc func " + m + "\\(_ call: CAPPluginCall\\)").test(swift)));
  ok("one player loops by itself: there is no turn to miss", /numberOfLoops = -1/.test(swift) && (swift.match(/AVAudioPlayer\(contentsOf:/g) || []).length === 1);
  ok("the end time is kept natively: it fades over the last twenty seconds and stops with nobody asking",
     /private static let fadeOut: Double = 20/.test(swift) && /if left <= 0 \{ finish\(\); return \}/.test(swift) &&
     /p\.setVolume\(0, fadeDuration: max\(0\.2, left\)\)/.test(swift) && /RunLoop\.main\.add\(t, forMode: \.common\)/.test(swift));
  ok("it comes back after an interruption for as long as there is time left, and after the audio services restart",
     /AVAudioSession\.interruptionNotification/.test(swift) && /== \.ended \{[\s\S]{0,200}?resume\(\)/.test(swift) &&
     /mediaServicesWereResetNotification/.test(swift) && /if beat == 1 \|\| beat % 5 == 0 \{ resume\(\) \}/.test(swift));
  ok("it plays with the ring switch off, and mixes rather than taking over other audio",
     /setCategory\(\.playback, mode: \.default, options: \[\.mixWithOthers\]\)/.test(swift));
  ok("the session is handed back as it was found when the sound stops", /setCategory\(c, mode: savedMode, options: savedOptions\)/.test(swift));
  ok("it only plays: nothing in it records, and nothing in it reaches the network",
     !/AVAudioRecorder|AVAudioEngine|installTap|AVCaptureSession|requestRecordPermission|playAndRecord|URLSession|http/.test(swift));
  ok("its files are its own loops in the caches folder, with names the page cannot steer elsewhere",
     /\.cachesDirectory/.test(swift) && /abcdefghijklmnopqrstuvwxyz0123456789/.test(swift) && !/documentDirectory/.test(swift));

  /* ---- the build ---- */
  ok("the build type-checks the player and refuses to ship without it in the IPA",
     /native\/permission-sounds\/typecheck\/run\.sh \|\| \{/.test(cm) && /grep -q "PermissionSounds" "\$SPM" \|\| \{/.test(cm) &&
     fs.existsSync(path.join(ROOT, "native/permission-sounds/typecheck/run.sh")) && fs.existsSync(path.join(ROOT, "native/permission-sounds/typecheck/CapacitorStubs.swift")));
  ok("the notes for 1.11.1 exist", fs.existsSync(path.join(ROOT, "release-notes/1.11.1.txt")) && fs.existsSync(path.join(ROOT, "store/review-notes-1.11.1.txt")) &&
     /background/i.test(fs.readFileSync(path.join(ROOT, "store/review-notes-1.11.1.txt"), "utf8")));
}

section("39) v1.12.0 — the screens fill the iPad; the page being written on reaches the bottom");
{
  const css = html;
  const code = stripComments(html);
  for (const id of ["tArea", "vTranscript", "mAffirm", "mNote", "mWrite"])
    ok(`${id} is marked to grow to the bottom of the screen`, new RegExp('<textarea id="' + id + '"[^>]*data-fill="height"').test(html));
  /* 1.13.0 replaced the four tall rows with tiles (22 sounds), so the list no longer grows to fill. */
  ok("the Sounds list is tiles, three across on a tablet and four on a wide screen, with Play kept in reach",
     /<div class="s-list" id="sList"><\/div>/.test(html) && /\.s-list\{grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/.test(css) &&
     /\.s-list\{grid-template-columns:repeat\(4,minmax\(0,1fr\)\);\}/.test(css) && /#v-sounds #sPlay\{position:sticky;/.test(css));
  ok("Morning and Sounds are no longer a 620pt column", !/#v-morning\{max-width:620px/.test(css) && !/#v-sounds\{max-width:620px/.test(css));
  ok("the editors are no longer capped at 820pt on a tablet", !/#v-text, #v-voice, #v-entry\{max-width:820px/.test(css));
  ok("landscape Write has no fixed height formula or 620pt ceiling left to fight the sizing",
     !/#v-text textarea\s*\{[^}]*max-height:620px/.test(css) && !/100vh - 330px/.test(css));
  ok("the target is the keyboard's top while it is up (visualViewport), the screen's bottom otherwise",
     /function fillTarget\(\)\{[\s\S]{0,400}?if\(ih-vb>80\) return sy\+vb-10;[\s\S]{0,200}?return ih-pb-4;/.test(code));
  ok("what sits under the box is measured, column by column, not guessed",
     /function fillBelow\(el, view\)\{[\s\S]{0,900}?b\.right<=r\.left\+1 \|\| b\.left>=r\.right-1/.test(code));
  ok("a text box never shrinks below its own minimum", /el\.style\.height=Math\.round\(Math\.max\(want, parseFloat\(getComputedStyle\(el\)\.minHeight\)\|\|0\)\)\+"px"/.test(code));
  ok("it re-measures on every screen, step, record mode, rotation and keyboard change",
     /\$\("appFoot"\)\.style\.display = \(id==="home"\) \? "" : "none";\s*fitAfterShow\(\);/.test(code) &&
     /mPaintTime\(\); window\.scrollTo\(0,0\); fitAfterShow\(\);/.test(code) &&
     /\$\("speakVideoPane"\)\.classList\.toggle\("hidden", mode!=="video"\);\s*fitSoon\(\);/.test(code) &&
     /visualViewport\.addEventListener\("resize", fitSoon\)/.test(code) && /new ResizeObserver\(fitSoon\)/.test(code));
  ok("never measured from a backgrounded, zero-size webview", /if\(ih<80 \|\| iw<40\) return;/.test(code));
  ok("Morning's handwriting page fills the same way, with the old shape as the fallback",
     /createPad\(\$\("mPadCanvas"\), \{ height:function\(\)\{ return mPadHeight\(\); \} \}\)/.test(code) &&
     /function mPadHeight\(\)\{[\s\S]{0,300}?Math\.max\(260, Math\.min\(520, w\*0\.62\)\)/.test(code));
  ok("the layout gate checks the fill, the keyboard, and Jonathan's iPad mini size",
     (() => { const g = fs.readFileSync(path.join(ROOT, "scripts/check-layout.mjs"), "utf8");
       return /\[744, 1133\]/.test(g) && /async function checkFill/.test(g) && /window\.__setKb/.test(g); })());
  ok("the notes for 1.12.0 exist", fs.existsSync(path.join(ROOT, "release-notes/1.12.0.txt")) && fs.existsSync(path.join(ROOT, "store/review-notes-1.12.0.txt")));
}

section("40) the build installs the Capacitor it was tested with");
{
  /* Capacitor 9.0.0 became npm's "latest" on 2026-11-30 (needs Node 24; the
     plugins here are 8.x). With "latest" in package.json and no lockfile, the
     next build after that installed 9 and died in "Add + sync iOS platform"
     before compiling anything. Pinned to the major every good build used. */
  const pkg = JSON.parse(pkgRaw), all = Object.assign({}, pkg.dependencies, pkg.devDependencies);
  const loose = Object.keys(all).filter((k) => /^(@capacitor|@capgo|@capacitor-community|capacitor-)/.test(k) && /^(latest|\*|x|)$/i.test(String(all[k]).trim()));
  ok("no Capacitor package is installed as \"latest\" (a new major would land unannounced)", loose.length === 0, loose.join(", "));
  ok("Capacitor core, iOS and CLI are on the same 8.x major", ["@capacitor/core", "@capacitor/ios", "@capacitor/cli"].every((k) => /^\^8\./.test(all[k] || "")));
}

section("41) v1.13.0 — Sounds are real recordings, many more of them, in groups");
{
  const sStart = html.indexOf("     SOUNDS (1.11.0; recordings since 1.13.0)");
  const sndCode = stripComments(html.slice(sStart, html.indexOf("     SETTINGS SHEET\n     =====", sStart)));
  const sndView = html.slice(html.indexOf('<div class="view" id="v-sounds">'), html.indexOf("<!-- JOURNAL (all entries) -->"));
  const S = new Function("lsGet", sliceTo(html, "  var SND_SR=22050", "  /* ---- making the sound ---- */") + "\n; return {SND,SND_FILEV};")(() => null);
  const man = JSON.parse(fs.readFileSync(path.join(ROOT, "www/sounds/manifest.json"), "utf8"));
  const rec = S.SND.filter((x) => x.file);
  const swiftRaw = fs.readFileSync(path.join(ROOT, "native/permission-sounds/ios/Sources/PermissionSoundsPlugin/PermissionSoundsPlugin.swift"), "utf8");
  const swift = swiftRaw.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
  const lic = fs.readFileSync(path.join(ROOT, "SOUND-LICENSES.md"), "utf8");

  ok("twenty-two sounds in five groups, in order: Rain, Water, Nature, Cozy, Noise",
     S.SND.length === 22 && [...new Set(S.SND.map((x) => x.grp))].join(",") === "Rain,Water,Nature,Cozy,Noise" &&
     S.SND.every((x, i) => i === 0 || S.SND[i - 1].grp === x.grp || !S.SND.slice(0, i).some((y) => y.grp === x.grp)));
  ok("the popular ones are there: rain, thunderstorm, ocean, stream, forest, wind, campfire, fan, and the three noises",
     ["rain", "storm", "ocean", "stream", "forest", "wind", "campfire", "fan", "brown", "pink", "white"].every((id) => S.SND.some((x) => x.id === id)));
  ok("rain stays the first sound, so a saved pick and the default still mean the same thing", S.SND[0].id === "rain" && S.SND[0].file === "sounds/rain.m4a");
  ok("every id is unique and every recording has its own icon and words",
     new Set(S.SND.map((x) => x.id)).size === S.SND.length && S.SND.every((x) => x.ic.length > 20 && x.nm.length > 2 && x.dsc.length > 8 && x.dsc.length < 48 && /\.$/.test(x.dsc)));
  ok("nineteen recordings, each matching the manifest the build wrote (same file, same frame count)",
     rec.length === 19 && Object.keys(man).length === 19 && rec.every((x) => man[x.id] && man[x.id].file === x.file && man[x.id].frames === x.frames));
  ok("each recording is a whole number of AAC frames, at least ten seconds, and is really there",
     rec.every((x) => x.frames % 1024 === 0 && x.frames >= 10 * 44100 && fs.statSync(path.join(ROOT, "www", x.file)).size === man[x.id].bytes));
  ok("the recordings together stay under 30 MB", Object.values(man).reduce((a, v) => a + v.bytes, 0) < 30e6);

  /* ---- playing a recording ---- */
  ok("on the phone a recording is asked for by its file and frame count, under its own loop version",
     /def\.file \? \{id:id, v:SND_FILEV, endsAt:r\.endsAt, src:def\.file, frames:def\.frames\}/.test(sndCode) && /^r\d+$/.test(S.SND_FILEV));
  ok("a recording is never made on the page and handed over", /if\(\(res && res\.ok\) \|\| sndRun!==r \|\| def\.file\) return res;/.test(sndCode) &&
     /function sndLoad\(id\)\{\s*if\(sndDef\(id\)\.file\) return "";/.test(sndCode));
  ok("in a browser a recording loops one element and fades over its last twenty seconds",
     /var def=sndDef\(id\); if\(def\.file\) return sndFileStart\(def, endsAt\);/.test(sndCode) &&
     /var el=sndSet\(0, def\.file\); el\.loop=true;/.test(sndCode) && /Math\.min\(1, left\/20\)/.test(sndCode) && /if\(r\.file\)\{ sndFileTick\(r\); return; \}/.test(sndCode));
  ok("the list has a heading for each group", /if\(sd\.grp!==grp\)\{ grp=sd\.grp; var h=document\.createElement\("div"\); h\.className="s-grp";/.test(sndCode));

  /* ---- the native decode ---- */
  ok("the phone decodes a recording once, off the main thread, and loops the WAV it wrote",
     /DispatchQueue\.global\(qos: \.userInitiated\)\.async \{[\s\S]{0,400}?try self\.decodeLoop\(bundled, frames: frames, id: id, to: url\)/.test(swift) &&
     /if FileManager\.default\.fileExists\(atPath: url\.path\) \{ self\.play\(call, id, url, ends\); return \}/.test(swift));
  ok("the decode's result reaches the main queue as a constant (a captured var in a @Sendable closure does not compile: 1.13.0's first build)",
     /let failure: String\n\s*do \{ try self\.decodeLoop\([^)]*\); failure = "" \} catch \{ failure = error\.localizedDescription \}/.test(swift) &&
     !/var failure/.test(swift));
  ok("no '/*' inside a Swift comment (Swift block comments nest, so 'sounds/*.m4a' in the doc comment left it unterminated: 1.13.0's first two builds)",
     (() => { const body = swiftRaw.replace(/"(?:[^"\\\n]|\\.)*"/g, '""'); let depth = 0, bad = false;
       for (let i = 0; i < body.length - 1; i++) {
         if (depth === 0 && body[i] === '/' && body[i+1] === '/') { while (i < body.length && body[i] !== '\n') i++; continue; }
         if (body[i] === '/' && body[i+1] === '*') { if (depth > 0) bad = true; depth++; i++; continue; }
         if (depth > 0 && body[i] === '*' && body[i+1] === '/') { depth--; i++; } }
       return depth === 0 && !bad; })());
  ok("it reads with AVAssetReader (which honours the file's edit list) as 44.1 kHz 16-bit stereo",
     /AVAssetReader\(asset: asset\)/.test(swift) && /AVSampleRateKey: 44100/.test(swift) && /AVNumberOfChannelsKey: 2/.test(swift) && /AVLinearPCMBitDepthKey: 16/.test(swift));
  ok("it drops encoder priming at the front, never more than 2,112 frames, and keeps exactly the frames asked for",
     /let cap = min\(2112, total\)/.test(swift) && /if lead < 256 \{ lead = 0 \}/.test(swift) && /let keep = frames > 0 \? min\(frames, total - lead\) : total - lead/.test(swift));
  ok("it only reads its own bundled sounds: sounds/<letters, digits, dashes>.m4a inside the app",
     /guard src\.hasPrefix\("sounds\/"\), src\.hasSuffix\("\.m4a"\)/.test(swift) && /abcdefghijklmnopqrstuvwxyz0123456789-/.test(swift) &&
     /Bundle\.main\.url\(forResource: "public", withExtension: nil\)/.test(swift));
  ok("a Stop or a newer start while it decodes wins", /if seq != self\.startSeq \{ call\.resolve\(\["ok": false, "reason": "superseded"\]\); return \}/.test(swift) &&
     /self\.startSeq \+= 1; self\.halt\(\)/.test(swift));
  ok("an older loop of the same sound is cleared away when a new one is written",
     /for f in old where f\.lastPathComponent\.hasPrefix\(id \+ "-"\) && f\.lastPathComponent != dst\.lastPathComponent/.test(swift));
  ok("the build refuses to ship without every recording in the app bundle",
     /ls ios\/App\/App\/public\/sounds\/\*\.m4a/.test(cm) && /recordings are in ios\/App\/App\/public\/sounds/.test(cm));

  /* ---- licences ---- */
  ok("the CC BY 4.0 credits are on the Sounds screen", /alex36917/.test(sndView) && /Luftrum/.test(sndView) && /CC BY 4\.0/.test(sndView));
  ok("SOUND-LICENSES.md names a source for every recording, and the fetch is pinned",
     rec.every((x) => new RegExp("\\| " + x.nm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).test(lic) || lic.includes(x.nm)) &&
     /89a0c289efc2fb3a6c0f302166011fb90798211e/.test(fs.readFileSync(path.join(ROOT, "scripts/fetch-sounds.sh"), "utf8")));
  ok("the notes for 1.13.0 exist", fs.existsSync(path.join(ROOT, "release-notes/1.13.0.txt")) && fs.existsSync(path.join(ROOT, "store/review-notes-1.13.0.txt")));
}

/* ============================================================ */
console.log("\n" + "=".repeat(40));
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
