import {test} from "node:test";
import assert from "node:assert/strict";
import {runInThisContext} from "node:vm";

import {
    classifyStack,
    documentText,
    extensionAddresses,
    extensionSignals,
    installIds,
    knownExtension,
    knownInstallIdExtensions,
    knownMessageExtension,
    knownShadowHostExtension,
    probeHook,
    runExtensionProbe,
    submitTestLogin,
    watchExtensionMessages,
    watchShadowHosts,
    type ExtensionMessage,
    type HookProbe,
    type HookStatus,
    type ShadowHostFinding,
    type TestLoginForm,
} from "../src/scripts/lib/extension_probe.ts";

const firefoxAddress = "moz-extension://2a8012b6-330d-4135-aa4c-20d19e84f8b8/content/fido2-page-script.js";
const firefoxId = "2a8012b6-330d-4135-aa4c-20d19e84f8b8";
const chromeAddress = "chrome-extension://nngceckbapebfimnlniiiahkandclblb/content/fido2-page-script.js";

// The stack Firefox 160 gave a page whose getter Bitwarden 2026.11.0's passkey override read.
const firefoxStack = [
    "get publicKey@https://tools.example.com/scripts/fingerprint.js:5:67",
    `mapCredentialRequestOptions@${firefoxAddress}:949:28`,
    `getWebAuthnCredential@${firefoxAddress}:1282:16`,
    "@https://tools.example.com/scripts/fingerprint.js:5:39",
].join("\n");

// The same read, made from a script Firefox injected into the page's own world.
const hiddenStack = [
    "get publicKey@https://tools.example.com/scripts/fingerprint.js:5:67",
    "mapCredentialRequestOptions@<anonymous code>:949:28",
    "getWebAuthnCredential@<anonymous code>:1282:16",
].join("\n");

const chromeStack = [
    "Error",
    "    at Object.get publicKey [as publicKey] (https://tools.example.com/scripts/fingerprint.js:5:67)",
    `    at getWebAuthnCredential (${chromeAddress}:12:3)`,
].join("\n");

// A function compiled under an extension's address, so the stacks it is on carry that address as
// Firefox's do: the stand-in for a page script an extension injected with <script src>.
function extensionFunction<T>(address: string, source: string): T {
    return runInThisContext(source, {filename: address}) as T;
}

test("extensionAddresses", () => {
    const testCases: {name: string; text: string; expected: string[]}[] = [
        {name: "a Firefox stack, line and column dropped", text: firefoxStack, expected: [firefoxAddress]},
        {name: "a Chrome stack", text: chromeStack, expected: [chromeAddress]},
        {name: "a CSS url()", text: `background: url("moz-extension://${firefoxId}/images/icon.png")`, expected: [`moz-extension://${firefoxId}/images/icon.png`]},
        {name: "a bare origin", text: `moz-extension://${firefoxId}`, expected: [`moz-extension://${firefoxId}`]},
        {name: "a Safari address", text: "safari-web-extension://0A1B2C3D/page.js", expected: ["safari-web-extension://0A1B2C3D/page.js"]},
        {name: "no extension", text: hiddenStack, expected: []},
    ];

    for (const testCase of testCases)
        assert.deepEqual(extensionAddresses(testCase.text), testCase.expected, testCase.name);
});

test("installIds", () => {
    const testCases: {name: string; addresses: string[]; expected: string[]}[] = [
        {name: "Firefox addresses of one extension", addresses: [firefoxAddress, `moz-extension://${firefoxId}/other.js`], expected: [firefoxId]},
        {name: "Chrome addresses name the extension, not the install", addresses: [chromeAddress], expected: []},
        {name: "two Firefox extensions", addresses: [firefoxAddress, "moz-extension://0d3f-aa/x.js"], expected: [firefoxId, "0d3f-aa"]},
        {name: "nothing", addresses: [], expected: []},
    ];

    for (const testCase of testCases)
        assert.deepEqual(installIds(testCase.addresses), testCase.expected, testCase.name);
});

