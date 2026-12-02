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
