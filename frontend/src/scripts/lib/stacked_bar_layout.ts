// Where a stacked bar chart's marks go, and how the keyboard moves its readout, apart from drawing them.

// A series is colored by its place: --chart-series-0, --chart-series-1 and so on, which the page sets
// per theme. Colors go through classes and CSSOM rather than attributes, which the page's policy on
// styles would refuse.
export interface ChartSeries {
    name: string;
}

export interface StackedBar {
    // Names the bar in the readout and the table: "1940–1944".
    label: string;
    // Under the bar, where there is room: "1940".
    tick: string;
    // One per series, in the series' order.
    values: number[];
    // How the readout and the table write each value, where the count alone would mislead.
    texts?: string[];
    total?: string;
}

const segmentGap = 2;
const cornerRadius = 4;

export interface Segment {
    series: number;
    y: number;
    height: number;
    // The top of the bar, which gets rounded corners.
    top: boolean;
}

// stackSegments places a bar's segments from baseline up, in the series' order, a value of 0 drawing
// nothing: a gap of the surface between each and the one under it, the smallest count still a pixel.
export function stackSegments(values: readonly number[], baseline: number, scale: (value: number) => number): Segment[] {
    const topSeries = values.findLastIndex(value => value > 0);
    const segments: Segment[] = [];
    let y = baseline;
    values.forEach((value, series) => {
        if (value <= 0)
            return;
        const gap = y < baseline ? segmentGap : 0;
        const height = Math.max(1, scale(value) - gap);
        y -= height + gap;
        segments.push({series, y, height, top: series === topSeries});
    });
    return segments;
}

// segmentPath draws a segment, its top corners rounded when it is the top of the bar.
export function segmentPath(x: number, y: number, width: number, height: number, rounded: boolean): string {
    const bottom = y + height;
    const radius = rounded ? Math.min(cornerRadius, width / 2, height) : 0;
    if (radius === 0)
        return `M${x},${bottom}V${y}H${x + width}V${bottom}Z`;
    return `M${x},${bottom}V${y + radius}A${radius},${radius} 0 0 1 ${x + radius},${y}` +
        `H${x + width - radius}A${radius},${radius} 0 0 1 ${x + width},${y + radius}V${bottom}Z`;
}

// stepActive is the bar a key moves the readout to from current: undefined to clear it, or null for a
// key the chart leaves to the browser.
export function stepActive(key: string, current: number | undefined, count: number): number | undefined | null {
    if (count <= 0)
        return null;

    const last = count - 1;
    switch (key) {
        case "ArrowRight":
            return current === undefined ? 0 : Math.min(last, current + 1);
        case "ArrowLeft":
            return current === undefined ? last : Math.max(0, current - 1);
        case "Home":
            return 0;
        case "End":
            return last;
        case "Escape":
            return undefined;
        default:
            return null;
    }
}
