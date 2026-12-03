import {customElement, query, state} from "lit/decorators.js";
import {css, html, LitElement, nothing} from "lit";

import {load as loadFingerprintJs} from "@fingerprintjs/fingerprintjs";
import {getFingerprint, getFingerprintData} from "@thumbmarkjs/thumbmarkjs";

import "@altshiftab/web_components/button";

import {
    browserHookProbes,
    extensionSignals,
    installIds,
    knownExtension,
    knownInstallIdExtensions,
    knownMessageExtension,
    knownShadowHostExtension,
    runExtensionProbe,
    submitTestLogin,
    watchExtensionMessages,
    watchShadowHosts,
    type ExtensionMessage,
    type ExtensionProbeResult,
    type ShadowHostFinding,
    type HookStatus,
    type KnownExtension,
    type TestLoginForm,
} from "../lib/extension_probe.ts";

const historyStorageKey = "fp-full-history";
const consentStorageKey = "fp-consent";

type ConsentState = "pending" | "granted" | "declined";

// The site enforces `require-trusted-types-for 'script'`. The bundled fingerprinting libraries
// assign plain strings to Trusted Types sinks — FingerprintJS sets innerHTML, and the
// CreepJS-style probe constructs a Worker from a blob: URL — which the enforced CSP blocks
// unless a "default" policy handles those assignments. Install a pass-through default policy;
// it is scoped to this page (the only route that imports this module), so the rest of the site
// keeps full Trusted Types enforcement. The CSP allow-lists the "default" policy name for this.
(() => {
    const trustedTypes = (window as unknown as {
        trustedTypes?: {
            createPolicy(name: string, rules: {
                createHTML: (input: string) => string;
                createScript: (input: string) => string;
                createScriptURL: (input: string) => string;
            }): unknown;
        };
    }).trustedTypes;

    try {
        trustedTypes?.createPolicy("default", {
            createHTML: input => input,
            createScript: input => input,
            createScriptURL: input => input,
        });
    } catch {
        // No Trusted Types support, or a "default" policy already exists — nothing to do.
    }
})();

type SignalMap = Record<string, string>;

interface ProbeHistory {
    loads: number;
    agg: Record<string, string[]>;
    comp: Record<string, string[]>;
}

interface AggregateResult {
    id: string;
    signalCount: string;
    distinct: number;
}

interface SurfaceResult {
    hash: string;
    distinct: number;
}

interface ProbeResult {
    fp: AggregateResult;
    tm: AggregateResult;
    sdk: AggregateResult;
    creep: AggregateResult;
    canvas: SurfaceResult;
    webgl: SurfaceResult;
    audio: SurfaceResult;
    lies: string[];
    trust: number;
    extensions: ExtensionProbeResult;
    loads: number;
    changed: [string, string[]][];
    stable: [string, string][];
    all: [string, string][];
    snapshot: string;
}

type DiffResult =
    | {kind: "error"; message: string}
    | {kind: "identical"; total: number}
    | {kind: "rows"; rows: {key: string; previous: string; current: string}[]};

function cyrb53(str: string, seed = 0): string {
    let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
    for (let i = 0, ch; i < str.length; i++) {
        ch = str.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 2654435761);
        h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function canvasRaw(): string {
    const canvasElement = document.createElement("canvas");
    canvasElement.width = 280;
    canvasElement.height = 60;

    const context = canvasElement.getContext("2d");
    if (!context)
        return "no-canvas";

    context.textBaseline = "top";
    context.font = "16px 'Arial'";
    context.fillStyle = "#f60";
    context.fillRect(10, 10, 120, 30);
    context.fillStyle = "#069";
    context.fillText("Fingerprint \u{1F512} test", 12, 18);
    context.fillStyle = "rgba(102,204,0,0.7)";
    context.fillText("Fingerprint \u{1F512} test", 14, 20);

    return canvasElement.toDataURL();
}

interface WebglResult {
    raw: string;
    vendor: string;
    renderer: string;
    unmaskedVendor: string;
    unmaskedRenderer: string;
}

function webglRaw(): WebglResult {
    const canvasElement = document.createElement("canvas");
    canvasElement.width = 256;
    canvasElement.height = 128;

    const gl = (
        canvasElement.getContext("webgl", {preserveDrawingBuffer: true})
        ?? canvasElement.getContext("experimental-webgl", {preserveDrawingBuffer: true})
    ) as WebGLRenderingContext | null;
    if (!gl)
        return {raw: "no-webgl", vendor: "", renderer: "", unmaskedVendor: "", unmaskedRenderer: ""};

    const vendor = String(gl.getParameter(gl.VENDOR));
    const renderer = String(gl.getParameter(gl.RENDERER));

    // The generic VENDOR/RENDERER above are masked ("Mozilla" / "Mozilla"); the real GPU is
    // exposed via WEBGL_debug_renderer_info, which is exactly what the commercial SDKs read
    // (and what privacy.resistFingerprinting blocks — null here is itself a signal).
    let unmaskedVendor = "";
    let unmaskedRenderer = "";
    const debugRendererInfo = gl.getExtension("WEBGL_debug_renderer_info");
    if (debugRendererInfo) {
        unmaskedVendor = String(gl.getParameter(debugRendererInfo.UNMASKED_VENDOR_WEBGL));
        unmaskedRenderer = String(gl.getParameter(debugRendererInfo.UNMASKED_RENDERER_WEBGL));
    }

    const vertexShaderSource = "attribute vec2 p;varying vec2 v;void main(){v=p;gl_Position=vec4(p,0.,1.);}";
    const fragmentShaderSource = "precision mediump float;varying vec2 v;void main(){gl_FragColor=vec4(v*0.5+0.5,0.4,1.);}";

    function makeShader(type: number, source: string): WebGLShader {
        const shader = gl!.createShader(type)!;
        gl!.shaderSource(shader, source);
        gl!.compileShader(shader);
        return shader;
    }

    const program = gl.createProgram()!;
    gl.attachShader(program, makeShader(gl.VERTEX_SHADER, vertexShaderSource));
    gl.attachShader(program, makeShader(gl.FRAGMENT_SHADER, fragmentShaderSource));
    gl.linkProgram(program);
    gl.useProgram(program);

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-0.7, -0.7, 0.7, -0.7, 0., 0.8]), gl.STATIC_DRAW);

    const positionLocation = gl.getAttribLocation(program, "p");
    gl.enableVertexAttribArray(positionLocation);
    gl.vertexAttribPointer(positionLocation, 2, gl.FLOAT, false, 0, 0);

    gl.clearColor(0.1, 0.2, 0.3, 1.);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    const pixels = new Uint8Array(256 * 128 * 4);
    gl.readPixels(0, 0, 256, 128, gl.RGBA, gl.UNSIGNED_BYTE, pixels);

    let sampled = "";
    for (let i = 0; i < pixels.length; i += 997)
        sampled += pixels[i] + ",";

    const extensions = (gl.getSupportedExtensions() ?? []).join(",");

    return {raw: `${vendor}|${renderer}|${sampled}|${extensions}`, vendor, renderer, unmaskedVendor, unmaskedRenderer};
}

