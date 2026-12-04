// The name statistics the /namn page searches, as cmd/names_data writes them: a version line, the
// cohorts of the 1997 register, the newborn years, and a line per name. The whole file is fetched and
// searched here, so that no name searched for leaves the browser.

export const formatVersion = "#names 1";

export interface Cohorts {
    first: number;
    width: number;
    count: number;
    // The last birth year the last cohort holds: the register is of 31 December 1997.
    lastBirthYear: number;
}

export interface NewbornYears {
    first: number;
    last: number;
    // SCB's last year; the years after it are Skatteverket's.
    lastScb: number;
}

export interface BySex {
    female: number[];
    male: number[];
}

export interface NameFigures {
    name: string;
    // Bearers in 1997 by cohort, counted in every first name a person had.
    bearers: BySex;
    // Newborns by year, counted in the name they are called by; 0 where a source gives nothing.
    newborns: BySex;
}

interface Entry {
    name: string;
    key: string;
    weight: number;
    line: string;
}

// key is how a name is looked up: case aside.
export function key(name: string): string {
    return name.normalize("NFC").toLocaleUpperCase("sv-SE");
}

// fold is how a name is suggested: case and accents aside, so that "Andre" finds André and "Asa" Åsa.
export function fold(name: string): string {
    return key(name).normalize("NFD").replace(/\p{M}/gu, "");
}

function parseIntegers(line: string | undefined, label: string, count: number): number[] {
    const fields = line?.split("\t") ?? [];
    if (fields[0] !== label || fields.length !== count + 1)
        throw new Error(`The name statistics have no ${label} line.`);

    const values = fields.slice(1).map(Number);
    if (values.some(value => !Number.isInteger(value)))
        throw new Error(`The name statistics have a malformed ${label} line.`);
    return values;
}

// decodeCounts reads a list cmd/names_data wrote: separated by commas, a zero as nothing, the zeros at
// the end left out.
export function decodeCounts(field: string, length: number): number[] {
    const counts = new Array<number>(length).fill(0);
    if (field === "")
        return counts;

    const parts = field.split(",");
    if (parts.length > length)
        throw new Error("The name statistics have a list longer than its years.");

    parts.forEach((part, index) => {
        if (part === "")
            return;
        const count = Number(part);
        if (!Number.isInteger(count) || count < 0)
            throw new Error("The name statistics have a malformed count.");
        counts[index] = count;
    });
    return counts;
}

export class NameIndex {
    readonly cohorts: Cohorts;
    readonly newbornYears: NewbornYears;

    readonly #byKey = new Map<string, Entry>();
    #byFold: Map<string, Entry> | undefined;
    #sortedByFold: { fold: string, entry: Entry }[] | undefined;

    private constructor(cohorts: Cohorts, newbornYears: NewbornYears) {
        this.cohorts = cohorts;
        this.newbornYears = newbornYears;
    }

    static parse(text: string): NameIndex {
        const lines = text.split("\n");
        if (lines[0] !== formatVersion)
            throw new Error("The name statistics are in an unknown format.");

        const [first, width, count, lastBirthYear] = parseIntegers(lines[1], "cohorts", 4);
        const [firstYear, lastYear, lastScb] = parseIntegers(lines[2], "newborns", 3);
        const index = new NameIndex(
            {first, width, count, lastBirthYear},
            {first: firstYear, last: lastYear, lastScb},
        );

        for (const line of lines.slice(3)) {
            if (line === "")
                continue;

            const nameEnd = line.indexOf("\t");
            const weightEnd = line.indexOf("\t", nameEnd + 1);
            if (nameEnd <= 0 || weightEnd < 0)
                throw new Error("The name statistics have a malformed line.");

            const name = line.slice(0, nameEnd);
            const entry: Entry = {name, key: key(name), weight: Number(line.slice(nameEnd + 1, weightEnd)), line};
            // Two spellings the same but for case are one name here; the more common one stays.
            const existing = index.#byKey.get(entry.key);
            if (!existing || existing.weight < entry.weight)
                index.#byKey.set(entry.key, entry);
        }

        return index;
    }

    get size(): number {
        return this.#byKey.size;
    }

    get yearCount(): number {
        return this.newbornYears.last - this.newbornYears.first + 1;
    }

    // The folded names are worked out when first asked for, which typing a name does but a link to a
    // name does not.
    #folds(): { byFold: Map<string, Entry>, sorted: { fold: string, entry: Entry }[] } {
        if (!this.#byFold || !this.#sortedByFold) {
            const byFold = new Map<string, Entry>();
            const sorted: { fold: string, entry: Entry }[] = [];
            for (const entry of this.#byKey.values()) {
                const folded = fold(entry.name);
                sorted.push({fold: folded, entry});
                const existing = byFold.get(folded);
                if (!existing || existing.weight < entry.weight)
                    byFold.set(folded, entry);
            }
            sorted.sort((a, b) => a.fold < b.fold ? -1 : a.fold > b.fold ? 1 : 0);
            this.#byFold = byFold;
            this.#sortedByFold = sorted;
        }
        return {byFold: this.#byFold, sorted: this.#sortedByFold};
    }

    // find gives the figures of the name asked for: as written, case aside, or else its most common
    // spelling with other accents.
    find(query: string): NameFigures | undefined {
        const trimmed = query.trim();
        if (trimmed === "")
            return undefined;

        const entry = this.#byKey.get(key(trimmed)) ?? this.#folds().byFold.get(fold(trimmed));
        return entry && this.#figures(entry);
    }

    // prepare works out what suggesting needs, which would otherwise hold up the first suggestion.
    prepare(): void {
        this.#folds();
    }

    // suggest gives at most limit names beginning with prefix: a name that is the prefix, accents
    // aside, first, then names beginning with it as written, then the most common.
    suggest(prefix: string, limit = 8): string[] {
        const trimmed = prefix.trim();
        if (trimmed === "" || limit <= 0)
            return [];

        const {sorted} = this.#folds();
        const foldedPrefix = fold(trimmed);
        const keyPrefix = key(trimmed);

        let low = 0;
        let high = sorted.length;
        while (low < high) {
            const middle = (low + high) >>> 1;
            if (sorted[middle].fold < foldedPrefix)
                low = middle + 1;
            else
                high = middle;
        }

        // Ranked once each rather than in every comparison: a single letter matches thousands.
        const matches: { rank: number, entry: Entry }[] = [];
        for (let index = low; index < sorted.length && sorted[index].fold.startsWith(foldedPrefix); index++) {
            const {fold: folded, entry} = sorted[index];
            const rank = (folded === foldedPrefix ? 2 : 0) + (entry.key.startsWith(keyPrefix) ? 1 : 0);
            matches.push({rank, entry});
        }

        matches.sort((a, b) =>
            b.rank - a.rank || b.entry.weight - a.entry.weight || (a.entry.name < b.entry.name ? -1 : 1)
        );
        return matches.slice(0, limit).map(match => match.entry.name);
    }

    #figures(entry: Entry): NameFigures {
        const fields = entry.line.split("\t");
        if (fields.length !== 6)
            throw new Error("The name statistics have a malformed line.");

        const cohortCount = this.cohorts.count;
        return {
            name: entry.name,
            bearers: {
                female: decodeCounts(fields[2], cohortCount),
                male: decodeCounts(fields[3], cohortCount),
            },
            newborns: {
                female: decodeCounts(fields[4], this.yearCount),
                male: decodeCounts(fields[5], this.yearCount),
            },
        };
    }
}