test("knownExtension", () => {
    const testCases: {name: string; address: string; expected: string | null}[] = [
        {name: "Bitwarden in Firefox", address: firefoxAddress, expected: "Bitwarden"},
        {name: "Bitwarden in Chrome", address: chromeAddress, expected: "Bitwarden"},
        {name: "an unknown script", address: `moz-extension://${firefoxId}/inject.js`, expected: null},
        {name: "a bare origin", address: `moz-extension://${firefoxId}`, expected: null},
        {name: "a path named like an Object property", address: `moz-extension://${firefoxId}/constructor`, expected: null},
    ];

    for (const testCase of testCases)
        assert.equal(knownExtension(testCase.address)?.name ?? null, testCase.expected, testCase.name);
});

test("knownInstallIdExtensions", () => {
    const result = (addresses: string[], documentAddresses: string[] = []) => ({
        hooks: [
            {name: "navigator.credentials.get", status: "exposed" as const, addresses},
            {name: "navigator.credentials.create", status: "exposed" as const, addresses},
        ],
        documentAddresses,
        installIds: installIds([...addresses, ...documentAddresses]),
    });

    const testCases: {name: string; result: ReturnType<typeof result>; expected: string[]}[] = [
        {name: "Bitwarden in Firefox, once for both passkey probes", result: result([firefoxAddress]), expected: ["Bitwarden"]},
        {name: "Bitwarden in Chrome reveals no install ID", result: result([chromeAddress]), expected: []},
        {name: "an unknown extension's install ID", result: result([], [`moz-extension://${firefoxId}/inject.js`]), expected: []},
        {name: "nothing revealed", result: result([]), expected: []},
    ];

    for (const testCase of testCases)
        assert.deepEqual(knownInstallIdExtensions(testCase.result).map(extension => extension.name), testCase.expected, testCase.name);
});

test("watchExtensionMessages", () => {
    const bitwardenOrigin = `moz-extension://${firefoxId}`;
    const testCases: {name: string; init: MessageEventInit; expected: ExtensionMessage[]}[] = [
        {name: "Bitwarden's notification bar", init: {origin: bitwardenOrigin, data: {command: "initNotificationBar"}}, expected: [{origin: bitwardenOrigin, command: "initNotificationBar"}]},
        {name: "a Chrome extension frame posting a string", init: {origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop", data: "ping"}, expected: [{origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop", command: ""}]},
        {name: "an extension frame posting null", init: {origin: bitwardenOrigin, data: null}, expected: [{origin: bitwardenOrigin, command: ""}]},
        {name: "a command that is not a string", init: {origin: bitwardenOrigin, data: {command: 7}}, expected: [{origin: bitwardenOrigin, command: ""}]},
        {name: "the page's own origin", init: {origin: "https://tools.example.com", data: {command: "initNotificationBar"}}, expected: []},
        {name: "an opaque origin", init: {origin: "null", data: {command: "initNotificationBar"}}, expected: []},
        {name: "something shaped like an address, not an origin", init: {origin: `${bitwardenOrigin}/notification/bar.html`, data: {}}, expected: []},
    ];

    for (const testCase of testCases) {
        const target = new EventTarget();
        const seen: ExtensionMessage[] = [];
        const stop = watchExtensionMessages(target, message => seen.push(message));
        target.dispatchEvent(new MessageEvent("message", testCase.init));
        stop();
        target.dispatchEvent(new MessageEvent("message", testCase.init));
        assert.deepEqual(seen, testCase.expected, testCase.name);
    }
});

test("knownMessageExtension", () => {
    const testCases: {name: string; command: string; expected: string | null}[] = [
        {name: "Bitwarden's notification bar", command: "initNotificationBar", expected: "Bitwarden"},
        {name: "no command", command: "", expected: null},
        {name: "an unknown command", command: "ping", expected: null},
        {name: "a command named like an Object property", command: "constructor", expected: null},
    ];

    for (const testCase of testCases)
        assert.equal(knownMessageExtension(testCase.command)?.name ?? null, testCase.expected, testCase.name);
});

