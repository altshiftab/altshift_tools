// names_data writes the name statistics the /namn page searches: the CD-ROM Namnmaskinen's bearers in
// 1997, read from a CSV kept off this repository, and the newborns since, fetched from SCB and
// Skatteverket. Run it from the repository root when either publishes a new year; the Makefile
// compresses what it writes when the backend is built.
package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/altshiftab/altshift_tools/pkg/names"
	"github.com/altshiftab/utils_go/pkg/cli/argument_parser"
	"github.com/altshiftab/utils_go/pkg/cli/argument_parser/option"
	altshiftErrors "github.com/altshiftab/utils_go/pkg/errors"
	"github.com/altshiftab/utils_go/pkg/errors/types/nil_error"
	altshiftErrorLogger "github.com/altshiftab/utils_go/pkg/log/error_logger"
)

const (
	// Who asks, and why, with nothing of the person running it.
	userAgent = "altshift_tools names_data (builds the name statistics of tools.altshift.se/namn)"

	// SCB answers at most 100,000 values a query, names times two sexes times 25 years, but its
	// gateway gives up after about 25 seconds: 1,500 names took longer, 800 took 6 seconds.
	scbNamesPerQuery = 400
	// SCB allows ten calls in ten seconds from an address.
	scbPause = 1100 * time.Millisecond

	maxResponseBytes = 64 << 20

	// A server error or a refusal for asking too often is tried again, after a pause.
	fetchAttempts = 3
	retryPause    = 5 * time.Second
)

var (
	errUnexpectedStatus = errors.New("an unexpected status")
	errYearMissing      = errors.New("skatteverket misses a year")
	errTooLarge         = errors.New("a response over the limit")
	errNoYears          = errors.New("skatteverket gives no year after scb's")
)

type settings struct {
	namnmaskin      string
	output          string
	scbUrl          string
	skatteverketUrl string
}

func buildParser(settings *settings) *argument_parser.Parser {
	return &argument_parser.Parser{
		ProgramName: "names_data",
		Description: "Writes the name statistics of the /namn page from the CD-ROM Namnmaskinen's CSV and the" +
			" newborns SCB and Skatteverket publish.",
		Options: []option.Option{
			option.WithMetavar(
				option.NewStringOption(0, "namnmaskin", "The CSV of the CD-ROM's bearers: name,gender,total,cohort_start,cohort_end,count.", true, &settings.namnmaskin),
				"FILE",
			),
			option.WithMetavar(
				option.WithDefault(
					option.NewStringOption('o', "output", "Where to write the statistics.", false, &settings.output),
					"backend/names_assets/names.txt",
				),
				"FILE",
			),
			option.WithMetavar(
				option.WithDefault(
					option.NewStringOption(0, "scb-url", "SCB's table of newborns.", false, &settings.scbUrl),
					names.ScbNewbornsUrl,
				),
				"URL",
			),
			option.WithMetavar(
				option.WithDefault(
					option.NewStringOption(0, "skatteverket-url", "Skatteverket's CSV of newborns.", false, &settings.skatteverketUrl),
					names.SkatteverketNewbornsUrl,
				),
				"URL",
			),
		},
	}
}

// fetch makes the request, again after a pause when the server fails or asks for less.
func fetch(ctx context.Context, client *http.Client, method string, url string, body []byte) ([]byte, error) {
	for attempt := 1; ; attempt++ {
		data, status, err := fetchOnce(ctx, client, method, url, body)
		retryable := status >= http.StatusInternalServerError || status == http.StatusTooManyRequests
		if err == nil || !retryable || attempt == fetchAttempts {
			return data, err
		}

		select {
		case <-ctx.Done():
			return nil, altshiftErrors.NewWithTrace(fmt.Errorf("context done: %w", ctx.Err()), method, url)
		case <-time.After(retryPause):
		}
	}
}

func fetchOnce(ctx context.Context, client *http.Client, method string, url string, body []byte) ([]byte, int, error) {
	var bodyReader io.Reader
	if body != nil {
		bodyReader = bytes.NewReader(body)
	}

	request, err := http.NewRequestWithContext(ctx, method, url, bodyReader)
	if err != nil {
		return nil, 0, altshiftErrors.NewWithTrace(fmt.Errorf("http new request with context: %w", err), method, url)
	}
	request.Header.Set("User-Agent", userAgent)
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}

	response, err := client.Do(request)
	if err != nil {
		return nil, 0, altshiftErrors.NewWithTrace(fmt.Errorf("http client do: %w", err), method, url)
	}
	if response == nil {
		return nil, 0, altshiftErrors.NewWithTrace(nil_error.New("http response"), method, url)
	}
	defer response.Body.Close()

	// One byte past the limit says the response was cut, which a CSV ending on a whole record would
	// otherwise hide.
	data, err := io.ReadAll(io.LimitReader(response.Body, maxResponseBytes+1))
	if err != nil {
		return nil, response.StatusCode, altshiftErrors.NewWithTrace(fmt.Errorf("io read all: %w", err), method, url)
	}
	if len(data) > maxResponseBytes {
		return nil, response.StatusCode, altshiftErrors.NewWithTrace(fmt.Errorf("%w: %d bytes", errTooLarge, maxResponseBytes), method, url)
	}
	if response.StatusCode != http.StatusOK {
		return nil, response.StatusCode, altshiftErrors.NewWithTrace(fmt.Errorf("%w: %d", errUnexpectedStatus, response.StatusCode), method, url)
	}

	return data, response.StatusCode, nil
}