async function audioRaw(): Promise<string> {
    try {
        const OfflineAudioContextConstructor = window.OfflineAudioContext
            ?? (window as unknown as {webkitOfflineAudioContext?: typeof OfflineAudioContext}).webkitOfflineAudioContext;
        if (!OfflineAudioContextConstructor)
            return "no-offline-audio-context";

        const context = new OfflineAudioContextConstructor(1, 44100, 44100);

        const oscillator = context.createOscillator();
        oscillator.type = "triangle";
        oscillator.frequency.value = 10000;

        const compressor = context.createDynamicsCompressor();
        compressor.threshold.value = -50;
        compressor.knee.value = 40;
        compressor.ratio.value = 12;
        compressor.attack.value = 0;
        compressor.release.value = 0.25;

        oscillator.connect(compressor);
        compressor.connect(context.destination);
        oscillator.start(0);

        const renderedBuffer = await context.startRendering();
        const samples = renderedBuffer.getChannelData(0).subarray(4500, 5000);

        let sum = 0;
        for (let i = 0; i < samples.length; i++)
            sum += Math.abs(samples[i]);

        return sum.toString();
    } catch (error) {
        return "err:" + errorMessage(error);
    }
}

// The probes below replicate the collection surface of the commercial anti-fraud /
// bot-management SDKs seen in the wild (Akamai Bot Manager, DataDome, PerimeterX/HUMAN,
// iovation, Forter, Kount). Those SDKs are proprietary and domain-licensed, so rather than
// embedding them we reproduce the specific vectors they read that FingerprintJS / Thumbmark
// do not surface on their own.

async function uaClientHintsRaw(): Promise<string> {
    const uaData = (navigator as Navigator & {
        userAgentData?: {getHighEntropyValues(hints: string[]): Promise<Record<string, unknown>>};
    }).userAgentData;
    if (!uaData)
        return "no-ua-ch";

    try {
        const highEntropy = await uaData.getHighEntropyValues([
            "architecture", "bitness", "model", "platform", "platformVersion",
            "uaFullVersion", "fullVersionList", "wow64",
        ]);
        return JSON.stringify(highEntropy);
    } catch (error) {
        return "err:" + errorMessage(error);
    }
}

function speechVoicesRaw(): Promise<string> {
    if (!("speechSynthesis" in window))
        return Promise.resolve("no-speech-synthesis");

    const synth = window.speechSynthesis;
    const format = (): string | null => {
        const voices = synth.getVoices();
        if (voices.length === 0)
            return null;
        return voices.map(voice => `${voice.name}|${voice.lang}${voice.default ? "|d" : ""}`).join(",");
    };

    return new Promise(resolve => {
        const immediate = format();
        if (immediate !== null) {
            resolve(immediate);
            return;
        }
        synth.addEventListener("voiceschanged", () => {
            const value = format();
            if (value !== null)
                resolve(value);
        }, {once: true});
        setTimeout(() => resolve(format() ?? "empty"), 1000);
    });
}

async function webrtcRaw(): Promise<string> {
    const PeerConnection = window.RTCPeerConnection
        ?? (window as unknown as {webkitRTCPeerConnection?: typeof RTCPeerConnection}).webkitRTCPeerConnection;
    if (!PeerConnection)
        return "no-webrtc";

    return new Promise(resolve => {
        let connection: RTCPeerConnection;
        try {
            connection = new PeerConnection({iceServers: []});
        } catch (error) {
            resolve("err:" + errorMessage(error));
            return;
        }

        const kinds = new Set<string>();
        let settled = false;
        const finish = () => {
            if (settled)
                return;
            settled = true;
            try {
                connection.close();
            } catch {
            }
            resolve(kinds.size ? [...kinds].sort().join(",") : "no-candidates");
        };

        connection.addEventListener("icecandidate", event => {
            const candidate = event.candidate?.candidate;
            if (!candidate) {
                finish();
                return;
            }
            // Record the candidate shape, not the address: a routable IPv4 vs an mDNS ".local"
            // placeholder is the discriminating signal (Firefox obfuscates the host by default).
            const type = / typ (\w+)/.exec(candidate)?.[1] ?? "?";
            const address = candidate.split(" ")[4] ?? "";
            const shape = /\.local$/.test(address)
                ? "mdns"
                : (/^\d+\.\d+\.\d+\.\d+$/.test(address) ? "ipv4" : "other");
            kinds.add(`${type}:${shape}`);
        });

        try {
            connection.createDataChannel("fp");
            connection.createOffer()
                .then(offer => connection.setLocalDescription(offer))
                .catch(() => finish());
        } catch (error) {
            resolve("err:" + errorMessage(error));
            return;
        }

        setTimeout(finish, 1500);
    });
}

async function mediaDevicesRaw(): Promise<string> {
    if (!navigator.mediaDevices?.enumerateDevices)
        return "no-media-devices";
    try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const counts: Record<string, number> = {};
        for (const device of devices)
            counts[device.kind] = (counts[device.kind] ?? 0) + 1;
        return Object.keys(counts).sort().map(kind => `${kind}:${counts[kind]}`).join(",");
    } catch (error) {
        return "err:" + errorMessage(error);
    }
}

async function permissionsRaw(): Promise<string> {
    if (!navigator.permissions?.query)
        return "no-permissions";

    const names = [
        "geolocation", "notifications", "camera", "microphone", "persistent-storage",
        "push", "midi", "clipboard-read", "clipboard-write", "accelerometer", "gyroscope",
    ];

    const states: string[] = [];
    for (const name of names) {
        try {
            const status = await navigator.permissions.query({name: name as PermissionName});
            states.push(`${name}:${status.state}`);
        } catch {
            // A thrown query means the permission name is unsupported — itself a discriminator.
            states.push(`${name}:unsupported`);
        }
    }
    return states.join(",");
}

async function batteryRaw(): Promise<string> {
    const getBattery = (navigator as Navigator & {
        getBattery?: () => Promise<{level: number; charging: boolean}>;
    }).getBattery;
    if (!getBattery)
        return "no-battery";
    try {
        const battery = await getBattery.call(navigator);
        return `level=${battery.level} charging=${battery.charging}`;
    } catch (error) {
        return "err:" + errorMessage(error);
    }
}

async function storageQuotaRaw(): Promise<string> {
    if (!navigator.storage?.estimate)
        return "no-storage-estimate";
    try {
        const estimate = await navigator.storage.estimate();
        const quotaGiB = Math.round(((estimate.quota ?? 0) / (1024 ** 3)) * 10) / 10;
        return `quotaGiB≈${quotaGiB}`;
    } catch (error) {
        return "err:" + errorMessage(error);
    }
}

function networkInfoRaw(): string {
    const connection = (navigator as Navigator & {
        connection?: {effectiveType?: string; type?: string; saveData?: boolean};
    }).connection;
    if (!connection)
        return "no-connection";
    // downlink / rtt fluctuate every load, so only the stable descriptors feed the fingerprint.
    return `effectiveType=${connection.effectiveType ?? "?"} type=${connection.type ?? "?"} saveData=${connection.saveData ?? false}`;
}

