// A stacked bar chart drawn as SVG: one bar per category, a segment per series from the baseline up,
// a legend, a readout of the bar under the pointer or the keyboard, and the figures as a table.

import {customElement, property, query, state} from "lit/decorators.js";
import {css, html, LitElement, nothing, svg, type PropertyValues} from "lit";

import {formatCount, labelStride, peakIndex, sum, ticks} from "./names_chart.ts";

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

const height = 240;
const top = 12;
const xAxisBand = 28;
const plotHeight = height - top - xAxisBand;
const right = 8;
const maxBarWidth = 24;
const segmentGap = 2;
const cornerRadius = 4;
// Roughly the width of a digit at the size the ticks are drawn.
const digitWidth = 7.2;

// segmentPath draws a bar segment, its top corners rounded when it is the top of the bar.
function segmentPath(x: number, y: number, width: number, segmentHeight: number, rounded: boolean): string {
    const bottom = y + segmentHeight;
    const radius = rounded ? Math.min(cornerRadius, width / 2, segmentHeight) : 0;
    if (radius === 0)
        return `M${x},${bottom}V${y}H${x + width}V${bottom}Z`;
    return `M${x},${bottom}V${y + radius}A${radius},${radius} 0 0 1 ${x + radius},${y}` +
        `H${x + width - radius}A${radius},${radius} 0 0 1 ${x + width},${y + radius}V${bottom}Z`;
}

@customElement("stacked-bar-chart")
export class StackedBarChart extends LitElement {
    @property({attribute: false})
    bars: StackedBar[] = [];

    @property({attribute: false})
    series: ChartSeries[] = [];

    // The chart's accessible name.
    @property()
    label = "";

    // The heading of the table's first column.
    @property()
    category = "";

    @state()
    private _width = 0;

    @state()
    private _active: number | undefined;

    @query(".plot")
    private _plot!: HTMLElement;

    // Where the readout goes, set through CSSOM once it is drawn: the page's policy on styles refuses a
    // style attribute, which is what a binding or styleMap writes the first time.
    #tooltipPosition: { left: number, top: number } | undefined;