func run(ctx context.Context, settings *settings, logger *slog.Logger) error {
	client := &http.Client{Timeout: time.Minute}

	tableData, err := fetch(ctx, client, http.MethodGet, settings.scbUrl, nil)
	if err != nil {
		return fmt.Errorf("fetch scb table: %w", err)
	}
	table, err := names.ReadScbTable(bytes.NewReader(tableData))
	if err != nil {
		return fmt.Errorf("read scb table: %w", err)
	}

	skatteverketData, err := fetch(ctx, client, http.MethodGet, settings.skatteverketUrl, nil)
	if err != nil {
		return fmt.Errorf("fetch skatteverket: %w", err)
	}
	skatteverketNewborns, err := names.ReadSkatteverket(bytes.NewReader(skatteverketData))
	if err != nil {
		return fmt.Errorf("read skatteverket: %w", err)
	}

	// Skatteverket's years follow SCB's, without a gap; none at all would mean its file changed.
	lastNewbornYear := table.LastYear()
	skatteverketYears := names.CompleteYears(skatteverketNewborns, table.LastYear())
	if len(skatteverketYears) == 0 {
		return altshiftErrors.NewWithTrace(fmt.Errorf("%w: %d", errNoYears, table.LastYear()))
	}
	for _, year := range skatteverketYears {
		if year != lastNewbornYear+1 {
			return altshiftErrors.NewWithTrace(fmt.Errorf("%w: %d without %d", errYearMissing, year, lastNewbornYear+1), skatteverketYears)
		}
		lastNewbornYear = year
	}

	dataset, err := names.NewDataset(table.FirstYear(), table.LastYear(), lastNewbornYear)
	if err != nil {
		return fmt.Errorf("new dataset: %w", err)
	}

	namnmaskinen, err := os.Open(settings.namnmaskin)
	if err != nil {
		return altshiftErrors.NewWithTrace(fmt.Errorf("os open: %w", err), settings.namnmaskin)
	}
	err = names.ReadNamnmaskinen(namnmaskinen, dataset)
	_ = namnmaskinen.Close()
	if err != nil {
		return fmt.Errorf("read namnmaskinen: %w", err)
	}

	for start := 0; start < len(table.Names); start += scbNamesPerQuery {
		if start > 0 {
			select {
			case <-ctx.Done():
				return altshiftErrors.NewWithTrace(fmt.Errorf("context done: %w", ctx.Err()))
			case <-time.After(scbPause):
			}
		}

		query, err := names.ScbQuery(table.Names[start:min(start+scbNamesPerQuery, len(table.Names))])
		if err != nil {
			return fmt.Errorf("scb query: %w", err)
		}
		answer, err := fetch(ctx, client, http.MethodPost, settings.scbUrl, query)
		if err != nil {
			return fmt.Errorf("fetch scb newborns: %w", err)
		}
		if err := names.ReadScbNewborns(bytes.NewReader(answer), table, dataset); err != nil {
			return fmt.Errorf("read scb newborns: %w", err)
		}
	}

	for _, entry := range skatteverketNewborns {
		if entry.Year <= table.LastYear() || entry.Year > lastNewbornYear {
			continue
		}
		if err := dataset.AddNewborns(entry.Name, entry.Sex, entry.Year, entry.Count); err != nil {
			return fmt.Errorf("add skatteverket newborns: %w", err)
		}
	}

	// Written beside the output and renamed over it, so that a failure leaves the last one whole.
	temporary, err := os.CreateTemp(filepath.Dir(settings.output), ".names-*.txt")
	if err != nil {
		return altshiftErrors.NewWithTrace(fmt.Errorf("os create temp: %w", err), settings.output)
	}
	defer os.Remove(temporary.Name())

	if err := dataset.Write(temporary); err != nil {
		_ = temporary.Close()
		return fmt.Errorf("dataset write: %w", err)
	}
	if err := temporary.Close(); err != nil {
		return altshiftErrors.NewWithTrace(fmt.Errorf("close: %w", err), temporary.Name())
	}
	if err := os.Chmod(temporary.Name(), 0o644); err != nil {
		return altshiftErrors.NewWithTrace(fmt.Errorf("os chmod: %w", err), temporary.Name())
	}
	if err := os.Rename(temporary.Name(), settings.output); err != nil {
		return altshiftErrors.NewWithTrace(fmt.Errorf("os rename: %w", err), temporary.Name(), settings.output)
	}

	logger.InfoContext(
		ctx,
		"Wrote the name statistics.",
		slog.String("file.path", settings.output),
		slog.Int("names.count", dataset.Len()),
		slog.Int("names.first_newborn_year", table.FirstYear()),
		slog.Int("names.last_newborn_year", lastNewbornYear),
	)
	return nil
}

func main() {
	var settings settings
	parser := buildParser(&settings)
	if err := parser.Validate(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}
	parser.ParseOrExit()

	logger := altshiftErrorLogger.New(slog.NewTextHandler(os.Stderr, nil))

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	err := run(ctx, &settings, logger.Logger)
	stop()
	if err != nil {
		logger.FatalWithExitingMessage("Writing the name statistics failed.", err)
	}
}