function localePreferencesRaw(): string {
    const parts: string[] = [];
    try {
        const dateTime = Intl.DateTimeFormat().resolvedOptions() as Intl.ResolvedDateTimeFormatOptions & {hourCycle?: string};
        parts.push(`locale=${dateTime.locale}`, `calendar=${dateTime.calendar}`, `numbering=${dateTime.numberingSystem}`, `hourCycle=${dateTime.hourCycle ?? "?"}`);
    } catch {
    }
    try {
        const locale = new Intl.Locale(navigator.language) as Intl.Locale & {
            getWeekInfo?: () => {firstDay?: number};
            weekInfo?: {firstDay?: number};
        };
        const weekInfo = locale.getWeekInfo?.() ?? locale.weekInfo;
        if (weekInfo?.firstDay !== undefined)
            parts.push(`firstDay=${weekInfo.firstDay}`);
    } catch {
    }
    return parts.join(" ");
}

function screenGeometryRaw(): string {
    const s = screen as Screen & {availLeft?: number; availTop?: number};
    const orientation = s.orientation?.type ?? "?";
    // outer-minus-inner exposes browser chrome (toolbar) height; avail* exposes the OS taskbar/dock.
    const chromeHeight = Math.max(0, outerHeight - innerHeight);
    const chromeWidth = Math.max(0, outerWidth - innerWidth);
    return `orientation=${orientation} avail=${s.availWidth}x${s.availHeight} availOffset=${s.availLeft ?? 0},${s.availTop ?? 0} chrome=${chromeWidth}x${chromeHeight} depth=${s.colorDepth}/${s.pixelDepth}`;
}

function privacyFlagsRaw(): string {
    const n = navigator as Navigator & {
        globalPrivacyControl?: boolean;
        oscpu?: string;
        pdfViewerEnabled?: boolean;
        webdriver?: boolean;
    };
    return [
        `gpc=${n.globalPrivacyControl ?? "unset"}`,
        `dnt=${n.doNotTrack ?? "unset"}`,
        `cookies=${n.cookieEnabled}`,
        `pdfViewer=${n.pdfViewerEnabled ?? "?"}`,
        `oscpu=${n.oscpu ?? "?"}`,
        `productSub=${n.productSub}`,
        `webdriver=${n.webdriver ?? false}`,
    ].join(" ");
}

// ---- CreepJS-style trust / lie detection ----
// A scoped re-implementation of CreepJS's method (worker-vs-main mismatch, native-function
// integrity, automation / consistency tells) rather than a vendored copy of the upstream
// research app, per this repo's minimal-dependency convention.

interface WorkerFingerprint {
    userAgent: string;
    hardwareConcurrency: number;
    platform: string;
    languages: string;
    timezone: string;
    canvas: string;
}

function workerFingerprintRaw(): Promise<WorkerFingerprint | string> {
    if (!("Worker" in window))
        return Promise.resolve("no-worker");

    // Computed in a separate JS realm; spoofing extensions that only patch the main thread
    // (and Firefox RFP) leave the worker's values inconsistent with the page's.
    const workerSource = `
        self.onmessage = async () => {
            const n = self.navigator;
            const result = {
                userAgent: n.userAgent,
                hardwareConcurrency: n.hardwareConcurrency,
                platform: n.platform || "",
                languages: (n.languages || []).join(","),
                timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "",
                canvas: "unavailable",
            };
            try {
                const canvas = new OffscreenCanvas(200, 40);
                const context = canvas.getContext("2d");
                context.textBaseline = "top";
                context.font = "14px 'Arial'";
                context.fillStyle = "#069";
                context.fillText("worker \\u{1F512}", 2, 2);
                const bytes = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
                let hash = 0;
                for (let i = 0; i < bytes.length; i++)
                    hash = (hash * 31 + bytes[i]) >>> 0;
                result.canvas = hash.toString(16);
            } catch (error) {
                result.canvas = "err";
            }
            self.postMessage(result);
        };
    `;

    return new Promise(resolve => {
        let worker: Worker;
        let url: string;
        try {
            url = URL.createObjectURL(new Blob([workerSource], {type: "text/javascript"}));
            worker = new Worker(url);
        } catch (error) {
            resolve("blocked:" + errorMessage(error));
            return;
        }

        const cleanup = () => {
            try {
                worker.terminate();
            } catch {
            }
            try {
                URL.revokeObjectURL(url);
            } catch {
            }
        };

        worker.addEventListener("message", event => {
            cleanup();
            resolve(event.data as WorkerFingerprint);
        });
        worker.addEventListener("error", event => {
            cleanup();
            resolve("worker-error:" + (event.message || "unknown"));
        });
        worker.postMessage(null);
        setTimeout(() => {
            cleanup();
            resolve("timeout");
        }, 2000);
    });
}

interface CreepResult {
    lies: string[];
    trust: number;
    signals: SignalMap;
}

