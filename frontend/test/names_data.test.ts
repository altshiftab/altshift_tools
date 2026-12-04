import {test} from "node:test";
import assert from "node:assert/strict";

import {decodeCounts, fold, key, NameIndex} from "../src/scripts/lib/names_data.ts";

// A file as cmd/names_data writes one, in the order of the names' capitals.
const statistics = [
    "#names 1",
    "cohorts\t1885\t5\t23\t1997",
    "newborns\t1998\t2025\t2022",
    "Andre\t40\t\t,,,,,,,,,,,,,,,,,,,,,,10\t\t,,,,,,,,,,,,,,,,,,,,,,,,,,,30",
    "André\t900\t\t,,,,,,,,,,,,,,,,,,,800,100\t\t",
    "Anna\t602\t3\t\t536" + ",".repeat(27) + "63\t",
    "Annabelle\t20\t\t\t,,,,,,,,,,20\t",
    "Asal\t50\t\t\t\t,,,,,,,,,,,,,,,,,,,,,,,,,,,50",
    "Liam\t147\t\t\t\t,,147",
    "Åsa\t16\t,,,,,,,,,,,,,,,12,3\t,,,,,,,,,,,,,,,1\t\t",
    "",
].join("\n");

test("parse reads the header and every name", () => {
    const index = NameIndex.parse(statistics);
    assert.deepEqual(index.cohorts, {first: 1885, width: 5, count: 23, lastBirthYear: 1997});
    assert.deepEqual(index.newbornYears, {first: 1998, last: 2025, lastScb: 2022});
    assert.equal(index.size, 7);
    assert.equal(index.yearCount, 28);
});

test("parse refuses what it cannot read", () => {
    const testCases = [
        {name: "another version", text: statistics.replace("#names 1", "#names 2")},
        {name: "no cohorts line", text: statistics.replace("cohorts\t1885\t5\t23\t1997\n", "")},
        {name: "a cohorts line that is no number", text: statistics.replace("cohorts\t1885", "cohorts\tx")},
        {name: "a line with no weight", text: statistics + "Bo\n"},
        {name: "an empty file", text: ""},
    ];
    for (const testCase of testCases)
        assert.throws(() => NameIndex.parse(testCase.text), Error, testCase.name);
});

test("find gives a name's figures", () => {
    const index = NameIndex.parse(statistics);
    const testCases = [
        {name: "as written", query: "Anna", expected: "Anna"},
        {name: "case aside", query: "aNNA", expected: "Anna"},
        {name: "spaces aside", query: "  Liam ", expected: "Liam"},
        {name: "Swedish letters, case aside", query: "åsa", expected: "Åsa"},
        {name: "the spelling as written before another with accents", query: "andre", expected: "Andre"},
        {name: "accents aside, when the spelling as written is not there", query: "Asa", expected: "Åsa"},
        {name: "a name that is not there", query: "Zebulon", expected: undefined},
        {name: "nothing", query: "  ", expected: undefined},
    ];
    for (const testCase of testCases)
        assert.equal(index.find(testCase.query)?.name, testCase.expected, testCase.name);
});

test("find decodes the counts", () => {
    const index = NameIndex.parse(statistics);

    const anna = index.find("Anna");
    assert.ok(anna);
    assert.equal(anna.bearers.female.length, 23);
    assert.equal(anna.bearers.female[0], 3);
    assert.equal(anna.bearers.female[1], 0);
    assert.deepEqual(anna.bearers.male, new Array(23).fill(0));
    assert.equal(anna.newborns.female.length, 28);
    assert.equal(anna.newborns.female[0], 536);
    assert.equal(anna.newborns.female[27], 63);
    assert.equal(anna.newborns.female[1], 0);

    const asa = index.find("Åsa");
    assert.ok(asa);
    assert.equal(asa.bearers.female[15], 12);
    assert.equal(asa.bearers.female[16], 3);
    assert.equal(asa.bearers.male[15], 1);
    assert.deepEqual(asa.newborns.male, new Array(28).fill(0));
});

test("suggest puts names beginning as written first, then the most common", () => {
    const index = NameIndex.parse(statistics);
    const testCases = [
        {name: "a prefix of several", prefix: "ann", limit: 8, expected: ["Anna", "Annabelle"]},
        {name: "as written before more common with accents", prefix: "Andre", limit: 8, expected: ["Andre", "André"]},
        {name: "accents as written first", prefix: "André", limit: 8, expected: ["André", "Andre"]},
        {name: "the most common of all", prefix: "a", limit: 3, expected: ["André", "Anna", "Asal"]},
        {name: "Swedish letters folded, then the most common", prefix: "as", limit: 8, expected: ["Asal", "Åsa"]},
        {name: "the whole name, accents aside, before longer names as written", prefix: "asa", limit: 8, expected: ["Åsa", "Asal"]},
        {name: "no match", prefix: "x", limit: 8, expected: []},
        {name: "nothing typed", prefix: " ", limit: 8, expected: []},
        {name: "no room", prefix: "a", limit: 0, expected: []},
    ];
    for (const testCase of testCases)
        assert.deepEqual(index.suggest(testCase.prefix, testCase.limit), testCase.expected, testCase.name);
});

test("key and fold set case and accents aside", () => {
    const testCases = [
        {name: "case", input: "anna", key: "ANNA", fold: "ANNA"},
        {name: "Swedish letters keep their key", input: "Åsa", key: "ÅSA", fold: "ASA"},
        {name: "an accent", input: "André", key: "ANDRÉ", fold: "ANDRE"},
        {name: "a decomposed accent", input: "André", key: "ANDRÉ", fold: "ANDRE"},
    ];
    for (const testCase of testCases) {
        assert.equal(key(testCase.input), testCase.key, testCase.name);
        assert.equal(fold(testCase.input), testCase.fold, testCase.name);
    }
});

test("decodeCounts reads what cmd/names_data writes", () => {
    const testCases = [
        {name: "nothing", field: "", length: 3, expected: [0, 0, 0]},
        {name: "zeros left empty", field: ",3,,12", length: 5, expected: [0, 3, 0, 12, 0]},
        {name: "all counted", field: "1,2", length: 2, expected: [1, 2]},
    ];
    for (const testCase of testCases)
        assert.deepEqual(decodeCounts(testCase.field, testCase.length), testCase.expected, testCase.name);

    assert.throws(() => decodeCounts("1,2,3", 2), Error, "longer than its years");
    assert.throws(() => decodeCounts("1,x", 2), Error, "a count that is no number");
    assert.throws(() => decodeCounts("-1", 2), Error, "a negative count");
    assert.throws(() => decodeCounts("1.5", 2), Error, "a fraction");
});

test("every line of the file gives its figures", () => {
    const index = NameIndex.parse(statistics);
    for (const name of ["Andre", "André", "Anna", "Annabelle", "Asal", "Liam", "Åsa"]) {
        const figures = index.find(name);
        assert.equal(figures?.name, name, name);
        assert.equal(figures?.bearers.male.length, 23, name);
        assert.equal(figures?.newborns.female.length, 28, name);
    }
});