test("submitTestLogin", async () => {
    // Stand-ins for the form and its fields that record, in order, what a password manager would see.
    const log: string[] = [];
    const field = (name: string) => ({
        value: "",
        dispatchEvent(event: Event) {
            log.push(`${name} ${event.type} ${this.value} ${event.bubbles ? "bubbling" : "not bubbling"}`);
            return true;
        },
    });
    const testCases: {name: string; settleMilliseconds: number; credentials: {username: string; password: string}}[] = [
        {name: "a made-up login", settleMilliseconds: 20, credentials: {username: "fingerprint-check@example.invalid", password: "made-up-1"}},
        {name: "no wait", settleMilliseconds: 0, credentials: {username: "a@example.invalid", password: "b"}},
    ];

    for (const testCase of testCases) {
        log.length = 0;
        const form = {requestSubmit: () => log.push("submit")};
        const login = {form, username: field("username"), password: field("password")} as unknown as TestLoginForm;
        const submitted = submitTestLogin(login, testCase.credentials, async () => {
            log.push("follow-up request");
        }, testCase.settleMilliseconds);
        assert.ok(!log.includes("submit"), `${testCase.name}: submits only after the settle time`);
        await submitted;
        const {username, password} = testCase.credentials;
        assert.deepEqual(log, [
            `username input ${username} bubbling`,
            `username change ${username} bubbling`,
            `password input ${password} bubbling`,
            `password change ${password} bubbling`,
            "submit",
            "follow-up request",
        ], testCase.name);
    }
});

test("classifyStack", () => {
    const testCases: {name: string; stack: string | null; status: HookStatus; addresses: string[]}[] = [
        {name: "never read", stack: null, status: "unread", addresses: []},
        {name: "read from an extension script with an address", stack: firefoxStack, status: "exposed", addresses: [firefoxAddress]},
        {name: "read from a main-world script Firefox hides", stack: hiddenStack, status: "hidden", addresses: []},
        {name: "read by the browser itself", stack: "get publicKey@https://tools.example.com/x.js:1:1\n@https://tools.example.com/x.js:2:1", status: "clean", addresses: []},
    ];

    for (const testCase of testCases)
        assert.deepEqual(classifyStack(testCase.stack), {status: testCase.status, addresses: testCase.addresses}, testCase.name);
});

test("probeHook", async () => {
    const replaced = extensionFunction<(read: () => void) => void>(firefoxAddress, "(function getWebAuthnCredential(read) { read(); })");
    const replacedAsync = extensionFunction<(read: () => void) => Promise<void>>(
        firefoxAddress,
        "(async function getWebAuthnCredential(read) { await null; read(); throw new TypeError('no publicKey'); })",
    );

    const testCases: {name: string; invoke: HookProbe["invoke"]; status: HookStatus; addresses: string[]}[] = [
        {name: "replaced by an extension script", invoke: trap => replaced(trap), status: "exposed", addresses: [firefoxAddress]},
        {name: "replaced, read after an await, rejecting", invoke: trap => replacedAsync(trap), status: "exposed", addresses: [firefoxAddress]},
        {name: "read by the function itself", invoke: trap => trap(), status: "clean", addresses: []},
        {name: "read, then thrown", invoke: trap => { trap(); throw new TypeError("aborted"); }, status: "clean", addresses: []},
        {name: "read, then rejected", invoke: trap => { trap(); return Promise.reject(new DOMException("aborted", "AbortError")); }, status: "clean", addresses: []},
        {name: "read after an await", invoke: trap => Promise.resolve().then(trap), status: "clean", addresses: []},
        {name: "never read", invoke: () => undefined, status: "unread", addresses: []},
        {name: "never read, never settling", invoke: () => new Promise(() => {}), status: "unread", addresses: []},
    ];

    for (const testCase of testCases) {
        const finding = await probeHook({name: testCase.name, invoke: testCase.invoke});
        assert.deepEqual(finding, {name: testCase.name, status: testCase.status, addresses: testCase.addresses}, testCase.name);
    }
});

