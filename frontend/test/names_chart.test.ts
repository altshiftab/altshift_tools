import {test} from "node:test";
import assert from "node:assert/strict";

import {
    cohortLabel,
    countOf,
    formatCount,
    hashForName,
    labelStride,
    nameFromHash,
    peakIndex,
    reportingThreshold,
    sum,
    ticks,
    totals,
} from "../src/scripts/lib/names_chart.ts";

const cohorts = {first: 1885, width: 5, count: 23, lastBirthYear: 1997};
const years = {first: 1998, last: 2025, lastScb: 2022};

test("ticks go from 0 in round steps to the first at or above the largest value", () => {
    const testCases = [
        {name: "nothing", max: 0, expected: [0, 1]},
        {name: "one", max: 1, expected: [0, 1]},
        {name: "small counts stay whole", max: 3, expected: [0, 1, 2, 3]},
        {name: "steps of 2", max: 7, expected: [0, 2, 4, 6, 8]},
        {name: "steps of 5", max: 18, expected: [0, 5, 10, 15, 20]},
        {name: "steps of 10", max: 36, expected: [0, 10, 20, 30, 40]},
        {name: "thousands", max: 36003, expected: [0, 10000, 20000, 30000, 40000]},
        {name: "exactly a tick", max: 40, expected: [0, 10, 20, 30, 40]},
    ];
    for (const testCase of testCases)
        assert.deepEqual(ticks(testCase.max), testCase.expected, testCase.name);
});

test("cohortLabel ends the last cohort with the register", () => {
    assert.equal(cohortLabel(cohorts, 0), "1885–1889");
    assert.equal(cohortLabel(cohorts, 11), "1940–1944");
    assert.equal(cohortLabel(cohorts, 22), "1995–1997");
});

test("reportingThreshold follows each source's rule", () => {
    const testCases = [
        {year: 1998, expected: 10},
        {year: 2003, expected: 10},
        {year: 2004, expected: 2},
        {year: 2022, expected: 2},
        {year: 2023, expected: 5},
        {year: 2025, expected: 5},
    ];
    for (const testCase of testCases)
        assert.equal(reportingThreshold(years, testCase.year), testCase.expected, String(testCase.year));
});

test("peakIndex is the first largest, or -1 for nothing", () => {
    assert.equal(peakIndex([0, 3, 7, 7, 1]), 2);
    assert.equal(peakIndex([0, 0]), -1);
    assert.equal(peakIndex([]), -1);
});

test("sums and totals", () => {
    assert.equal(sum([1, 2, 3]), 6);
    assert.equal(sum([]), 0);
    assert.deepEqual(totals([1, 2, 3], [10, 0, 5]), [11, 2, 8]);
});

test("labelStride keeps labels apart", () => {
    const testCases = [
        {name: "room for every label", slot: 40, label: 36, expected: 1},
        {name: "every other", slot: 20, label: 36, expected: 2},
        {name: "narrow", slot: 9, label: 36, expected: 4},
        {name: "not measured yet", slot: 0, label: 36, expected: 1},
    ];
    for (const testCase of testCases)
        assert.equal(labelStride(testCase.slot, testCase.label), testCase.expected, testCase.name);
});

test("formatCount groups thousands as Swedish does", () => {
    assert.equal(formatCount(326108).replace(/\s/g, " "), "326 108");
    assert.equal(formatCount(7), "7");
});

test("countOf takes the singular for one", () => {
    assert.equal(countOf(1, "kvinna", "kvinnor"), "1 kvinna");
    assert.equal(countOf(0, "man", "män"), "0 män");
    assert.equal(countOf(215, "man", "män"), "215 män");
});

test("a name goes to and from the part of a link after the #", () => {
    const testCases = [
        {name: "a plain name", value: "Anna", hash: "#Anna"},
        {name: "Swedish letters", value: "Åsa", hash: "#%C3%85sa"},
        {name: "a space and a hyphen", value: "Ann-Marie Sofia", hash: "#Ann-Marie%20Sofia"},
    ];
    for (const testCase of testCases) {
        assert.equal(hashForName(testCase.value), testCase.hash, testCase.name);
        assert.equal(nameFromHash(testCase.hash), testCase.value, testCase.name);
    }

    assert.equal(nameFromHash(""), "", "no hash");
    assert.equal(nameFromHash("#"), "", "an empty hash");
    assert.equal(nameFromHash("#%E0%A4%A"), "", "a hash that does not decode");
    assert.equal(nameFromHash("#%C3%85sa%20"), "Åsa", "spaces aside");
});
