// Finds browser extensions that reveal their own address to the page. Firefox names each installed
// extension by a random UUID it keeps until the extension is reinstalled, so a moz-extension://
// address the page can read identifies this one browser on every site, through VPNs and cleared
// cookies. Chrome names an extension by one ID shared by all its users, so there an address only
// says which extension is installed.

// The status of one replaced-function probe: the function never read the trapped argument
// ("unread"), read it with no extension code on the stack ("clean"), or read it from inside
// code with no address ("hidden", Firefox's rendering of an extension's main-world script) or
// from inside an extension script with an address ("exposed").
export type HookStatus = "unread" | "clean" | "hidden" | "exposed";

export interface HookProbe {
    name: string;
    // Calls the function under test with an argument that runs `trap` when the function reads it.
    invoke: (trap: () => void) => unknown;
}

export interface HookFinding {
    name: string;
    status: HookStatus;
    addresses: string[];
}

export interface ExtensionProbeResult {
    hooks: HookFinding[];
    documentAddresses: string[];
    installIds: string[];
}

const extensionAddressPattern = /\b(?:moz|chrome|safari-web)-extension:\/\/[^\s/"'`()<>\\]+(?:\/[^\s"'`()<>\\:]*)?/g;
const mozExtensionHostPattern = /^moz-extension:\/\/([^/]+)/;

// How long to wait for a function that reads its argument only after an await.
const settleMilliseconds = 100;

export function extensionAddresses(text: string): string[] {
    return [...new Set(text.match(extensionAddressPattern) ?? [])];
}

export function installIds(addresses: Iterable<string>): string[] {
    const ids = new Set<string>();
    for (const address of addresses) {
        const id = mozExtensionHostPattern.exec(address)?.[1];
        if (id)
            ids.add(id);
    }
    return [...ids];
}

export interface KnownExtension {
    name: string;
    // Why the extension reveals its install ID, and how to stop it.
    fix: string;
    issue?: string;
}

// Extensions recognised by the path of the script that reveals them.
const knownExtensions = new Map<string, KnownExtension>([
    ["/content/fido2-page-script.js", {
        name: "Bitwarden",
        fix: "Its passkey support loads this script from the extension into every https page. To stop it, turn off "
            + "“Ask to save and use passkeys” under Settings → Notifications, then reinstall Bitwarden: the ID "
            + "it has already shown stays the same until you do. No setting keeps passkeys and hides the ID.",
        issue: "https://github.com/bitwarden/clients/issues/11875",
    }],
]);

export function knownExtension(address: string): KnownExtension | null {
    return knownExtensions.get(address.replace(/^[a-z-]+:\/\/[^/]*/, "")) ?? null;
}

// The recognised extensions among those that revealed an ID unique to the installation.
export function knownInstallIdExtensions(result: ExtensionProbeResult): KnownExtension[] {
    const found = new Set<KnownExtension>();
    for (const address of [...result.hooks.flatMap(hook => hook.addresses), ...result.documentAddresses]) {
        const extension = address.startsWith("moz-extension://") ? knownExtension(address) : null;
        if (extension)
            found.add(extension);
    }
    return [...found];
}

export interface ExtensionMessage {
    origin: string;
    command: string;
}

const extensionOriginPattern = /^(?:moz|chrome|safari-web)-extension:\/\/[^/]+$/;

// Calls `onMessage` for each message an extension's frame posts to `target`. A message carries its sender's origin, which for an extension's frame is the extension's address, however hidden the frame itself is.
export function watchExtensionMessages(target: EventTarget, onMessage: (message: ExtensionMessage) => void): () => void {
    const listener = (event: Event) => {
        const {origin, data} = event as MessageEvent;
        if (!extensionOriginPattern.test(origin))
            return;
        const command = (data as {command?: unknown} | null)?.command;
        onMessage({origin, command: typeof command === "string" ? command : ""});
    };
    target.addEventListener("message", listener);
    return () => target.removeEventListener("message", listener);
}

// Extensions recognised by a command they post to the page.
const knownMessageCommands = new Map<string, KnownExtension>([
    ["initNotificationBar", {
        name: "Bitwarden",
        fix: "Its prompt to save or update a login is a frame from the extension, which sends this page a message "
            + "carrying the extension’s address as it opens. To stop it, turn off “Ask to add login” and “Ask to update "
            + "existing login” under Settings → Notifications, then reinstall Bitwarden: the ID it has already shown "
            + "stays the same until you do.",
    }],
]);

export function knownMessageExtension(command: string): KnownExtension | null {
    return knownMessageCommands.get(command) ?? null;
}

// The extension addresses inside an element an extension created under a name the page had defined first.
export interface ShadowHostFinding {
    host: string;
    addresses: string[];
}

// Extensions recognised by the tag name of an element they keep a closed shadow root on.
const knownShadowHosts = new Map<string, KnownExtension>([
    ["bit-notification-bar-root", {
        name: "Bitwarden",
        fix: "Its prompt to save or update a login sits in a closed shadow root on an element of this name. A page that "
            + "defines the name before the prompt opens builds that element from its own code, and can then open the "
            + "shadow root and read the prompt’s address. To stop it, turn off “Ask to add login” and “Ask to update "
            + "existing login” under Settings → Notifications, then reinstall Bitwarden: the ID it has already shown "
            + "stays the same until you do.",
    }],
]);

export function knownShadowHostExtension(host: string): KnownExtension | null {
    return knownShadowHosts.get(host) ?? null;
}

const shadowHostListeners = new Set<(finding: ShadowHostFinding) => void>();

// Defines each known host name not yet defined, so that an extension creating such an element builds it from this page's class. The class takes the element's ElementInternals, which reach the shadow root the extension attaches however closed, and reports the extension addresses in it once the element is in the document. A name can be defined once per page, so every watcher shares the definitions.
export function watchShadowHosts(
    registry: Pick<CustomElementRegistry, "get" | "define">,
    base: typeof HTMLElement,
    onFinding: (finding: ShadowHostFinding) => void,
): () => void {
    for (const host of knownShadowHosts.keys()) {
        if (registry.get(host) !== undefined)
            continue;
        registry.define(host, class extends base {
            readonly #internals = this.attachInternals();

            connectedCallback(): void {
                const root = this.#internals.shadowRoot;
                const addresses = root ? extensionAddresses(documentText(root).join("\n")) : [];
                if (addresses.length === 0)
                    return;
                for (const listener of shadowHostListeners)
                    listener({host, addresses});
            }
        });
    }
    shadowHostListeners.add(onFinding);
    return () => shadowHostListeners.delete(onFinding);
}

export interface TestLoginForm {
    form: HTMLFormElement;
    username: HTMLInputElement;
    password: HTMLInputElement;
}

// Fills in a login as typing would and submits it, so that a password manager reacts as it would to the user's own; the form's own submit listener keeps it from leaving the page. Then `followUp` sends the request a single-page app's login would: Bitwarden offers to save a login a script filled in only once a POST from the page succeeds after the submission.
export async function submitTestLogin(
    {form, username, password}: TestLoginForm,
    credentials: {username: string; password: string},
    followUp: () => Promise<void>,
    settleMilliseconds = 300,
): Promise<void> {
    for (const [field, value] of [[username, credentials.username], [password, credentials.password]] as const) {
        field.value = value;
        field.dispatchEvent(new Event("input", {bubbles: true}));
        field.dispatchEvent(new Event("change", {bubbles: true}));
    }
    // Password managers read typing through a short debounce.
    await new Promise(resolve => setTimeout(resolve, settleMilliseconds));
    form.requestSubmit();
    await followUp();
}

export function classifyStack(stack: string | null): {status: HookStatus; addresses: string[]} {
    if (stack === null)
        return {status: "unread", addresses: []};

    const addresses = extensionAddresses(stack);
    if (addresses.length > 0)
        return {status: "exposed", addresses};
    if (stack.includes("<anonymous code>"))
        return {status: "hidden", addresses: []};
    return {status: "clean", addresses: []};
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
    return typeof (value as {then?: unknown} | null | undefined)?.then === "function";
}

export async function probeHook(probe: HookProbe): Promise<HookFinding> {
    let stack: string | null = null;
    const trap = () => {
        stack ??= String(new Error().stack ?? "");
    };

    let result: unknown;
    try {
        result = probe.invoke(trap);
    } catch {
        // The arguments are deliberately unusable; only what the trap saw matters.
    }

    if (isThenable(result)) {
        const settled = Promise.resolve(result).then(() => undefined, () => undefined);
        if (stack === null)
            await Promise.race([settled, new Promise(resolve => setTimeout(resolve, settleMilliseconds))]);
    }

    return {name: probe.name, ...classifyStack(stack)};
}

// Collects every attribute value and style sheet text under `root`, open shadow roots included.
export function documentText(root: ParentNode, out: string[] = []): string[] {
    for (const element of Array.from(root.querySelectorAll("*"))) {
        for (const attribute of Array.from(element.attributes))
            out.push(attribute.value);
        if (element.tagName === "STYLE")
            out.push(element.textContent ?? "");
        if (element.shadowRoot)
            documentText(element.shadowRoot, out);
    }
    return out;
}

function numberTrap(trap: () => void, value: number): number {
    return {valueOf: () => (trap(), value)} as unknown as number;
}

function stringTrap(trap: () => void, value: string): string {
    return {toString: () => (trap(), value)} as unknown as string;
}

// A credential request that no browser acts on: the signal is already aborted, and the getter
// returns no publicKey. Password managers that replace the passkey API read it all the same.
function credentialOptions(trap: () => void): CredentialRequestOptions & CredentialCreationOptions {
    return {
        get publicKey() {
            trap();
            return undefined;
        },
        signal: AbortSignal.abort(),
    };
}

// The functions password managers and anti-fingerprinting extensions replace most often.
export function browserHookProbes(): HookProbe[] {
    return [
        {
            name: "navigator.credentials.get",
            invoke: trap => navigator.credentials?.get(credentialOptions(trap)),
        },
        {
            name: "navigator.credentials.create",
            invoke: trap => navigator.credentials?.create(credentialOptions(trap)),
        },
        {
            name: "HTMLCanvasElement.toDataURL",
            invoke: trap => document.createElement("canvas").toDataURL(stringTrap(trap, "image/png")),
        },
        {
            name: "CanvasRenderingContext2D.getImageData",
            invoke: trap => document.createElement("canvas").getContext("2d")?.getImageData(numberTrap(trap, 0), 0, 1, 1),
        },
        {
            name: "WebGLRenderingContext.getParameter",
            invoke: trap => (document.createElement("canvas").getContext("webgl") as WebGLRenderingContext | null)
                ?.getParameter(numberTrap(trap, 0x1f00)),
        },
        {
            name: "AudioBuffer.getChannelData",
            invoke: trap => typeof AudioBuffer === "undefined"
                ? undefined
                : new AudioBuffer({length: 1, sampleRate: 44100}).getChannelData(numberTrap(trap, 0)),
        },
    ];
}

export async function runExtensionProbe(
    probes: HookProbe[],
    root: ParentNode,
    resourceNames: string[],
): Promise<ExtensionProbeResult> {
    const hooks: HookFinding[] = [];
    for (const probe of probes)
        hooks.push(await probeHook(probe));

    const documentAddresses = extensionAddresses([...documentText(root), ...resourceNames].join("\n"));
    return {
        hooks,
        documentAddresses,
        installIds: installIds([...hooks.flatMap(hook => hook.addresses), ...documentAddresses]),
    };
}

export function extensionSignals(result: ExtensionProbeResult): Record<string, string> {
    const signals: Record<string, string> = {};
    for (const hook of result.hooks)
        signals[`hook.${hook.name}`] = [hook.status, ...hook.addresses].join(" ");
    signals["document"] = result.documentAddresses.join(" ") || "none";
    signals["installIds"] = result.installIds.join(" ") || "none";
    return signals;
}
