import {test} from "node:test";
import assert from "node:assert/strict";

import {resultView} from "../src/scripts/lib/names_view.ts";

const years = {
    cohorts: {first: 1885, width: 5, count: 3, lastBirthYear: 1897},
    newbornYears: {first: 2002, last: 2024, lastScb: 2022},
};

const zeros = (length: number) => new Array<number>(length).fill(0);

test("resultView adds up and labels the bearers", () => {
    const view = resultView({
        name: "Flora",
        bearers: {female: [1, 5, 0], male: [0, 2, 0]},
        newborns: {female: zeros(23), male: zeros(23)},
    }, years);

    assert.equal(view.bearersFemale, 6);
    assert.equal(view.bearersMale, 2);
    assert.equal(view.peak, 1);
    assert.deepEqual(view.bearerBars.map(bar => [bar.label, bar.tick, bar.values]), [
        ["1885–1889", "1885", [1, 0]],
        ["1890–1894", "1890", [5, 2]],
        ["1895–1897", "1895", [0, 0]],
    ]);
});

test("resultView writes what a source leaves out as what it is known to be", () => {
    const female = zeros(23);
    const male = zeros(23);
    female[0] = 40;                   // 2002, SCB reports 10 and more
    female[2] = 12; male[2] = 3;      // 2004, both reported
    male[21] = 7;                     // 2023, Skatteverket reports 5 and more
    const view = resultView({name: "Flora", bearers: {female: zeros(3), male: zeros(3)}, newborns: {female, male}}, years);

    assert.equal(view.peak, -1);
    assert.equal(view.newbornsFemale, 52);
    assert.equal(view.newbornsMale, 10);

    const testCases = [
        {name: "only girls reported, before 2004", index: 0, texts: ["40", "färre än 10"], total: "minst 40"},
        {name: "nothing reported", index: 1, texts: ["färre än 10", "färre än 10"], total: "–"},
        {name: "both reported", index: 2, texts: ["12", "3"], total: "15"},
        {name: "nothing reported, from 2004", index: 3, texts: ["färre än 2", "färre än 2"], total: "–"},
        {name: "only boys reported, Skatteverket's", index: 21, texts: ["färre än 5", "7"], total: "minst 7"},
    ];
    for (const testCase of testCases) {
        const bar = view.newbornBars[testCase.index];
        assert.equal(bar.label, String(2002 + testCase.index), testCase.name);
        assert.deepEqual(bar.texts, testCase.texts, testCase.name);
        assert.equal(bar.total, testCase.total, testCase.name);
    }
});
