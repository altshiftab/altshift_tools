package main

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const scbTable = `{"variables":[
	{"code":"Tilltalsnamn","values":["Anna","Liam"],"valueTexts":["Anna","Liam"]},
	{"code":"Kon","values":["2","1"],"valueTexts":["flickor","pojkar"]},
	{"code":"ContentsCode","values":["000004F5"],"valueTexts":["Antal"]},
	{"code":"Tid","values":["1998","2022"],"valueTexts":["1998","2022"]}]}`

const scbAnswer = `{"columns":[{"code":"Tilltalsnamn","type":"d"},{"code":"Kon","type":"d"},{"code":"Tid","type":"t"},{"code":"000004F5","type":"c"}],
	"data":[{"key":["Anna","2","1998"],"values":["536"]},{"key":["Anna","1","1998"],"values":[".."]},{"key":["Liam","1","2022"],"values":["548"]}]}`

// skatteverketCsv has 2023 complete, and 2024 updated while it was going on, which is left out.
const skatteverketCsv = `"GRUPPERING","UPPDATERINGSDATUM","FODELSEAR","NAMN","KÖN","RANGORDNING","GRUPPERINGSVÄRDE","ANTAL"` + "\n" +
	`"Total","2024-06-13","2023","Liam","Man","20","Ingen gruppering","570"` + "\n" +
	`"Kommun","2024-06-13","2023","Liam","Man","1","ALE","5"` + "\n" +
	`"Total","2024-06-13","2024","Liam","Man","20","Ingen gruppering","300"` + "\n"

func latin1(t *testing.T, s string) []byte {
	t.Helper()
	var encoded []byte
	for _, character := range s {
		if character > 0xff {
			t.Fatalf("%q is not in ISO 8859-1", character)
		}
		encoded = append(encoded, byte(character)) //nolint:gosec // At most 0xff, checked above.
	}
	return encoded
}

type testQuery struct {
	Query []*struct {
		Code      string `json:"code"`
		Selection *struct {
			Values []string `json:"values"`
		} `json:"selection"`
	} `json:"query"`
}

func newSources(t *testing.T, scbTableStatus int, skatteverket string) *httptest.Server {
	t.Helper()

	mux := http.NewServeMux()
	mux.HandleFunc("GET /scb", func(writer http.ResponseWriter, request *http.Request) {
		if request.Header.Get("User-Agent") != userAgent {
			t.Errorf("user agent %q", request.Header.Get("User-Agent"))
		}
		writer.WriteHeader(scbTableStatus)
		_, _ = io.WriteString(writer, scbTable)
	})
	mux.HandleFunc("POST /scb", func(writer http.ResponseWriter, request *http.Request) {
		var query testQuery
		if err := json.NewDecoder(request.Body).Decode(&query); err != nil {
			t.Errorf("decode query: %v", err)
		}
		if len(query.Query) == 0 || query.Query[0] == nil || query.Query[0].Selection == nil ||
			strings.Join(query.Query[0].Selection.Values, ",") != "Anna,Liam" {
			t.Errorf("query %+v", query)
		}
		_, _ = io.WriteString(writer, scbAnswer)
	})
	mux.HandleFunc("GET /skatteverket", func(writer http.ResponseWriter, _ *http.Request) {
		_, _ = writer.Write(latin1(t, skatteverket))
	})

	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	return server
}

func newSettings(t *testing.T, server *httptest.Server) *settings {
	t.Helper()

	directory := t.TempDir()
	namnmaskin := filepath.Join(directory, "namnmaskin.csv")
	csv := "name,gender,total,cohort_start,cohort_end,count\nANNA,K,3,1885,1889,3\nLIAM,M,141,1995,1999,141\n"
	if err := os.WriteFile(namnmaskin, []byte(csv), 0o600); err != nil {
		t.Fatalf("write namnmaskin: %v", err)
	}

	return &settings{
		namnmaskin:      namnmaskin,
		output:          filepath.Join(directory, "names.txt"),
		scbUrl:          server.URL + "/scb",
		skatteverketUrl: server.URL + "/skatteverket",
	}
}

func TestRun(t *testing.T) {
	t.Parallel()

	settings := newSettings(t, newSources(t, http.StatusOK, skatteverketCsv))
	if err := run(context.Background(), settings, slog.New(slog.DiscardHandler)); err != nil {
		t.Fatalf("run: %v", err)
	}

	written, err := os.ReadFile(settings.output)
	if err != nil {
		t.Fatalf("read output: %v", err)
	}
	expected := strings.Join([]string{
		"#names 1",
		"cohorts\t1885\t5\t23\t1997",
		"newborns\t1998\t2023\t2022",
		"Anna\t539\t3\t\t536\t",
		"Liam\t1259\t\t" + strings.Repeat(",", 22) + "141\t\t" + strings.Repeat(",", 24) + "548,570",
		"",
	}, "\n")
	if string(written) != expected {
		t.Errorf("wrote\n%q\nwant\n%q", written, expected)
	}

	info, err := os.Stat(settings.output)
	if err != nil {
		t.Fatalf("stat output: %v", err)
	}
	if info.Mode().Perm() != 0o644 {
		t.Errorf("mode %v, want 0644", info.Mode().Perm())
	}
}

// TestRunFailureKeepsTheOutput checks that a failed run leaves the last statistics whole.
func TestRunFailureKeepsTheOutput(t *testing.T) {
	t.Parallel()

	settings := newSettings(t, newSources(t, http.StatusBadRequest, skatteverketCsv))
	if err := os.WriteFile(settings.output, []byte("the last statistics"), 0o600); err != nil {
		t.Fatalf("write output: %v", err)
	}

	if err := run(context.Background(), settings, slog.New(slog.DiscardHandler)); err == nil {
		t.Fatal("a refused table was accepted")
	}

	written, err := os.ReadFile(settings.output)
	if err != nil {
		t.Fatalf("read output: %v", err)
	}
	if string(written) != "the last statistics" {
		t.Errorf("the output became %q", written)
	}

	entries, err := os.ReadDir(filepath.Dir(settings.output))
	if err != nil {
		t.Fatalf("read dir: %v", err)
	}
	if len(entries) != 2 {
		t.Errorf("%d files beside the output, want only it and the CSV", len(entries))
	}
}

// TestRunWithoutSkatteverketYears checks that a Skatteverket file with no year after SCB's is refused
// rather than written as statistics that end with SCB.
func TestRunWithoutSkatteverketYears(t *testing.T) {
	t.Parallel()

	onlyEarlier := `"GRUPPERING","UPPDATERINGSDATUM","FODELSEAR","NAMN","KÖN","RANGORDNING","GRUPPERINGSVÄRDE","ANTAL"` + "\n" +
		`"Total","2023-12-16","2021","Liam","Man","20","Ingen gruppering","700"` + "\n"
	settings := newSettings(t, newSources(t, http.StatusOK, onlyEarlier))
	if err := run(context.Background(), settings, slog.New(slog.DiscardHandler)); err == nil {
		t.Fatal("statistics without Skatteverket's years were written")
	}
	if _, err := os.Stat(settings.output); err == nil {
		t.Error("an output was written")
	}
}
