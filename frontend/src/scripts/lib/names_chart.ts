// What the /namn page's charts and figures are worked out from, apart from drawing them.

import type {Cohorts, NewbornYears} from "./names_data.ts";

const numberFormat = new Intl.NumberFormat("sv-SE");

export function formatCount(count: number): string {
    return numberFormat.format(count);
}

// countOf writes a count with its noun, singular for one: "1 kvinna", "215 män".
export function countOf(count: number, one: string, many: string): string {
    return `${formatCount(count)} ${count === 1 ? one : many}`;
}

export function sum(values: readonly number[]): number {
    return values.reduce((total, value) => total + value, 0);
}

// totals adds the sexes up, index by index.
export function totals(female: readonly number[], male: readonly number[]): number[] {
    return female.map((value, index) => value + (male[index] ?? 0));
}

// peakIndex is the first index of the largest value, or -1 when every value is 0.
export function peakIndex(values: readonly number[]): number {
    let peak = -1;
    values.forEach((value, index) => {
        if (value > 0 && (peak < 0 || value > values[peak]))
            peak = index;
    });
    return peak;
}

// ticks are the values a y-axis marks: from 0 in round steps of 1, 2 or 5 times a power of ten, to the
// first at or above max, about target of them.
export function ticks(max: number, target = 4): number[] {
    if (!(max > 0))
        return [0, 1];

    const rough = max / target;
    const magnitude = 10 ** Math.floor(Math.log10(rough));
    const step = [1, 2, 5, 10].map(factor => factor * magnitude).find(candidate => candidate >= rough) ?? 10 * magnitude;
    const integerStep = Math.max(1, step);

    const values = [0];
    while (values[values.length - 1] < max)
        values.push(values[values.length - 1] + integerStep);
    return values;
}

export function cohortStart(cohorts: Cohorts, index: number): number {
    return cohorts.first + index * cohorts.width;
}

// cohortLabel names a cohort by its years: the last ends with the register.
export function cohortLabel(cohorts: Cohorts, index: number): string {
    const start = cohortStart(cohorts, index);
    const end = Math.min(start + cohorts.width - 1, cohorts.lastBirthYear);
    return `${start}–${end}`;
}

// reportingThreshold is the fewest newborns a source gives for a name, sex and year: SCB 10 up to 2003
// and 2 from 2004, Skatteverket 5.
export function reportingThreshold(years: NewbornYears, year: number): number {
    if (year > years.lastScb)
        return 5;
    return year <= 2003 ? 10 : 2;
}

// labelStride is how many bars apart the labels under them go, so that labels as wide as labelWidth
// do not run into each other.
export function labelStride(slotWidth: number, labelWidth: number): number {
    if (!(slotWidth > 0))
        return 1;
    return Math.max(1, Math.ceil(labelWidth / slotWidth));
}

// nameFromHash reads the name a link carries after its #, or "" for none or one that does not decode.
export function nameFromHash(hash: string): string {
    const raw = hash.startsWith("#") ? hash.slice(1) : hash;
    try {
        return decodeURIComponent(raw).trim();
    } catch {
        return "";
    }
}

export function hashForName(name: string): string {
    return `#${encodeURIComponent(name.trim())}`;
}