async function creepProbe(): Promise<CreepResult> {
    const lies: string[] = [];
    const signals: SignalMap = {};
    const n = navigator as Navigator & {webdriver?: boolean};

    signals["automation.webdriver"] = String(n.webdriver ?? false);
    if (n.webdriver)
        lies.push("navigator.webdriver=true");

    const hasWindowChrome = "chrome" in window;
    signals["automation.windowChrome"] = String(hasWindowChrome);
    if (/ Chrome\//.test(n.userAgent) && !hasWindowChrome)
        lies.push("UA claims Chrome but window.chrome is absent");

    const platform = n.platform ?? "";
    signals["consistency.platform"] = platform;
    if (platform !== "" && /Windows/.test(n.userAgent) !== /Win/.test(platform))
        lies.push(`UA/platform mismatch (platform=${platform})`);

    try {
        const permissionState = (await navigator.permissions.query({name: "notifications" as PermissionName})).state;
        const apiState = typeof Notification !== "undefined" ? Notification.permission : "n/a";
        signals["consistency.notifications"] = `perm=${permissionState} api=${apiState}`;
        if (permissionState === "denied" && apiState === "default")
            lies.push("notifications: Permissions=denied but Notification=default (headless tell)");
    } catch {
    }

    const nativeChecks: [string, () => unknown][] = [
        ["canvas.toDataURL", () => HTMLCanvasElement.prototype.toDataURL],
        ["webgl.getParameter", () => WebGLRenderingContext.prototype.getParameter],
        ["permissions.query", () => Permissions.prototype.query],
    ];
    const tampered: string[] = [];
    for (const [name, getter] of nativeChecks) {
        try {
            const value = getter();
            if (typeof value === "function" && !/\{\s*\[native code]\s*}/.test(Function.prototype.toString.call(value)))
                tampered.push(name);
        } catch {
            tampered.push(`${name}:throws`);
        }
    }
    signals["integrity.nativeFunctions"] = tampered.length ? `tampered:${tampered.join(",")}` : "all-native";
    if (tampered.length)
        lies.push(`non-native functions: ${tampered.join(",")}`);

    const workerFingerprint = await workerFingerprintRaw();
    if (typeof workerFingerprint === "string") {
        signals["worker.status"] = workerFingerprint;
    } else {
        const mainTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        signals["worker.userAgent"] = workerFingerprint.userAgent === n.userAgent
            ? "match"
            : `MISMATCH (${token(workerFingerprint.userAgent)})`;
        signals["worker.hardwareConcurrency"] = String(workerFingerprint.hardwareConcurrency) === String(n.hardwareConcurrency)
            ? "match"
            : `MISMATCH (${workerFingerprint.hardwareConcurrency} vs ${n.hardwareConcurrency})`;
        signals["worker.timezone"] = workerFingerprint.timezone === mainTimezone
            ? "match"
            : `MISMATCH (${workerFingerprint.timezone} vs ${mainTimezone})`;
        signals["worker.canvasHash"] = workerFingerprint.canvas;

        if (workerFingerprint.userAgent && workerFingerprint.userAgent !== n.userAgent)
            lies.push("worker userAgent ≠ main");
        if (String(workerFingerprint.hardwareConcurrency) !== String(n.hardwareConcurrency))
            lies.push("worker hardwareConcurrency ≠ main");
        if (workerFingerprint.timezone && workerFingerprint.timezone !== mainTimezone)
            lies.push("worker timezone ≠ main");
    }

    const trust = Math.max(0, 100 - lies.length * 20);
    signals["trust.score"] = String(trust);
    signals["trust.lies"] = lies.length ? lies.join(" | ") : "none";

    return {lies, trust, signals};
}

function identity(webgl: WebglResult): SignalMap {
    const n = navigator;
    const s = screen;
    return {
        userAgent: n.userAgent,
        platform: n.platform,
        languages: (n.languages ?? []).join(",") + " (language=" + n.language + ")",
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone + " (offset " + new Date().getTimezoneOffset() + ")",
        screen: `${s.width}x${s.height} avail ${s.availWidth}x${s.availHeight} depth ${s.colorDepth}`,
        windowInner: `${innerWidth}x${innerHeight} dpr ${devicePixelRatio}`,
        hardwareConcurrency: String(n.hardwareConcurrency),
        deviceMemory: String((n as unknown as {deviceMemory?: number}).deviceMemory),
        maxTouchPoints: String(n.maxTouchPoints),
        webglVendorRenderer: webgl.vendor || webgl.renderer ? `${webgl.vendor} / ${webgl.renderer}` : "?",
        webglUnmasked: webgl.unmaskedVendor || webgl.unmaskedRenderer
            ? `${webgl.unmaskedVendor} / ${webgl.unmaskedRenderer}`
            : "(masked/blocked)",
    };
}

function token(value: unknown): string {
    const stringValue = String(value);
    return stringValue.length > 256 ? `#${cyrb53(stringValue)} (len ${stringValue.length})` : stringValue;
}

function flatten(value: unknown, prefix: string, out: SignalMap): SignalMap {
    if (value === null || value === undefined) {
        out[prefix] = `(${String(value)})`;
        return out;
    }

    const valueType = typeof value;
    if (valueType === "string" || valueType === "number" || valueType === "boolean") {
        out[prefix] = token(value);
        return out;
    }

    if (Array.isArray(value)) {
        if (value.every(element => element === null || ["string", "number", "boolean"].includes(typeof element)))
            out[prefix] = token(value.join("|"));
        else
            value.forEach((element, index) => flatten(element, `${prefix}[${index}]`, out));
        return out;
    }

    if (valueType === "object") {
        const objectValue = value as Record<string, unknown>;
        if ("value" in objectValue && "duration" in objectValue)
            return flatten(objectValue.value, prefix, out);

        const keys = Object.keys(objectValue);
        if (keys.length === 0) {
            out[prefix] = "{}";
            return out;
        }

        for (const key of keys)
            flatten(objectValue[key], `${prefix}.${key}`, out);
        return out;
    }

    out[prefix] = token(String(value));
    return out;
}

function loadHistory(): ProbeHistory {
    let history: unknown;
    try {
        history = JSON.parse(localStorage.getItem(historyStorageKey) ?? "");
    } catch {
    }

    const historyObject = (history && typeof history === "object" ? history : {}) as Partial<ProbeHistory>;
    return {
        loads: historyObject.loads ?? 0,
        agg: historyObject.agg ?? {},
        comp: historyObject.comp ?? {},
    };
}

function saveHistory(history: ProbeHistory): void {
    try {
        localStorage.setItem(historyStorageKey, JSON.stringify(history));
    } catch {
    }
}

function readStoredConsent(): string | null {
    try {
        return localStorage.getItem(consentStorageKey);
    } catch {
        return null;
    }
}

function storeConsent(): void {
    try {
        localStorage.setItem(consentStorageKey, "granted");
    } catch {
    }
}

function addDistinct(values: string[], value: string): number {
    if (value != null && !values.includes(value))
        values.push(value);
    return values.length;
}

function distinctTag(count: number): string {
    return count === 1 ? "1 — stable" : `${count} — CHANGING`;
}

function namedAddresses(addresses: string[]): string {
    return addresses.map(address => {
        const extension = knownExtension(address);
        return extension ? `${address} (${extension.name})` : address;
    }).join(" ");
}

function describeMessages(messages: ExtensionMessage[]): string {
    const distinct = [...new Map(messages.map(message => [`${message.origin} ${message.command}`, message])).values()];
    return distinct.map(({origin, command}) => {
        const extension = knownMessageExtension(command);
        return `${origin}${command ? ` (“${command}”${extension ? `, ${extension.name}` : ""})` : ""}`;
    }).join(" ");
}

function describeShadowHosts(findings: ShadowHostFinding[]): string {
    const distinct = [...new Map(findings.flatMap(({host, addresses}) => addresses.map(address => [`${host} ${address}`, {host, address}] as const))).values()];
    return distinct.map(({host, address}) => {
        const extension = knownShadowHostExtension(host);
        return `${address} (in <${host}>${extension ? `, ${extension.name}` : ""})`;
    }).join(" ");
}

// A login form in the component's light DOM, shown through its "login-check" slot: password managers look for forms in the document, not inside a shadow root.
function createTestLoginForm(host: HTMLElement): TestLoginForm {
    const form = document.createElement("form");
    form.slot = "login-check";
    form.method = "post";
    form.addEventListener("submit", event => event.preventDefault());
    const username = Object.assign(document.createElement("input"), {type: "email", name: "username", autocomplete: "username", placeholder: "Made-up user name"});
    const password = Object.assign(document.createElement("input"), {type: "password", name: "password", autocomplete: "current-password", placeholder: "Made-up password"});
    const submit = Object.assign(document.createElement("button"), {type: "submit", textContent: "Log in"});
    form.append(username, password, submit);
    host.append(form);
    return {form, username, password};
}

const sleep = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds));

type LoginCheck =
    | {state: "idle"}
    | {state: "running"}
    | {state: "failed"; reason: string}
    | {state: "done"; messages: ExtensionMessage[]; shadowHosts: ShadowHostFinding[]};

// Where the save-prompt check posts its empty request; see the backend's fingerprint_endpoints.go.
const loginCheckPath = "/fingerprint/login-check";

async function postLoginCheck(): Promise<void> {
    const response = await fetch(loginCheckPath, {method: "POST"});
    if (!response.ok)
        throw new Error(`this site answered ${response.status}`);
}

const hookStatusLabels: Record<HookStatus, string> = {
    unread: "argument not read — inconclusive",
    clean: "no extension code in the call path",
    hidden: "replaced by an extension (the browser hides which)",
    exposed: "replaced by an extension that reveals its address",
};

@customElement("fingerprint-content")
export default class FingerprintContent extends LitElement {
    @state()
    private _result: ProbeResult | null = null;

    @state()
    private _consent: ConsentState = readStoredConsent() === "granted" ? "granted" : "pending";

    @state()
    private _diff: DiffResult | null = null;

    @state()
    private _extensionMessages: ExtensionMessage[] = [];