    #resizeObserver = new ResizeObserver(entries => {
        const width = Math.floor(entries[0]?.contentRect.width ?? 0);
        if (width !== this._width)
            this._width = width;
    });

    static styles = css`
        :host {
            --chart-ink: var(--altshift-text-color);
            --chart-muted: color-mix(in srgb, var(--altshift-text-color) 72%, transparent);
            --chart-grid: color-mix(in srgb, var(--altshift-text-color) 14%, transparent);
            --chart-axis: color-mix(in srgb, var(--altshift-text-color) 40%, transparent);

            display: flex;
            flex-direction: column;
            gap: 0.75rem;
        }

        *, *::before, *::after {
            box-sizing: border-box;
        }

        .legend {
            display: flex;
            flex-wrap: wrap;
            gap: 0.5rem 1.25rem;
            margin: 0;
            padding: 0;
            list-style: none;
            font-size: 0.875rem;

            > li {
                display: flex;
                align-items: center;
                gap: 0.4rem;
            }

            .swatch {
                width: 0.75rem;
                height: 0.75rem;
                border-radius: 2px;
            }
        }

        .series-0 {
            --series-color: var(--chart-series-0);
        }

        .series-1 {
            --series-color: var(--chart-series-1);
        }

        .series-2 {
            --series-color: var(--chart-series-2);
        }

        path {
            fill: var(--series-color, currentColor);
        }

        .swatch, .key {
            background-color: var(--series-color, currentColor);
        }

        .plot {
            position: relative;
            height: ${height}px;

            &:focus-visible {
                outline: var(--altshift-text-color) solid calc(0.5 * var(--altshift-border-width));
                outline-offset: 4px;
            }
        }

        svg {
            display: block;
            overflow: visible;
        }

        .grid {
            stroke: var(--chart-grid);
            stroke-width: 1;
        }

        .axis {
            stroke: var(--chart-axis);
            stroke-width: 1;
        }

        .tick {
            fill: var(--chart-muted);
            font-size: 12px;
            font-variant-numeric: tabular-nums;
        }

        .bar {
            transition: opacity 120ms ease-out;

            &.dim {
                opacity: 0.4;
            }
        }

        .hit {
            fill: transparent;
        }

        .tooltip {
            position: absolute;
            transform: translate(-50%, calc(-100% - 8px));
            padding: 0.5rem 0.75rem;
            border: var(--altshift-border-width) solid var(--altshift-border-color);
            background-color: var(--altshift-main-color);
            color: var(--chart-ink);
            font-size: 0.875rem;
            white-space: nowrap;
            pointer-events: none;

            > .title {
                margin-bottom: 0.25rem;
                font-weight: 700;
            }

            > .row {
                display: flex;
                align-items: center;
                gap: 0.5rem;
            }

            .key {
                width: 0.75rem;
                height: 2px;
            }

            .value {
                font-weight: 700;
                font-variant-numeric: tabular-nums;
            }

            .name {
                color: var(--chart-muted);
            }
        }

        .visually-hidden {
            position: absolute;
            width: 1px;
            height: 1px;
            overflow: hidden;
            clip-path: inset(50%);
            white-space: nowrap;
        }

        details > summary {
            cursor: pointer;
            font-size: 0.875rem;
        }

        table {
            margin-top: 0.5rem;
            border-collapse: collapse;
            font-size: 0.875rem;
            font-variant-numeric: tabular-nums;

            th, td {
                padding: 0.25rem 0.75rem 0.25rem 0;
                text-align: right;
            }

            th:first-child, td:first-child {
                text-align: left;
            }

            thead th {
                border-bottom: 1px solid var(--chart-axis);
            }
        }
    `;

    connectedCallback(): void {
        super.connectedCallback();
        if (this.hasUpdated)
            this.#resizeObserver.observe(this._plot);
    }

    disconnectedCallback(): void {
        this.#resizeObserver.disconnect();
        super.disconnectedCallback();
    }

    protected firstUpdated(): void {
        this.#resizeObserver.observe(this._plot);
    }

    protected updated(): void {
        const tooltip = this.renderRoot.querySelector<HTMLElement>(".tooltip");
        if (tooltip && this.#tooltipPosition) {
            tooltip.style.setProperty("left", `${this.#tooltipPosition.left}px`);
            tooltip.style.setProperty("top", `${this.#tooltipPosition.top}px`);
        }
    }

    protected willUpdate(changed: PropertyValues<this>): void {
        // A new set of bars has nothing in common with the bar read out of the last.
        if (changed.has("bars"))
            this._active = undefined;
    }

    #valueText(bar: StackedBar, seriesIndex: number): string {
        return bar.texts?.[seriesIndex] ?? formatCount(bar.values[seriesIndex] ?? 0);
    }

    #totalText(bar: StackedBar): string {
        return bar.total ?? formatCount(sum(bar.values));
    }

    #describe(index: number | undefined): string {
        const bar = index === undefined ? undefined : this.bars[index];
        if (!bar)
            return "";
        const parts = this.series.map((series, seriesIndex) => `${series.name} ${this.#valueText(bar, seriesIndex)}`);
        return `${bar.label}: ${parts.join(", ")}`;
    }

    #onKeyDown(event: KeyboardEvent): void {
        const last = this.bars.length - 1;
        if (last < 0)
            return;

        const current = this._active ?? -1;
        let next: number | undefined;
        switch (event.key) {
            case "ArrowRight":
                next = Math.min(last, current + 1);
                break;
            case "ArrowLeft":
                next = current < 0 ? last : Math.max(0, current - 1);
                break;
            case "Home":
                next = 0;
                break;
            case "End":
                next = last;
                break;
            case "Escape":
                this._active = undefined;
                return;
            default:
                return;
        }
        event.preventDefault();
        this._active = next;
    }

    #onFocus(): void {
        if (this._active === undefined) {
            const peak = peakIndex(this.bars.map(bar => sum(bar.values)));
            this._active = peak < 0 ? 0 : peak;
        }
    }

    #renderPlot() {
        const width = this._width;
        if (width <= 0 || this.bars.length === 0)
            return nothing;

        const yTicks = ticks(Math.max(...this.bars.map(bar => sum(bar.values))));
        const yMax = yTicks[yTicks.length - 1];
        const yLabels = yTicks.map(formatCount);
        const left = Math.max(...yLabels.map(label => label.length)) * digitWidth + 10;
        const plotWidth = Math.max(0, width - left - right);
        const slot = plotWidth / this.bars.length;
        const barWidth = Math.max(1, Math.min(maxBarWidth, slot * 0.72));
        const tickWidth = Math.max(...this.bars.map(bar => bar.tick.length)) * digitWidth + 12;
        const stride = labelStride(slot, tickWidth);
        const baseline = top + plotHeight;
        const scale = (value: number) => value / yMax * plotHeight;

        const bars = this.bars.map((bar, index) => {
            const x = left + index * slot + (slot - barWidth) / 2;
            const topSegment = bar.values.findLastIndex(value => value > 0);
            let y = baseline;
            const segments = bar.values.map((value, seriesIndex) => {
                if (value <= 0)
                    return nothing;
                // A gap of the surface separates a segment from the one under it; the smallest count
                // still shows.
                const gap = y < baseline ? segmentGap : 0;
                const segmentHeight = Math.max(1, scale(value) - gap);
                y -= segmentHeight + gap;
                return svg`<path class="series-${seriesIndex}"
                                 d=${segmentPath(x, y, barWidth, segmentHeight, seriesIndex === topSegment)}></path>`;
            });
            const dim = this._active !== undefined && this._active !== index;
            return svg`<g class="bar ${dim ? "dim" : ""}">${segments}</g>`;
        });

        const active = this._active === undefined ? undefined : this.bars[this._active];
        let tooltip: unknown = nothing;
        this.#tooltipPosition = undefined;
        if (active && this._active !== undefined) {
            const center = left + (this._active + 0.5) * slot;
            this.#tooltipPosition = {
                left: Math.min(Math.max(center, 90), width - 90),
                top: baseline - scale(sum(active.values)),
            };
            tooltip = html`
                <div class="tooltip" aria-hidden="true">
                    <div class="title">${active.label}</div>
                    ${this.series.map((series, seriesIndex) => html`
                        <div class="row">
                            <span class="key series-${seriesIndex}"></span>
                            <span class="value">${this.#valueText(active, seriesIndex)}</span>
                            <span class="name">${series.name}</span>
                        </div>
                    `)}
                </div>
            `;
        }

        return html`
            <svg width=${width} height=${height} role="presentation">
                ${yTicks.map((tick, index) => svg`
                    <line class="grid" x1=${left} x2=${width - right} y1=${baseline - scale(tick) + 0.5} y2=${baseline - scale(tick) + 0.5}></line>
                    <text class="tick" x=${left - 8} y=${baseline - scale(tick)} dy="0.32em" text-anchor="end">${yLabels[index]}</text>
                `)}
                ${bars}
                <line class="axis" x1=${left} x2=${width - right} y1=${baseline + 0.5} y2=${baseline + 0.5}></line>
                ${this.bars.map((bar, index) => index % stride === 0 ? svg`
                    <text class="tick" x=${left + (index + 0.5) * slot} y=${baseline + 18} text-anchor="middle">${bar.tick}</text>
                ` : nothing)}
                ${this.bars.map((_, index) => svg`
                    <rect class="hit" x=${left + index * slot} y=${top} width=${slot} height=${plotHeight}
                          @pointerenter=${() => this._active = index}
                          @pointerdown=${() => this._active = index}></rect>
                `)}
            </svg>
            ${tooltip}
        `;
    }

    render() {
        return html`
            <ul class="legend">
                ${this.series.map((series, seriesIndex) => html`
                    <li><span class="swatch series-${seriesIndex}"></span>${series.name}</li>
                `)}
            </ul>
            <div class="plot" tabindex="0" role="group" aria-label=${this.label}
                 aria-describedby="readout"
                 @keydown=${this.#onKeyDown}
                 @focus=${this.#onFocus}
                 @blur=${() => this._active = undefined}
                 @pointerleave=${() => { if (!this.matches(":focus-within")) this._active = undefined; }}>
                ${this.#renderPlot()}
            </div>
            <p id="readout" class="visually-hidden" aria-live="polite">${this.#describe(this._active)}</p>
            <details>
                <summary>Visa siffrorna som tabell</summary>
                <table>
                    <caption class="visually-hidden">${this.label}</caption>
                    <thead>
                        <tr>
                            <th scope="col">${this.category}</th>
                            ${this.series.map(series => html`<th scope="col">${series.name}</th>`)}
                            <th scope="col">Totalt</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${this.bars.map(bar => html`
                            <tr>
                                <th scope="row">${bar.label}</th>
                                ${this.series.map((_, seriesIndex) => html`<td>${this.#valueText(bar, seriesIndex)}</td>`)}
                                <td>${this.#totalText(bar)}</td>
                            </tr>
                        `)}
                    </tbody>
                </table>
            </details>
        `;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        "stacked-bar-chart": StackedBarChart;
    }
}
