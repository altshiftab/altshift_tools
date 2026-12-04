import {customElement, query, state} from "lit/decorators.js";
import {css, html, LitElement, nothing} from "lit";

import {NameIndex, type NameFigures} from "../lib/names_data.ts";
import {
    cohortLabel,
    cohortStart,
    countOf,
    formatCount,
    hashForName,
    nameFromHash,
    peakIndex,
    reportingThreshold,
    sum,
    totals,
} from "../lib/names_chart.ts";
import "../lib/stacked_bar_chart.ts";
import type {StackedBar} from "../lib/stacked_bar_chart.ts";

// The whole of the name statistics, the same file for everyone; a name searched for never leaves the
// browser, the part of a link after # included.
const namesUrl = "/data/names.txt";

const examples = ["Maja", "Karl", "Liam", "Margareta"];

const bearerSeries = [{name: "Kvinnor"}, {name: "Män"}];
const newbornSeries = [{name: "Flickor"}, {name: "Pojkar"}];

interface ResultView {
    bearersFemale: number;
    bearersMale: number;
    // The cohort with the most bearers, or -1.
    peak: number;
    bearerBars: StackedBar[];
    newbornsFemale: number;
    newbornsMale: number;
    newbornBars: StackedBar[];
}

function resultView(figures: NameFigures, index: NameIndex): ResultView {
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

@customElement("namn-content")
export default class NamnContent extends LitElement {
    @state()
    private _index: NameIndex | undefined;

    @state()
    private _loadFailed = false;

    // The name last searched for, and what was found for it: null for nothing.
    @state()
    private _searched = "";

    @state()
    private _figures: NameFigures | null | undefined;

    // What the result shows, worked out once a name is found rather than in every render: a chart
    // given new bars forgets the one being read out.
    #view: ResultView | undefined;

    @state()
    private _suggestions: string[] = [];

    @state()
    private _activeSuggestion = -1;

    @query("input")
    private _input!: HTMLInputElement;

    #onHashChange = () => this.#show(nameFromHash(location.hash));

    static styles = css`
        :host {
            --names-gap: 1.5rem;

            display: flex;
            flex-direction: column;
            gap: var(--names-gap);
            max-width: 60rem;
        }

        /* The site sizes boxes by their borders, which a shadow root does not inherit. */
        *, *::before, *::after {
            box-sizing: border-box;
        }

        h1, h2, h3, p {
            margin: 0;
        }

        p {
            line-height: 1.6;
        }

        a {
            color: var(--altshift-text-color);
        }

        .lead {
            max-width: 45rem;
        }

        label {
            font-weight: 700;
        }

        input {
            padding: 0.5rem 1rem;
            border: var(--altshift-border-width) solid var(--altshift-border-color);
            background-color: var(--altshift-main-color);
            color: var(--altshift-text-color);
            font: inherit;

            &:focus-visible {
                outline: var(--altshift-text-color) solid calc(0.5 * var(--altshift-border-width));
            }
        }

        form {
            display: flex;
            flex-wrap: wrap;
            align-items: end;
            gap: 0.5rem 1rem;

            > label {
                flex-basis: 100%;
            }
        }

        .combobox {
            position: relative;
            flex: 1 1 16rem;
            max-width: 24rem;

            > input {
                width: 100%;
                font-size: 1rem;
            }
        }

        [role="listbox"] {
            position: absolute;
            z-index: 1;
            top: 100%;
            left: 0;
            right: 0;
            margin: 0;
            padding: 0;
            list-style: none;
            border: var(--altshift-border-width) solid var(--altshift-border-color);
            border-top: none;
            background-color: var(--altshift-main-color);

            > li {
                padding: 0.4rem 1rem;
                cursor: pointer;

                &[aria-selected="true"], &:hover {
                    background-color: var(--altshift-box-color);
                }
            }
        }

        button {
            padding: 0.5rem 1.25rem;
            border: var(--altshift-border-width) solid var(--altshift-border-color);
            background-color: var(--altshift-opposite-main-color);
            color: var(--altshift-opposite-text-color);
            font: inherit;
            font-weight: 700;
            cursor: pointer;

            &:focus-visible {
                outline: var(--altshift-text-color) solid calc(0.5 * var(--altshift-border-width));
                outline-offset: 2px;
            }
        }

        .result {
            display: flex;
            flex-direction: column;
            gap: var(--names-gap);
        }

        .figures {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr));
            gap: 1rem;
            margin: 0;

            > div {
                display: flex;
                flex-direction: column;
                gap: 0.25rem;
                padding: 1rem;
                border: var(--altshift-border-width) solid var(--altshift-border-color);
            }

            dt {
                font-size: 0.875rem;
            }

            dd {
                margin: 0;
            }

            .value {
                font-size: 1.75rem;
                font-weight: 700;
            }

            .detail {
                font-size: 0.875rem;
            }
        }

        figure {
            display: flex;
            flex-direction: column;
            gap: 0.75rem;
            margin: 0;

            > figcaption {
                display: flex;
                flex-direction: column;
                gap: 0.25rem;
                max-width: 45rem;

                > p {
                    font-size: 0.875rem;
                }
            }
        }

        stacked-bar-chart {
            --chart-series-0: var(--names-female);
            --chart-series-1: var(--names-male);
        }

        .sources {
            display: flex;
            flex-direction: column;
            gap: 0.75rem;
            max-width: 45rem;
            font-size: 0.875rem;
        }
    `;

    connectedCallback(): void {
        super.connectedCallback();
        this.lang = "sv";
        addEventListener("hashchange", this.#onHashChange);
        if (!this._index)
            void this.#load();
    }

    disconnectedCallback(): void {
        removeEventListener("hashchange", this.#onHashChange);
        super.disconnectedCallback();
    }

    async #load(): Promise<void> {
        this._loadFailed = false;
        try {
            const response = await fetch(namesUrl);
            if (!response.ok)
                throw new Error(`The name statistics answered ${response.status}.`);
            this._index = NameIndex.parse(await response.text());
        } catch {
            this._loadFailed = true;
            return;
        }

        const pending = nameFromHash(location.hash);
        if (pending !== "")
            this.#show(pending);

        // What suggesting needs is worked out while nothing else is going on, ahead of the first letter.
        const index = this._index;
        if ("requestIdleCallback" in window)
            requestIdleCallback(() => index.prepare());
        else
            setTimeout(() => index.prepare(), 0);
    }

    #show(name: string): void {
        this._searched = name;
        this.#closeSuggestions();
        if (name === "") {
            this._figures = undefined;
            return;
        }
        if (!this._index)
            return;

        this._figures = this._index.find(name) ?? null;
        this.#view = this._figures ? resultView(this._figures, this._index) : undefined;
        if (this._input)
            this._input.value = this._figures?.name ?? name;
    }

    // go makes a search a link of its own, which #onHashChange shows, named as the name is written.
    #go(name: string): void {
        const trimmed = name.trim();
        if (trimmed === "")
            return;
        const hash = hashForName(this._index?.find(trimmed)?.name ?? trimmed);
        if (location.hash === hash)
            this.#show(trimmed);
        else
            location.hash = hash;
    }

    #closeSuggestions(): void {
        this._suggestions = [];
        this._activeSuggestion = -1;
    }

    #onInput(): void {
        this._suggestions = this._index?.suggest(this._input.value) ?? [];
        this._activeSuggestion = -1;
    }

    #onKeyDown(event: KeyboardEvent): void {
        const count = this._suggestions.length;
        switch (event.key) {
            case "ArrowDown":
                if (count === 0)
                    this.#onInput();
                else
                    this._activeSuggestion = (this._activeSuggestion + 1) % count;
                event.preventDefault();
                break;
            case "ArrowUp":
                if (count > 0)
                    this._activeSuggestion = this._activeSuggestion <= 0 ? count - 1 : this._activeSuggestion - 1;
                event.preventDefault();
                break;
            case "Enter":
                if (this._activeSuggestion >= 0) {
                    event.preventDefault();
                    this.#choose(this._suggestions[this._activeSuggestion]);
                }
                break;
            case "Escape":
                this.#closeSuggestions();
                break;
        }
    }

    #choose(name: string): void {
        this._input.value = name;
        this.#closeSuggestions();
        this.#go(name);
    }

    #onSubmit(event: SubmitEvent): void {
        event.preventDefault();
        this.#go(this._input.value);
    }

    #renderStatus() {
        if (this._loadFailed)
            return html`Namnlistan gick inte att hämta. <button type="button" @click=${() => this.#load()}>Försök igen</button>`;
        if (!this._index)
            return "Hämtar namnlistan …";
        if (this._figures === null)
            return html`Inga uppgifter om ”${this._searched}”. Ingen bar namnet 1997, och för få nyfödda har fått det för
                att källorna ska redovisa dem; eller så stavas det på något annat sätt.`;
        return nothing;
    }

    #renderResult(figures: NameFigures, index: NameIndex, view: ResultView) {
        const {cohorts, newbornYears} = index;
        const {bearersFemale, bearersMale, peak, bearerBars, newbornsFemale, newbornsMale, newbornBars} = view;

        const years = `${newbornYears.first}–${newbornYears.last}`;
        // Written out as plain text: the build trims the space a nested template begins with.
        const firstSkatteverketYear = newbornYears.lastScb + 1;
        const fromSkatteverket = newbornYears.last > newbornYears.lastScb;
        const counted = fromSkatteverket
            ? `till och med ${newbornYears.lastScb} efter året de fick namnet (SCB), ${firstSkatteverketYear}–${newbornYears.last} efter födelseåret (Skatteverket)`
            : `efter året de fick namnet (SCB)`;
        const thresholds = fromSkatteverket
            ? `färre än 10 till och med 2003, färre än 2 2004–${newbornYears.lastScb} och färre än 5 från ${firstSkatteverketYear}`
            : `färre än 10 till och med 2003 och färre än 2 från 2004`;

        return html`
            <section class="result" aria-labelledby="result-name">
                <h2 id="result-name">${figures.name}</h2>
                <dl class="figures">
                    <div>
                        <dt>Bärare 1997</dt>
                        <dd class="value">${formatCount(bearersFemale + bearersMale)}</dd>
                        <dd class="detail">${countOf(bearersFemale, "kvinna", "kvinnor")}, ${countOf(bearersMale, "man", "män")}</dd>
                    </div>
                    <div>
                        <dt>Flest bärare födda</dt>
                        <dd class="value">${peak < 0 ? "–" : cohortLabel(cohorts, peak)}</dd>
                        <dd class="detail">bland dem som bar namnet 1997</dd>
                    </div>
                    <div>
                        <dt>Nyfödda ${years}</dt>
                        <dd class="value">${formatCount(newbornsFemale + newbornsMale)}</dd>
                        <dd class="detail">${countOf(newbornsFemale, "flicka", "flickor")}, ${countOf(newbornsMale, "pojke", "pojkar")}, de år som redovisas</dd>
                    </div>
                </dl>

                <figure>
                    <figcaption>
                        <h3>Bärare den 31 december 1997, efter födelseår</h3>
                        <p>
                            Alla som var folkbokförda i Sverige vid utgången av 1997 och hade namnet bland sina förnamn,
                            i femårskullar. Den som dött eller flyttat ut före dess finns inte med, så de äldsta kullarna är
                            mindre än de en gång var. Den sista kullen gäller bara födda 1995–1997.
                        </p>
                    </figcaption>
                    ${bearersFemale + bearersMale === 0
                        ? html`<p>Ingen bar namnet 1997.</p>`
                        : html`<stacked-bar-chart .bars=${bearerBars} .series=${bearerSeries}
                                                  label="Bärare av namnet ${figures.name} 1997, efter födelseår"
                                                  category="Födda"></stacked-bar-chart>`}
                </figure>

                <figure>
                    <figcaption>
                        <h3>Nyfödda som fått namnet som tilltalsnamn, ${years}</h3>
                        <p>
                            Barn som fått namnet som det namn de kallas, per år: ${counted}. Källorna redovisar inte små
                            antal: ${thresholds}. Ett år utan stapel hade inga eller för få.
                        </p>
                    </figcaption>
                    ${newbornsFemale + newbornsMale === 0
                        ? html`<p>Källorna redovisar inga nyfödda med namnet ${years}.</p>`
                        : html`<stacked-bar-chart .bars=${newbornBars} .series=${newbornSeries}
                                                  label="Nyfödda med namnet ${figures.name} som tilltalsnamn, ${years}"
                                                  category="År"></stacked-bar-chart>`}
                </figure>
            </section>
        `;
    }

    #renderSources() {
        const years = this._index?.newbornYears;
        const lastScb = years?.lastScb ?? 2022;
        const last = years?.last ?? lastScb;

        return html`
            <section class="sources" aria-labelledby="sources-heading">
                <h2 id="sources-heading">Källor och villkor</h2>
                <p>
                    <strong>Bärare 1997:</strong> <cite>Alla svenskars förnamn med Namnmaskinen</cite>, version 1.0, cd-rom.
                    Statistiken sammanställd och databasen utformad av Staffan Wåhlin. Stockholm: Norstedts, 1998.
                    Siffrorna gäller folkbokförda den 31 december 1997 och återges som de står på skivan. Skivans
                    sammanställning skyddades som databas i femton år efter utgivningen (49 § upphovsrättslagen),
                    ett skydd som löpt ut; antalen i sig är fakta.
                </p>
                <p>
                    <strong>Nyfödda 1998–${lastScb}:</strong> SCB, Statistikdatabasen,
                    <a href="https://www.statistikdatabasen.scb.se/goto/sv/ssd/BE0001Nyfodda" target="_blank" rel="noopener noreferrer">Nyfödda, tilltalsnamn efter namngivningsår och kön</a>.
                    Öppna data under CC0, här i egen bearbetning. SCB:s namnstatistik upphörde efter ${lastScb}.
                </p>
                ${last > lastScb ? html`
                    <p>
                        <strong>Nyfödda ${lastScb + 1}–${last}:</strong> Skatteverket, Statistikportalen,
                        <a href="https://www.dataportal.se/datasets/6_76255" target="_blank" rel="noopener noreferrer">Namn på nyfödda</a>,
                        hämtad via Sveriges dataportal. Källa: Skatteverket.
                    </p>
                ` : nothing}
                <p>
                    <strong>Integritet:</strong> hela namnlistan, ungefär en megabyte, hämtas till din webbläsare, och
                    sökningen görs där. Namnet du söker på skickas aldrig till oss, inte heller i en länk till ett namn:
                    det som står efter # i en adress stannar i webbläsaren. Se även
                    <a href="/privacy-policy">integritetspolicyn</a>.
                </p>
            </section>
        `;
    }

    render() {
        const suggestionsOpen = this._suggestions.length > 0;
        const status = this.#renderStatus();

        return html`
            <h1>Förnamn i Sverige</h1>
            <p class="lead">
                Sök på ett förnamn och se hur många som bar det 1997, efter när de var födda, och hur många nyfödda
                som fått det sedan dess. Sökningen görs i din webbläsare; namnet skickas inte till oss.
            </p>

            <form role="search" @submit=${this.#onSubmit}>
                <label for="name-input">Förnamn</label>
                <div class="combobox">
                    <input id="name-input" type="text" name="name" autocomplete="off" spellcheck="false"
                           autocapitalize="words" enterkeyhint="search"
                           role="combobox" aria-autocomplete="list" aria-controls="name-suggestions"
                           aria-expanded=${suggestionsOpen ? "true" : "false"}
                           aria-activedescendant=${this._activeSuggestion >= 0 ? `name-option-${this._activeSuggestion}` : ""}
                           @input=${this.#onInput}
                           @keydown=${this.#onKeyDown}
                           @blur=${() => this.#closeSuggestions()}>
                    <ul id="name-suggestions" role="listbox" aria-label="Förslag" ?hidden=${!suggestionsOpen}>
                        ${this._suggestions.map((suggestion, index) => html`
                            <li id="name-option-${index}" role="option"
                                aria-selected=${index === this._activeSuggestion ? "true" : "false"}
                                @pointerdown=${(event: PointerEvent) => { event.preventDefault(); this.#choose(suggestion); }}>
                                ${suggestion}
                            </li>
                        `)}
                    </ul>
                </div>
                <button type="submit">Sök</button>
            </form>

            <p class="status" role="status">${status}</p>

            ${this._figures && this._index && this.#view
                ? this.#renderResult(this._figures, this._index, this.#view)
                : this._searched === "" && this._index
                    ? html`<p>Prova till exempel ${examples.map((example, index) => html`${index === 0 ? "" : index === examples.length - 1 ? " eller " : ", "}<a href=${hashForName(example)}>${example}</a>`)}.</p>`
                    : nothing}

            ${this.#renderSources()}
        `;
    }
}