    @state()
    private _shadowHostFindings: ShadowHostFinding[] = [];

    @state()
    private _loginCheck: LoginCheck = {state: "idle"};

    private _stopWatchingMessages: (() => void) | null = null;

    private _stopWatchingShadowHosts: (() => void) | null = null;

    private _testLogin: TestLoginForm | null = null;

    @query(".snapshot-input")
    private _snapshotInputTextarea!: HTMLTextAreaElement;

    @query(".consent-dialog")
    private _consentDialog!: HTMLDialogElement;

    @query(".remember-input")
    private _rememberInput!: HTMLInputElement;

    private _currentMap: SignalMap = {};

    static styles = css`
        :host {
            --main-color: var(--altshift-main-color);
            --text-color: var(--altshift-text-color);
            --border-width: var(--altshift-border-width);
            --border-color: var(--altshift-border-color);
            --highlight-color: var(--altshift-orange);

            display: flex;
            flex-direction: column;
            gap: 1rem;

            h1 {
                margin: 0;
            }

            h2 {
                margin: 1rem 0 0;
            }

            table {
                border-collapse: collapse;
                width: 100%;
            }

            td, th {
                border: var(--border-width) solid var(--border-color);
                padding: 0.35rem 0.5rem;
                text-align: left;
                vertical-align: top;
                word-break: break-all;
            }

            td {
                font-family: monospace;
            }

            .hash {
                font-weight: bold;
            }

            .changed {
                color: var(--highlight-color);
                font-weight: bold;
            }

            .key {
                white-space: nowrap;
            }

            a {
                color: var(--text-color);
            }

            details > summary {
                cursor: pointer;
            }

            altshift-button {
                width: fit-content;
                --altshift-text-box-font-size: 1rem;
                --altshift-text-box-padding: 0.375rem 1rem;
            }

            textarea {
                width: 100%;
                box-sizing: border-box;
                height: 6rem;
                resize: vertical;
                background-color: var(--main-color);
                color: var(--text-color);
                padding: 0.5rem 1rem;
                border: var(--border-width) solid var(--border-color);
                font-family: monospace;

                &:focus-visible {
                    outline: var(--text-color) solid calc(0.5 * var(--border-width));
                }
            }

        }

        dialog.consent-dialog {
            max-width: 34rem;
            width: calc(100% - 2rem);
            background-color: var(--main-color);
            color: var(--text-color);
            border: var(--border-width) solid var(--border-color);
            padding: 1.25rem 1.5rem;
        }

        dialog.consent-dialog::backdrop {
            background-color: rgba(0, 0, 0, 0.55);
        }

        dialog.consent-dialog h2 {
            margin: 0 0 0.75rem;
        }

        dialog.consent-dialog p {
            margin: 0 0 0.75rem;
            line-height: 1.5;
        }

        dialog.consent-dialog ul {
            margin: 0 0 0.75rem;
            padding-left: 1.25rem;
            line-height: 1.5;
        }

        dialog.consent-dialog code {
            font-family: monospace;
        }

        .consent-remember {
            display: flex;
            align-items: center;
            gap: 0.5rem;
            margin: 0.5rem 0 1.25rem;
            cursor: pointer;
        }

        .consent-actions {
            display: flex;
            flex-wrap: wrap;
            gap: 0.75rem;
            justify-content: flex-end;
        }

        .consent-actions altshift-button {
            width: fit-content;
        }

        .loads-row {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 1rem;
        }

        .loads-row p {
            margin: 0;
        }

        ::slotted(form) {
            display: flex;
            flex-wrap: wrap;
            gap: 0.5rem;
            margin-block: 0.5rem;
        }
    `;

    firstUpdated() {
        if (this._consent === "granted")
            this._runProbe();
    }

    updated() {
        const dialog = this._consentDialog;
        if (!dialog)
            return;
        if (this._consent === "pending") {
            if (!dialog.open)
                dialog.showModal();
        } else if (dialog.open) {
            dialog.close();
        }
    }

    disconnectedCallback() {
        super.disconnectedCallback();
        this._stopWatchingMessages?.();
        this._stopWatchingMessages = null;
        this._stopWatchingShadowHosts?.();
        this._stopWatchingShadowHosts = null;
    }

    private _runProbe(): void {
        this._stopWatchingMessages ??= watchExtensionMessages(window, message => {
            this._extensionMessages = [...this._extensionMessages, message];
        });
        this._stopWatchingShadowHosts ??= watchShadowHosts(customElements, HTMLElement, finding => {
            this._shadowHostFindings = [...this._shadowHostFindings, finding];
        });
        this._probe().catch((error: unknown) => {
            throw new Error(`The fingerprint probe failed: ${errorMessage(error)}`);
        });
    }

    private _approve = () => {
        if (this._rememberInput?.checked)
            storeConsent();
        this._consent = "granted";
        this._runProbe();
    };

    private _decline = () => {
        // Declining reads nothing and writes nothing to the device.
        this._consent = "declined";
    };

    // Submits a made-up login the way any page's script could, and collects what extension frames tell the page meanwhile.
    private _checkLoginPrompt = async () => {
        if (this._loginCheck.state === "running")
            return;
        this._loginCheck = {state: "running"};
        const before = this._extensionMessages.length;
        const shadowHostsBefore = this._shadowHostFindings.length;
        try {
            if (!this._testLogin) {
                this._testLogin = createTestLoginForm(this);
                await sleep(1500); // password managers find a new form when they next scan the page
            }
            await submitTestLogin(this._testLogin, {username: "fingerprint-check@example.invalid", password: `made-up-${crypto.randomUUID()}`}, postLoginCheck);
            await sleep(5000);
            this._loginCheck = {state: "done", messages: this._extensionMessages.slice(before), shadowHosts: this._shadowHostFindings.slice(shadowHostsBefore)};
        } catch (error) {
            this._loginCheck = {state: "failed", reason: errorMessage(error)};
        }
    };

    private _reconsider = () => {
        this._consent = "pending";
    };

    private _onConsentCancel = () => {
        // Escape / programmatic cancel counts as declining: nothing runs, nothing is stored.
        this._consent = "declined";
    };