interface FakeElement {
    tagName: string;
    attributes: {name: string; value: string}[];
    textContent: string | null;
    shadowRoot: FakeRoot | null;
}

interface FakeRoot {
    querySelectorAll(selector: string): FakeElement[];
}

// fakeRoot answers querySelectorAll("*") as a document does: every element under it, but not those
// inside an element's shadow root.
function fakeRoot(...elements: FakeElement[]): FakeRoot {
    return {
        querySelectorAll(selector: string) {
            assert.equal(selector, "*");
            return elements;
        },
    };
}

function fakeElement(
    tagName: string,
    attributes: Record<string, string>,
    {text = null, shadowRoot = null}: {text?: string | null; shadowRoot?: FakeRoot | null} = {},
): FakeElement {
    return {
        tagName,
        attributes: Object.entries(attributes).map(([name, value]) => ({name, value})),
        textContent: text,
        shadowRoot,
    };
}

const vimiumFrame = `moz-extension://${firefoxId}/pages/vomnibar_page.html`;
const iconSheet = "chrome-extension://abcdefghijklmnopabcdefghijklmnop/icon.png";

const page = fakeRoot(
    fakeElement("DIV", {class: "content"}),
    fakeElement("STYLE", {}, {text: `.badge { background: url(${iconSheet}); }`}),
    fakeElement("FINGERPRINT-CONTENT", {}, {shadowRoot: fakeRoot(fakeElement("IFRAME", {src: vimiumFrame}))}),
);

test("documentText", () => {
    const testCases: {name: string; root: FakeRoot; expected: string[]}[] = [
        {name: "attributes, style text and open shadow roots", root: page, expected: ["content", `.badge { background: url(${iconSheet}); }`, vimiumFrame]},
        {name: "an empty document", root: fakeRoot(), expected: []},
    ];

    for (const testCase of testCases)
        assert.deepEqual(documentText(testCase.root as unknown as ParentNode), testCase.expected, testCase.name);
});

test("runExtensionProbe", async () => {
    const replaced = extensionFunction<(read: () => void) => void>(firefoxAddress, "(function getWebAuthnCredential(read) { read(); })");
    const probes: HookProbe[] = [
        {name: "navigator.credentials.get", invoke: trap => replaced(trap)},
        {name: "HTMLCanvasElement.toDataURL", invoke: trap => trap()},
    ];

    const testCases: {name: string; root: FakeRoot; resourceNames: string[]; documentAddresses: string[]; installIds: string[]; signals: Record<string, string>}[] = [
        {
            name: "a replaced passkey API and extension elements",
            root: page,
            resourceNames: [],
            documentAddresses: [iconSheet, vimiumFrame],
            installIds: [firefoxId],
            signals: {
                "hook.navigator.credentials.get": `exposed ${firefoxAddress}`,
                "hook.HTMLCanvasElement.toDataURL": "clean",
                "document": `${iconSheet} ${vimiumFrame}`,
                "installIds": firefoxId,
            },
        },
        {
            name: "an extension resource the page loaded",
            root: fakeRoot(),
            resourceNames: ["https://tools.example.com/", `moz-extension://0d3f-aa/injected.css`],
            documentAddresses: ["moz-extension://0d3f-aa/injected.css"],
            installIds: [firefoxId, "0d3f-aa"],
            signals: {
                "hook.navigator.credentials.get": `exposed ${firefoxAddress}`,
                "hook.HTMLCanvasElement.toDataURL": "clean",
                "document": "moz-extension://0d3f-aa/injected.css",
                "installIds": `${firefoxId} 0d3f-aa`,
            },
        },
    ];

    for (const testCase of testCases) {
        const result = await runExtensionProbe(probes, testCase.root as unknown as ParentNode, testCase.resourceNames);
        assert.deepEqual(result.documentAddresses, testCase.documentAddresses, testCase.name);
        assert.deepEqual(result.installIds, testCase.installIds, testCase.name);
        assert.deepEqual(extensionSignals(result), testCase.signals, testCase.name);
    }

    const clean = await runExtensionProbe([{name: "navigator.credentials.get", invoke: trap => trap()}], fakeRoot() as unknown as ParentNode, []);
    assert.deepEqual(extensionSignals(clean), {"hook.navigator.credentials.get": "clean", "document": "none", "installIds": "none"}, "nothing to find");
});

