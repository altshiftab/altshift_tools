// What the /namn page shows of a name: the totals and the bars of its two charts, with the newborns
// a source leaves out written as what they are known to be.

import type {Cohorts, NameFigures, NewbornYears} from "./names_data.ts";
import {cohortLabel, cohortStart, formatCount, peakIndex, reportingThreshold, sum, totals} from "./names_chart.ts";
import type {StackedBar} from "./stacked_bar_layout.ts";

export interface NameYears {
    cohorts: Cohorts;
    newbornYears: NewbornYears;
}

export interface ResultView {
    bearersFemale: number;
    bearersMale: number;
    // The cohort with the most bearers, or -1.
    peak: number;
    bearerBars: StackedBar[];
    newbornsFemale: number;
    newbornsMale: number;
    newbornBars: StackedBar[];
}

// resultView works out what the page shows of a name's figures, in the years and cohorts of index.
export function resultView(figures: NameFigures, index: NameYears): ResultView {
    const {cohorts, newbornYears} = index;

    const bearerBars: StackedBar[] = figures.bearers.female.map((female, cohort) => ({
        label: cohortLabel(cohorts, cohort),
        tick: String(cohortStart(cohorts, cohort)),
        values: [female, figures.bearers.male[cohort]],
    }));

    // A year a source gives nothing for had fewer than it reports, or none.
    const newbornBars: StackedBar[] = figures.newborns.female.map((female, offset) => {
        const year = newbornYears.first + offset;
        const male = figures.newborns.male[offset];
        const unreported = `färre än ${reportingThreshold(newbornYears, year)}`;
        let total = formatCount(female + male);
        if (female === 0 && male === 0)
            total = "–";
        else if (female === 0 || male === 0)
            total = `minst ${total}`;
        return {
            label: String(year),
            tick: String(year),
            values: [female, male],
            texts: [female > 0 ? formatCount(female) : unreported, male > 0 ? formatCount(male) : unreported],
            total,
        };
    });

    return {
        bearersFemale: sum(figures.bearers.female),
        bearersMale: sum(figures.bearers.male),
        peak: peakIndex(totals(figures.bearers.female, figures.bearers.male)),
        bearerBars,
        newbornsFemale: sum(figures.newborns.female),
        newbornsMale: sum(figures.newborns.male),
        newbornBars,
    };
}