    private async _probe(): Promise<void> {
        const currentMap: SignalMap = {};

        const canvasString = canvasRaw();
        const canvasHash = cyrb53(canvasString);

        const webgl = webglRaw();
        const webglHash = cyrb53(webgl.raw);

        const audioString = await audioRaw();
        const audioHash = cyrb53(audioString);

        let fpId = "(lib failed)";
        let fpSignalCount = "?";
        try {
            const agent = await loadFingerprintJs();
            const result = await agent.get();
            fpId = result.visitorId;

            const components = result.components as Record<string, {value?: unknown; error?: unknown}>;
            fpSignalCount = String(Object.keys(components).length);
            for (const [key, component] of Object.entries(components)) {
                if (component && "value" in component)
                    flatten(component.value, `fp.${key}`, currentMap);
                else if (component && component.error) {
                    const componentError = component.error as {message?: unknown};
                    currentMap[`fp.${key}.error`] = token(String(componentError.message ?? component.error));
                }
            }
        } catch (error) {
            fpId = "err:" + errorMessage(error);
        }

        let tmId = "(lib failed)";
        let tmSignalCount = "?";
        try {
            tmId = await getFingerprint();

            const thumbmarkMap: SignalMap = {};
            flatten(await getFingerprintData(), "tm", thumbmarkMap);
            Object.assign(currentMap, thumbmarkMap);
            tmSignalCount = String(Object.keys(thumbmarkMap).length);
        } catch (error) {
            tmId = "err:" + errorMessage(error);
        }

        currentMap["surface.canvas"] = `#${canvasHash} (dataURL len ${canvasString.length})`;
        currentMap["surface.webgl"] = `#${webglHash} | ${webgl.vendor} / ${webgl.renderer}`;
        currentMap["surface.audio"] = audioString;

        for (const [key, value] of Object.entries(identity(webgl)))
            currentMap[`id.${key}`] = token(value);

        const [uaClientHints, speechVoices, webrtc, mediaDevices, permissionStates, battery, storageQuota] =
            await Promise.all([
                uaClientHintsRaw(),
                speechVoicesRaw(),
                webrtcRaw(),
                mediaDevicesRaw(),
                permissionsRaw(),
                batteryRaw(),
                storageQuotaRaw(),
            ]);
        const creep = await creepProbe();
        const extensions = await runExtensionProbe(
            browserHookProbes(),
            document,
            performance.getEntriesByType("resource").map(entry => entry.name),
        );

        const sdkSignals: SignalMap = {
            webglUnmasked: webgl.unmaskedVendor || webgl.unmaskedRenderer
                ? `${webgl.unmaskedVendor} / ${webgl.unmaskedRenderer}`
                : "(masked/blocked)",
            uaClientHints: token(uaClientHints),
            speechVoices: token(speechVoices),
            webrtc,
            mediaDevices,
            permissions: token(permissionStates),
            battery,
            storageQuota,
            network: networkInfoRaw(),
            locale: localePreferencesRaw(),
            screenGeometry: screenGeometryRaw(),
            privacyFlags: privacyFlagsRaw(),
            canvas: `#${canvasHash}`,
            audio: `#${audioHash}`,
        };
        for (const [key, value] of Object.entries(sdkSignals))
            currentMap[`sdk.${key}`] = value;
        for (const [key, value] of Object.entries(creep.signals))
            currentMap[`creep.${key}`] = value;
        for (const [key, value] of Object.entries(extensionSignals(extensions)))
            currentMap[`ext.${key}`] = token(value);

        const canonical = (map: SignalMap): string =>
            Object.keys(map).sort().map(key => `${key}=${map[key]}`).join("~");
        const sdkId = cyrb53(canonical(sdkSignals));
        const sdkSignalCount = String(Object.keys(sdkSignals).length);
        const creepId = cyrb53(canonical(creep.signals));
        const creepSignalCount = String(Object.keys(creep.signals).length);

        const history = loadHistory();
        history.loads++;

        for (const aggregateKey of ["fp", "tm", "sdk", "creep", "canvas", "webgl", "audio"])
            history.agg[aggregateKey] = history.agg[aggregateKey] ?? [];

        const fpDistinct = addDistinct(history.agg.fp, fpId);
        const tmDistinct = addDistinct(history.agg.tm, tmId);
        const sdkDistinct = addDistinct(history.agg.sdk, sdkId);
        const creepDistinct = addDistinct(history.agg.creep, creepId);
        const canvasDistinct = addDistinct(history.agg.canvas, canvasHash);
        const webglDistinct = addDistinct(history.agg.webgl, webglHash);
        const audioDistinct = addDistinct(history.agg.audio, audioHash);

        for (const [key, value] of Object.entries(currentMap)) {
            history.comp[key] = history.comp[key] ?? [];
            if (!history.comp[key].includes(value))
                history.comp[key].push(value);
        }

        saveHistory(history);

        const changed: [string, string[]][] = Object.keys(history.comp)
            .filter(key => history.comp[key].length > 1)
            .sort()
            .map(key => [key, history.comp[key]]);

        const stable: [string, string][] = Object.keys(currentMap)
            .filter(key => !(history.comp[key] && history.comp[key].length > 1))
            .sort()
            .map(key => [key, currentMap[key]]);

        const all: [string, string][] = Object.keys(currentMap).sort().map(key => [key, currentMap[key]]);

        this._currentMap = currentMap;
        this._result = {
            fp: {id: fpId, signalCount: fpSignalCount, distinct: fpDistinct},
            tm: {id: tmId, signalCount: tmSignalCount, distinct: tmDistinct},
            sdk: {id: sdkId, signalCount: sdkSignalCount, distinct: sdkDistinct},
            creep: {id: creepId, signalCount: creepSignalCount, distinct: creepDistinct},
            canvas: {hash: canvasHash, distinct: canvasDistinct},
            webgl: {hash: webglHash, distinct: webglDistinct},
            audio: {hash: audioHash, distinct: audioDistinct},
            lies: creep.lies,
            trust: creep.trust,
            extensions,
            loads: history.loads,
            changed,
            stable,
            all,
            snapshot: JSON.stringify(currentMap, Object.keys(currentMap).sort(), 0),
        };
    }

    private _reset = () => {
        localStorage.removeItem(historyStorageKey);
        localStorage.removeItem(consentStorageKey);
        location.reload();
    };

    private _copySnapshot = async () => {
        const snapshot = this._result?.snapshot;
        if (!snapshot)
            return;

        try {
            await navigator.clipboard.writeText(snapshot);
        } catch {
        }
    };

    private _diffSnapshots = () => {
        let previous: unknown;
        try {
            previous = JSON.parse(this._snapshotInputTextarea.value);
        } catch {
            this._diff = {kind: "error", message: "✗ pasted text is not valid snapshot JSON"};
            return;
        }

        if (!previous || typeof previous !== "object") {
            this._diff = {kind: "error", message: "✗ pasted text is not valid snapshot JSON"};
            return;
        }

        const previousMap = previous as SignalMap;
        const currentMap = this._currentMap;

        const keys = new Set([...Object.keys(previousMap), ...Object.keys(currentMap)]);
        const changedKeys = [...keys].sort().filter(key => previousMap[key] !== currentMap[key]);

        if (changedKeys.length === 0) {
            this._diff = {kind: "identical", total: Object.keys(currentMap).length};
            return;
        }

        this._diff = {
            kind: "rows",
            rows: changedKeys.map(key => ({
                key,
                previous: key in previousMap ? previousMap[key] : "(absent)",
                current: key in currentMap ? currentMap[key] : "(absent)",
            })),
        };
    };

    private _renderContributingParameters(libraryName: string, prefix: string) {
        const result = this._result;
        if (!result)
            return nothing;

        const parameters = result.all.filter(([key]) => key.startsWith(prefix));
        return html`
            <details>
                <summary>${libraryName} parameters (${parameters.length})</summary>
                <table>
                    <tr><th>Parameter</th><th>Value (this load)</th></tr>
                    ${parameters.map(([key, value]) => html`
                        <tr>
                            <td class="key">${key.slice(prefix.length)}</td>
                            <td>${value}</td>
                        </tr>
                    `)}
                </table>
            </details>
        `;
    }