// A host element as the browser makes one for a defined name: ElementInternals that see the shadow root the creator attaches, however closed.
class FakeHostElement {
    attached: FakeRoot | null = null;

    attachInternals(): {readonly shadowRoot: FakeRoot | null} {
        const element = this;
        return {
            get shadowRoot() {
                return element.attached;
            },
        };
    }

    attachShadow(root: FakeRoot): FakeRoot {
        this.attached = root;
        return root;
    }
}

type HostClass = new () => FakeHostElement & {connectedCallback(): void};

class FakeRegistry {
    readonly definitions = new Map<string, unknown>();

    get(name: string): unknown {
        return this.definitions.get(name);
    }

    define(name: string, constructor: unknown): void {
        assert.ok(!this.definitions.has(name), `${name} defined twice`);
        this.definitions.set(name, constructor);
    }
}

test("watchShadowHosts", () => {
    const barAddress = `moz-extension://${firefoxId}/notification/bar.html?parentOrigin=https%3A%2F%2Ftools.example.com`;
    const host = "bit-notification-bar-root";
    const testCases: {name: string; definedByPage?: boolean; root: FakeRoot | null; stopFirst?: boolean; expected: ShadowHostFinding[]}[] = [
        {
            name: "Bitwarden's save prompt in its closed shadow root",
            root: fakeRoot(fakeElement("DIV", {id: "bit-notification-bar"}), fakeElement("IFRAME", {id: "bit-notification-bar-iframe", src: barAddress})),
            expected: [{host, addresses: [barAddress]}],
        },
        {name: "an element with no shadow root", root: null, expected: []},
        {name: "a shadow root with no extension address", root: fakeRoot(fakeElement("IFRAME", {src: "https://tools.example.com/frame"})), expected: []},
        {name: "a name the page had already defined", definedByPage: true, root: fakeRoot(fakeElement("IFRAME", {src: barAddress})), expected: []},
        {name: "a watcher that has stopped", stopFirst: true, root: fakeRoot(fakeElement("IFRAME", {src: barAddress})), expected: []},
    ];

    for (const testCase of testCases) {
        const registry = new FakeRegistry();
        if (testCase.definedByPage)
            registry.define(host, class extends FakeHostElement { connectedCallback(): void {} });
        const seen: ShadowHostFinding[] = [];
        const stop = watchShadowHosts(registry as unknown as CustomElementRegistry, FakeHostElement as unknown as typeof HTMLElement, finding => seen.push(finding));
        if (testCase.stopFirst)
            stop();
        // As Bitwarden does: create the element, attach its closed shadow root with the frame in it, put it in the document.
        const element = new (registry.get(host) as HostClass)();
        if (testCase.root)
            element.attachShadow(testCase.root);
        element.connectedCallback();
        stop();
        assert.deepEqual(seen, testCase.expected, testCase.name);
    }
});

test("knownShadowHostExtension", () => {
    const testCases: {name: string; host: string; expected: string | null}[] = [
        {name: "Bitwarden's save prompt", host: "bit-notification-bar-root", expected: "Bitwarden"},
        {name: "an unknown element", host: "my-element", expected: null},
        {name: "a name like an Object property", host: "constructor", expected: null},
    ];

    for (const testCase of testCases)
        assert.equal(knownShadowHostExtension(testCase.host)?.name ?? null, testCase.expected, testCase.name);
});
