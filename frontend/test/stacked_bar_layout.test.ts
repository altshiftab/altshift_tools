import {test} from "node:test";
import assert from "node:assert/strict";

import {segmentPath, stackSegments, stepActive} from "../src/scripts/lib/stacked_bar_layout.ts";

const scale = (value: number) => value;

test("stackSegments stacks from the baseline with a gap between segments", () => {
    const testCases = [
        {
            name: "two series",
            values: [30, 20],
            expected: [
                {series: 0, y: 170, height: 30, top: false},
                {series: 1, y: 150, height: 18, top: true},
            ],
        },
        {
            name: "the lower series alone is the top",
            values: [30, 0],
            expected: [{series: 0, y: 170, height: 30, top: true}],
        },
        {
            name: "the upper series alone starts at the baseline",
            values: [0, 12],
            expected: [{series: 1, y: 188, height: 12, top: true}],
        },
        {
            name: "the smallest count still shows a pixel above the gap",
            values: [50, 1],
            expected: [
                {series: 0, y: 150, height: 50, top: false},
                {series: 1, y: 147, height: 1, top: true},
            ],
        },
        {name: "nothing", values: [0, 0], expected: []},
    ];
    for (const testCase of testCases)
        assert.deepEqual(stackSegments(testCase.values, 200, scale), testCase.expected, testCase.name);
});

test("segmentPath rounds only the top of a bar, never past its size", () => {
    const testCases = [
        {name: "square", rounded: false, height: 30, expected: "M10,50V20H30V50Z"},
        {name: "rounded top", rounded: true, height: 30, expected: "M10,50V24A4,4 0 0 1 14,20H26A4,4 0 0 1 30,24V50Z"},
        {name: "a radius no taller than the segment", rounded: true, height: 2, expected: "M10,22V22A2,2 0 0 1 12,20H28A2,2 0 0 1 30,22V22Z"},
    ];
    for (const testCase of testCases)
        assert.equal(segmentPath(10, 20, 20, testCase.height, testCase.rounded), testCase.expected, testCase.name);
});

test("stepActive moves the readout along the bars", () => {
    const testCases = [
        {name: "right from nothing", key: "ArrowRight", current: undefined, expected: 0},
        {name: "right", key: "ArrowRight", current: 3, expected: 4},
        {name: "right stops at the last", key: "ArrowRight", current: 9, expected: 9},
        {name: "left from nothing", key: "ArrowLeft", current: undefined, expected: 9},
        {name: "left stops at the first", key: "ArrowLeft", current: 0, expected: 0},
        {name: "home", key: "Home", current: 5, expected: 0},
        {name: "end", key: "End", current: 5, expected: 9},
        {name: "escape clears", key: "Escape", current: 5, expected: undefined},
        {name: "another key is the browser's", key: "Tab", current: 5, expected: null},
    ];
    for (const testCase of testCases)
        assert.equal(stepActive(testCase.key, testCase.current, 10), testCase.expected, testCase.name);

    assert.equal(stepActive("ArrowRight", undefined, 0), null, "no bars");
});