    private _renderExtensions() {
        const extensions = this._result?.extensions;
        const messages = this._extensionMessages;
        const messageOrigins = messages.map(message => message.origin);
        const shadowHosts = this._shadowHostFindings;
        const shadowHostAddresses = shadowHosts.flatMap(finding => finding.addresses);
        const ids = [...new Set([...(extensions?.installIds ?? []), ...installIds([...messageOrigins, ...shadowHostAddresses])])];
        const exposedElsewhere = [...(extensions?.hooks.flatMap(hook => hook.addresses) ?? []), ...(extensions?.documentAddresses ?? []), ...messageOrigins, ...shadowHostAddresses]
            .filter(address => !address.startsWith("moz-extension://"));
        const known = new Set<KnownExtension>(extensions ? knownInstallIdExtensions(extensions) : []);
        for (const message of messages) {
            const extension = message.origin.startsWith("moz-extension://") ? knownMessageExtension(message.command) : null;
            if (extension)
                known.add(extension);
        }
        for (const finding of shadowHosts) {
            const extension = finding.addresses.some(address => address.startsWith("moz-extension://")) ? knownShadowHostExtension(finding.host) : null;
            if (extension)
                known.add(extension);
        }

        let verdict: unknown = "…";
        if (ids.length > 0)
            verdict = html`
                <p class="changed">
                    Extension ID${ids.length > 1 ? "s" : ""} unique to this installation:
                    ${ids.join(", ")}. Every site can read the same value, so it identifies
                    this browser across sites, VPNs and cleared cookies, until the extension is reinstalled.
                </p>
            `;
        else if (exposedElsewhere.length > 0)
            verdict = html`<p>Extensions reveal their address, which names the extension but is shared by all its users.</p>`;
        else if (extensions)
            verdict = html`<p class="stable">No extension revealed its address to this page.</p>`;

        return html`
            <h2>Extensions that reveal themselves</h2>
            <p>
                Firefox names each installed extension by a random ID it keeps until the extension is reinstalled.
                An extension that puts its own address into a page — in an element, even one it hides in a
                closed shadow root, in the stack of a function it has replaced, or as the sender of a message — hands
                that ID to every site. Chrome uses one ID per extension, so
                there the address only says which extension is installed.
            </p>
            ${verdict}
            ${[...known].map(extension => html`
                <p>
                    <strong>${extension.name}:</strong> ${extension.fix}
                    ${extension.issue ? html`<a href=${extension.issue} rel="noreferrer">${extension.name}’s issue</a> tracks a fix.` : nothing}
                </p>
            `)}
            <table>
                <tr><th>Probe</th><th>Result</th></tr>
                ${extensions?.hooks.map(hook => html`
                    <tr>
                        <td class="key">${hook.name}</td>
                        <td class=${hook.status === "exposed" || hook.status === "hidden" ? "changed" : ""}>
                            ${hookStatusLabels[hook.status]}${hook.addresses.length ? html`<br>${namedAddresses(hook.addresses)}` : nothing}
                        </td>
                    </tr>
                `) ?? nothing}
                <tr>
                    <td class="key">Page elements and loaded resources</td>
                    <td class=${extensions?.documentAddresses.length ? "changed" : ""}>
                        ${extensions ? (namedAddresses(extensions.documentAddresses) || "no extension addresses") : "…"}
                    </td>
                </tr>
                <tr>
                    <td class="key">Messages from extension frames</td>
                    <td class=${messages.length ? "changed" : ""}>${describeMessages(messages) || "none so far"}</td>
                </tr>
                <tr>
                    <td class="key">Closed shadow roots in elements the page defined first</td>
                    <td class=${shadowHosts.length ? "changed" : ""}>${describeShadowHosts(shadowHosts) || "none so far"}</td>
                </tr>
            </table>
            ${this._renderLoginCheck()}
        `;
    }

    private _renderLoginCheck() {
        const check = this._loginCheck;
        let outcome: unknown = nothing;
        if (check.state === "running")
            outcome = html`<p>Submitted; waiting for a password manager’s prompt…</p>`;
        else if (check.state === "failed")
            outcome = html`
                <p>
                    The check did not finish (${check.reason}), so a password manager may have had nothing to react
                    to. Try again.
                </p>
            `;
        else if (check.state === "done" && (check.messages.length > 0 || check.shadowHosts.length > 0))
            outcome = html`
                <p class="changed">
                    While its prompt opened, the page read the extension’s address.
                    ${check.messages.length > 0 ? html`An extension frame sent it in a message: ${describeMessages(check.messages)}.` : nothing}
                    ${check.shadowHosts.length > 0 ? html`The prompt sat in an element whose name the page had defined first, so the page opened its closed shadow root: ${describeShadowHosts(check.shadowHosts)}.` : nothing}
                    The page did nothing a script on any site could not: it filled in and submitted the form itself.
                </p>
            `;
        else if (check.state === "done")
            outcome = html`
                <p class="stable">
                    The page read no extension address. Either no password manager offered to save the login, or its
                    prompt keeps its address to itself.
                </p>
            `;

        return html`
            <h3>A password manager’s save prompt</h3>
            <p>
                Some password managers open their offer to save a login as a frame from the extension. That frame can
                tell the page the extension’s address as it opens, and the element holding it can let the page look
                inside, however closed its shadow root. The button fills in a made-up login and submits
                it, as any page’s own script could. The page cancels the submission, and then sends this site an empty
                request, as a single-page app’s login would: Bitwarden offers to save only once one succeeds. The
                made-up login is sent nowhere. If your password manager offers to save it, dismiss the offer.
            </p>
            <slot name="login-check"></slot>
            <altshift-button type="button" ?disabled=${check.state === "running"} @click=${this._checkLoginPrompt}>
                Submit a made-up login
            </altshift-button>
            ${outcome}
        `;
    }

    private _renderDiff() {
        const diff = this._diff;
        if (!diff)
            return nothing;

        switch (diff.kind) {
            case "error":
                return html`<table><tr><td colspan="3" class="changed">${diff.message}</td></tr></table>`;
            case "identical":
                return html`
                    <table>
                        <tr><th>Signal</th><th>Previous snapshot</th><th>This load</th></tr>
                        <tr><td colspan="3" class="stable">✓ identical — all ${diff.total} signals match; fingerprint is STABLE across these two snapshots</td></tr>
                    </table>
                `;
            case "rows":
                return html`
                    <table>
                        <tr><th>Signal</th><th>Previous snapshot</th><th>This load</th></tr>
                        ${diff.rows.map(row => html`
                            <tr>
                                <td class="key">${row.key}</td>
                                <td>${row.previous}</td>
                                <td class="changed">${row.current}</td>
                            </tr>
                        `)}
                        <tr><td colspan="3" class="changed">${diff.rows.length} signal(s) changed between the two sessions</td></tr>
                    </table>
                `;
        }
    }

