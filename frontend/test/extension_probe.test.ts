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
    probeHook,
    runExtensionProbe,
    type HookProbe,
    type HookStatus,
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