    private _renderConsentDialog() {
        return html`
            <dialog class="consent-dialog" @cancel=${this._onConsentCancel}>
                <h2>Before this page reads your device</h2>
                <p>
                    This tool demonstrates browser fingerprinting. If you approve, it will actively
                    read identifying signals from this device, for example:
                </p>
                <ul>
                    <li>Canvas, WebGL (including the unmasked GPU) and AudioContext rendering</li>
                    <li>WebRTC candidates, media devices and installed speech voices</li>
                    <li>User-Agent client hints, screen geometry, locale, permissions, battery and storage estimates</li>
                    <li>
                        Whether browser extensions have replaced common functions, among them the passkey API
                        (called with a request that cancels itself, so no prompt appears), and the extension
                        addresses they reveal — which in Firefox are unique to your installation — including in
                        messages their frames send this page and in elements they create under a name this page
                        defined first. Only if you press its button, the page also submits a
                        made-up login, to see whether a password manager’s save prompt does the same; it then sends
                        this site an empty request, which carries nothing from the form or the device.
                    </li>
                    <li>The FingerprintJS and Thumbmark libraries (open source, run locally in your browser)</li>
                </ul>
                <p>
                    Everything stays in your browser — <strong>nothing is sent to any server</strong>, the login
                    check’s empty request aside. A
                    history is kept locally (in <code>localStorage</code>) so the tool can show whether your
                    fingerprint stays stable across loads; “Reset” erases it.
                </p>
                <label class="consent-remember">
                    <input type="checkbox" class="remember-input" />
                    Remember my approval on this device
                </label>
                <div class="consent-actions">
                    <altshift-button type="button" @click=${this._decline}>Decline</altshift-button>
                    <altshift-button type="button" @click=${this._approve}>Approve &amp; run</altshift-button>
                </div>
            </dialog>
        `;
    }

    private _renderPending() {
        return html`
            <h1>Aggregated fingerprint probe</h1>
            <p>This page reads your device fingerprint. Review the notice and choose whether to continue.</p>
        `;
    }

    private _renderDeclined() {
        return html`
            <h1>Aggregated fingerprint probe</h1>
            <p>Fingerprinting declined — nothing was read from or stored on your device.</p>
            <altshift-button type="button" @click=${this._reconsider}>Run the fingerprint probe</altshift-button>
        `;
    }

    render() {
        return html`
            ${this._renderConsentDialog()}
            ${this._consent === "granted"
                ? this._renderResults()
                : this._consent === "declined"
                    ? this._renderDeclined()
                    : this._renderPending()}
        `;
    }

    private _renderResults() {
        const result = this._result;

        return html`
            <h1>Aggregated fingerprint probe</h1>

            <h2>Aggregated fingerprint value</h2>
            <table>
                <tr><th>Source</th><th>Fingerprint (this load)</th><th>Signals</th><th>Distinct seen this origin</th></tr>
                <tr>
                    <td>FingerprintJS</td>
                    <td class="hash">${result?.fp.id ?? "…"}</td>
                    <td>${result?.fp.signalCount ?? "…"}</td>
                    <td>${result ? distinctTag(result.fp.distinct) : "…"}</td>
                </tr>
                <tr>
                    <td>Thumbmark</td>
                    <td class="hash">${result?.tm.id ?? "…"}</td>
                    <td>${result?.tm.signalCount ?? "…"}</td>
                    <td>${result ? distinctTag(result.tm.distinct) : "…"}</td>
                </tr>
                <tr>
                    <td>Anti-fraud surface (hand-rolled)</td>
                    <td class="hash">${result?.sdk.id ?? "…"}</td>
                    <td>${result?.sdk.signalCount ?? "…"}</td>
                    <td>${result ? distinctTag(result.sdk.distinct) : "…"}</td>
                </tr>
                <tr>
                    <td>CreepJS-style</td>
                    <td class="hash">${result?.creep.id ?? "…"}</td>
                    <td>${result?.creep.signalCount ?? "…"}</td>
                    <td>${result ? distinctTag(result.creep.distinct) : "…"}</td>
                </tr>
            </table>
            <div class="loads-row">
                <p>Loads recorded for this origin: ${result?.loads ?? "…"}</p>
                <altshift-button type="button" @click=${this._reset}>Reset</altshift-button>
            </div>
            ${this._renderContributingParameters("FingerprintJS", "fp.")}
            ${this._renderContributingParameters("Thumbmark", "tm.")}
            ${this._renderContributingParameters("Anti-fraud surface", "sdk.")}
            ${this._renderContributingParameters("CreepJS-style", "creep.")}

            <h2>Bot / lie detection (CreepJS-style)</h2>
            <table>
                <tr><th>Trust score</th><td>${result ? `${result.trust} / 100` : "…"}</td></tr>
                <tr>
                    <th>Lies${result ? ` (${result.lies.length})` : ""}</th>
                    <td class=${result && result.lies.length ? "changed" : "stable"}>
                        ${result ? (result.lies.length ? result.lies.join("; ") : "none detected") : "…"}
                    </td>
                </tr>
            </table>

            ${this._renderExtensions()}

            <h2>Per-surface hashes</h2>
            <table>
                <tr><th>Surface</th><th>Hash</th><th>Distinct seen this origin</th></tr>
                <tr>
                    <td>Canvas 2D</td>
                    <td class="hash">${result?.canvas.hash ?? "…"}</td>
                    <td>${result ? distinctTag(result.canvas.distinct) : "…"}</td>
                </tr>
                <tr>
                    <td>WebGL render</td>
                    <td class="hash">${result?.webgl.hash ?? "…"}</td>
                    <td>${result ? distinctTag(result.webgl.distinct) : "…"}</td>
                </tr>
                <tr>
                    <td>AudioContext</td>
                    <td class="hash">${result?.audio.hash ?? "…"}</td>
                    <td>${result ? distinctTag(result.audio.distinct) : "…"}</td>
                </tr>
            </table>

            <h2>Signals that changed</h2>
            <table>
                <tr><th>Signal</th><th>Distinct values seen this session (exact)</th></tr>
                ${result && result.changed.length === 0 ? html`
                    <tr><td colspan="2" class="stable">none — every signal stable across ${result.loads} load(s) this session</td></tr>
                ` : nothing}
                ${result?.changed.map(([key, values]) => html`
                    <tr>
                        <td class="key">${key}</td>
                        <td class="changed">${values.join("   ⇄   ")}</td>
                    </tr>
                `)}
            </table>

            <h2>Signals that are stable</h2>
            ${result ? html`
                <p>${result.stable.length} of ${result.all.length} signals stable across ${result.loads} load(s)</p>
            ` : nothing}
            <details open>
                <summary>show stable signals and their exact values</summary>
                <table>
                    <tr><th>Signal</th><th>Stable value (exact)</th></tr>
                    ${result?.stable.map(([key, value]) => html`
                        <tr>
                            <td class="key">${key}</td>
                            <td class="stable">${value}</td>
                        </tr>
                    `)}
                </table>
            </details>

            <h2>Compare across sessions</h2>
            <altshift-button type="button" @click=${this._copySnapshot}>Copy</altshift-button>
            <textarea readonly placeholder="current snapshot appears here" .value=${result?.snapshot ?? ""}></textarea>
            <p>Paste a previous snapshot here:</p>
            <textarea class="snapshot-input" autocomplete="off" spellcheck="false" placeholder="paste a snapshot from another session"></textarea>
            <altshift-button type="button" @click=${this._diffSnapshots}>Compare</altshift-button>
            ${this._renderDiff()}

            <h2>All current signal values</h2>
            <details>
                <summary>show every captured signal and its exact value${result ? ` (${result.all.length})` : ""}</summary>
                <table>
                    <tr><th>Signal</th><th>Exact value (this load)</th></tr>
                    ${result?.all.map(([key, value]) => html`
                        <tr>
                            <td class="key">${key}</td>
                            <td>${value}</td>
                        </tr>
                    `)}
                </table>
            </details>
        `;
    }
}
